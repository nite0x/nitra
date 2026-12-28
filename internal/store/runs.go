package store

import (
	"context"
	"encoding/json"
	"time"
)

// RunReceipt is a bounded display projection. Input delivery and provider
// history remain independent of this cache. Admission order, not the order
// of cleanup callbacks, determines the current turn.
type RunReceipt struct {
	Unread                                                       bool
	EndedAt, ReadAt, UnreadAt, ReviewedAt, PinnedAt, DismissedAt int64
	Ignored                                                      []string
	DispatchRequest                                              string
	Session, ID                                                  string
	Admitted                                                     int64
	Snapshot, Preview                                            []byte
	Reviewed, Historical                                         bool
	Name, ProjectID, Project, Cloud, Identity                    string
}

// InterruptPreBootRuns closes only local admission placeholders. A final
// receipt always has a preview (even JSON null), including when the provider
// reported an uncertain outcome. Never invent an end time or retry input.
func (s *Store) InterruptPreBootRuns(ctx context.Context, boot int64) error {
	if boot <= 0 || boot > time.Now().Unix() {
		return nil
	}
	_, err := s.DB.ExecContext(ctx, `UPDATE conversation_runs
 SET run_status='interrupted',snapshot=CAST(json_set(CAST(snapshot AS TEXT),'$.status','interrupted') AS BLOB)
 WHERE admitted>0 AND admitted<? AND preview IS NULL AND reviewed_at=0
 AND json_valid(CAST(snapshot AS TEXT))
 AND json_extract(CAST(snapshot AS TEXT),'$.status')='unknown'
 AND json_extract(CAST(snapshot AS TEXT),'$.provider') IN ('codex','agy','cursor','opencode','pi')
 AND json_extract(CAST(snapshot AS TEXT),'$.started') BETWEEN 1 AND ?
 AND COALESCE(json_extract(CAST(snapshot AS TEXT),'$.ended'),0)=0`, time.Unix(boot, 0).UnixNano(), boot-1)
	return err
}

func (s *Store) RunReceipts(ctx context.Context, session, id string, history, summary bool) ([]RunReceipt, error) {
	// A visibility dwell or action reads exactly one receipt. Avoid a GROUP BY
	// over every conversation on this hot path.
	latest := "SELECT session_id,MAX(admitted) stamp FROM conversation_runs GROUP BY session_id"
	match := "1"
	args := []any{summary, session, id, summary}
	if summary {
		latest = "SELECT ? session_id,MAX(admitted) stamp FROM conversation_runs WHERE session_id=?"
		match = "r.session_id=? AND r.run_id=?"
		args = append(args, session, session, session, id)
	}
	args = append(args, session, id, history, summary)
	rows, err := s.DB.QueryContext(ctx, `SELECT r.session_id,r.run_id,r.admitted,r.snapshot,
 CASE WHEN NOT ? AND r.session_id=? AND r.run_id=? THEN r.preview END,
 r.reviewed_at,r.unread,r.unread_at,r.read_at,r.pinned_at,r.dismissed_at,r.error_ignored,r.verification_ignored, r.admitted<>latest.stamp, s.name,COALESCE(p.id,''),COALESCE(p.name,''),
 COALESCE(c.environment_name,''),COALESCE(c.account_identity,''),
 CASE WHEN NOT ? AND r.admitted=latest.stamp AND r.reviewed_at=0 THEN COALESCE(
   (SELECT d.run_id FROM conversation_runs d WHERE d.session_id=r.session_id AND d.run_id GLOB 'bot-*'
    ORDER BY d.admitted DESC LIMIT 1),'') ELSE '' END
 FROM conversation_runs r
 JOIN (`+latest+`) latest ON latest.session_id=r.session_id
 JOIN sessions s ON s.id=r.session_id
 LEFT JOIN session_organization o ON o.session_id=r.session_id
 LEFT JOIN session_project_bindings b ON b.session_id=r.session_id AND b.role='primary'
 LEFT JOIN projects p ON p.id=b.project_id OR (b.project_id IS NULL AND s.cwd=p.path)
 LEFT JOIN codex_cloud_sessions c ON c.session_id=s.id
 WHERE COALESCE(o.archived,0)=0 AND (s.provider<>'codex-cloud' OR c.account_identity<>'')
 AND `+match+`
 AND (r.admitted=latest.stamp OR r.pinned_at>0
      OR (r.run_status IN ('failed','errored') AND r.error_ignored=0)
      OR (r.verification_failed=1 AND r.verification_ignored=0)
      OR (r.session_id=? AND r.run_id=?)
      OR (? AND (? OR r.rowid IN (SELECT rowid FROM conversation_runs ORDER BY admitted DESC LIMIT 1000))))
 ORDER BY r.admitted DESC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var receipts []RunReceipt
	for rows.Next() {
		var r RunReceipt
		var executionIgnored, verificationIgnored bool
		if err = rows.Scan(&r.Session, &r.ID, &r.Admitted, &r.Snapshot, &r.Preview, &r.ReviewedAt, &r.Unread, &r.UnreadAt, &r.ReadAt, &r.PinnedAt, &r.DismissedAt, &executionIgnored, &verificationIgnored, &r.Historical, &r.Name, &r.ProjectID, &r.Project, &r.Cloud, &r.Identity, &r.DispatchRequest); err != nil {
			return nil, err
		}
		r.decisions(executionIgnored, verificationIgnored)
		receipts = append(receipts, r)
	}
	return receipts, rows.Err()
}

// Review only the exact receipt that was checked by the session service.
// A later turn, archive or duplicate submission invalidates the write.
func (s *Store) ReviewRun(ctx context.Context, r RunReceipt) (bool, error) {
	result, err := s.DB.ExecContext(ctx, `UPDATE conversation_runs SET reviewed_at=?
 WHERE session_id=? AND run_id=? AND admitted=? AND reviewed_at=0 AND run_status='completed'
 AND json_extract(CAST(snapshot AS TEXT),'$.review_policy')='manual'
 AND NOT EXISTS(SELECT 1 FROM conversation_runs WHERE session_id=? AND admitted>?)
 AND NOT EXISTS(SELECT 1 FROM session_organization WHERE session_id=? AND archived=1)`,
		time.Now().Unix(), r.Session, r.ID, r.Admitted, r.Session, r.Admitted, r.Session)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n == 1, err
}

// TurnReceipts reads only the conversation's turn metadata for the current
// history page. Never join a receipt to a message by its display text or by
// assuming that the Nitra admission ID is the provider turn ID.
func (s *Store) TurnReceipts(ctx context.Context, session string, turns []string) (map[string][]byte, error) {
	if len(turns) == 0 {
		return nil, nil
	}
	ids, err := json.Marshal(turns)
	if err != nil {
		return nil, err
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT json_extract(CAST(snapshot AS TEXT),'$.turn_id'),snapshot
 FROM conversation_runs WHERE session_id=?
 AND json_extract(CAST(snapshot AS TEXT),'$.turn_id') IN (SELECT value FROM json_each(?))
 ORDER BY admitted DESC`, session, string(ids))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[string][]byte)
	for rows.Next() {
		var id string
		var raw []byte
		if err := rows.Scan(&id, &raw); err != nil {
			return nil, err
		}
		if _, ok := out[id]; !ok {
			out[id] = raw
		}
	}
	return out, rows.Err()
}

func (r *RunReceipt) decisions(executionIgnored, verificationIgnored bool) {
	r.Reviewed = r.ReviewedAt != 0
	if executionIgnored {
		r.Ignored = append(r.Ignored, "execution_error")
	}
	if verificationIgnored {
		r.Ignored = append(r.Ignored, "verification_failed")
	}
}
