package store

import (
	"context"
	"time"
)

// RunReceipt is a bounded display projection. Input delivery and provider
// history remain independent of this cache. Admission order, not the order
// of cleanup callbacks, determines the current turn.
type RunReceipt struct {
	Session, ID                               string
	Admitted                                  int64
	Snapshot, Preview                         []byte
	Reviewed, Historical                      bool
	Name, ProjectID, Project, Cloud, Identity string
}

func (s *Store) SaveRunReceipt(ctx context.Context, r RunReceipt) error {
	_, err := s.DB.ExecContext(ctx, `INSERT INTO conversation_runs(session_id,run_id,admitted,snapshot,preview) VALUES(?,?,?,?,?)
 ON CONFLICT(session_id,run_id) DO UPDATE SET snapshot=excluded.snapshot,preview=excluded.preview,
 reviewed_at=CASE WHEN admitted=excluded.admitted THEN reviewed_at ELSE 0 END,admitted=excluded.admitted
 WHERE excluded.admitted>=admitted`, r.Session, r.ID, r.Admitted, r.Snapshot, r.Preview)
	return err
}

func (s *Store) RunReceipts(ctx context.Context, session, id string, history bool) ([]RunReceipt, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT r.session_id,r.run_id,r.admitted,r.snapshot,
 CASE WHEN r.session_id=? AND r.run_id=? THEN r.preview END,
 r.reviewed_at<>0, r.admitted<>latest.stamp, s.name,COALESCE(p.id,''),COALESCE(p.name,''),
 COALESCE(c.environment_name,''),COALESCE(c.account_identity,'')
 FROM conversation_runs r
 JOIN (SELECT session_id,MAX(admitted) stamp FROM conversation_runs GROUP BY session_id) latest ON latest.session_id=r.session_id
 JOIN sessions s ON s.id=r.session_id
 LEFT JOIN session_organization o ON o.session_id=r.session_id
 LEFT JOIN session_project_bindings b ON b.session_id=r.session_id AND b.role='primary'
 LEFT JOIN projects p ON p.id=b.project_id OR (b.project_id IS NULL AND s.cwd=p.path)
 LEFT JOIN codex_cloud_sessions c ON c.session_id=s.id
 WHERE COALESCE(o.archived,0)=0 AND (s.provider<>'codex-cloud' OR c.account_identity<>'')
 AND ((r.admitted=latest.stamp AND r.reviewed_at=0)
      OR (? AND r.rowid IN (SELECT rowid FROM conversation_runs ORDER BY admitted DESC LIMIT 1000)))
 ORDER BY r.admitted DESC`, session, id, history)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var receipts []RunReceipt
	for rows.Next() {
		var r RunReceipt
		if err = rows.Scan(&r.Session, &r.ID, &r.Admitted, &r.Snapshot, &r.Preview, &r.Reviewed, &r.Historical, &r.Name, &r.ProjectID, &r.Project, &r.Cloud, &r.Identity); err != nil {
			return nil, err
		}
		receipts = append(receipts, r)
	}
	return receipts, rows.Err()
}

// Review only the exact receipt that was checked by the session service.
// A later turn, archive or duplicate submission invalidates the write.
func (s *Store) ReviewRun(ctx context.Context, r RunReceipt) (bool, error) {
	result, err := s.DB.ExecContext(ctx, `UPDATE conversation_runs SET reviewed_at=?
 WHERE session_id=? AND run_id=? AND admitted=? AND reviewed_at=0
 AND NOT EXISTS(SELECT 1 FROM conversation_runs WHERE session_id=? AND admitted>?)
 AND NOT EXISTS(SELECT 1 FROM session_organization WHERE session_id=? AND archived=1)`,
		time.Now().Unix(), r.Session, r.ID, r.Admitted, r.Session, r.Admitted, r.Session)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n == 1, err
}
