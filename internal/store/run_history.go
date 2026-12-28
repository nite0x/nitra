package store

import (
	"context"
	"strings"
)

type RunCursor struct {
	End         int64
	Session, ID string
}

const HistoryPageSize = 40

const accessibleRuns = ` JOIN sessions s ON s.id=r.session_id
 LEFT JOIN session_organization o ON o.session_id=r.session_id
 LEFT JOIN codex_cloud_sessions c ON c.session_id=r.session_id
 WHERE COALESCE(o.archived,0)=0 AND (s.provider<>'codex-cloud' OR (c.account_identity<>'' AND c.account_identity=?))`

func (s *Store) UnreadSessions(ctx context.Context, identity string) ([]string, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT DISTINCT r.session_id FROM conversation_runs r`+accessibleRuns+` AND r.unread=1 ORDER BY r.session_id`, identity)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// Fetch at most one extra receipt to decide whether to offer another page.
// The index orders equal end times by the entire stable identity, including
// runs whose provider did not report an end time (sorted last).
func (s *Store) RunHistoryPage(ctx context.Context, identity, search, filter string, after *RunCursor) ([]RunReceipt, error) {
	query := `SELECT r.session_id,r.run_id,r.ended_at,r.snapshot,r.reviewed_at,r.unread,r.unread_at,r.read_at,r.pinned_at,r.dismissed_at,
 r.error_ignored,r.verification_ignored,s.name,COALESCE(p.id,''),COALESCE(p.name,''),
 EXISTS(SELECT 1 FROM conversation_runs n WHERE n.session_id=r.session_id AND n.admitted>r.admitted)
 FROM conversation_runs r
 LEFT JOIN session_project_bindings b ON b.session_id=r.session_id AND b.role='primary'
 LEFT JOIN projects p ON p.id=COALESCE(b.project_id,(SELECT id FROM projects WHERE path=(SELECT cwd FROM sessions WHERE id=r.session_id) LIMIT 1))` + accessibleRuns +
		` AND (` + terminalRun + ` OR (run_status='unknown' AND preview IS NOT NULL))`
	args := []any{identity}
	switch filter {
	case "unread":
		query += " AND r.unread=1"
	case "completed":
		query += " AND run_status IN ('completed','succeeded')"
	case "failed":
		query += " AND run_status IN ('failed','errored')"
	case "stopped":
		query += " AND run_status IN ('interrupted','stopped','canceled','cancelled','shutdown','exited')"
	}
	if term := strings.TrimSpace(search); term != "" {
		query += ` AND instr(lower(r.run_title||char(10)||s.name||char(10)||COALESCE(p.name,'')),lower(?))>0`
		args = append(args, term)
	}
	if after != nil {
		query += " AND (r.ended_at,r.session_id,r.run_id)<(?,?,?)"
		args = append(args, after.End, after.Session, after.ID)
	}
	rows, err := s.DB.QueryContext(ctx, query+" ORDER BY r.ended_at DESC,r.session_id DESC,r.run_id DESC LIMIT ?", append(args, HistoryPageSize+1)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var receipts []RunReceipt
	for rows.Next() {
		var r RunReceipt
		var executionIgnored, verificationIgnored bool
		if err := rows.Scan(&r.Session, &r.ID, &r.EndedAt, &r.Snapshot, &r.ReviewedAt, &r.Unread, &r.UnreadAt, &r.ReadAt, &r.PinnedAt, &r.DismissedAt, &executionIgnored, &verificationIgnored, &r.Name, &r.ProjectID, &r.Project, &r.Historical); err != nil {
			return nil, err
		}
		r.decisions(executionIgnored, verificationIgnored)
		receipts = append(receipts, r)
	}
	return receipts, rows.Err()
}
