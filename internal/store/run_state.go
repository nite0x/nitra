package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"
)

// The snapshot is runtime evidence. Mutable user decisions live beside it so
// that a late provider callback cannot replace them. Materialize just the
// fields needed to page and search without parsing every snapshot.
func migrateRunState(tx *sql.Tx) error {
	const version = "run-lifecycle-v1"
	var done bool
	if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version=?)", version).Scan(&done); err != nil || done {
		return err
	}
	_, err := tx.Exec(`
ALTER TABLE conversation_runs ADD COLUMN ended_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conversation_runs ADD COLUMN run_status TEXT NOT NULL DEFAULT '';
ALTER TABLE conversation_runs ADD COLUMN run_title TEXT NOT NULL DEFAULT '';
ALTER TABLE conversation_runs ADD COLUMN has_question INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conversation_runs ADD COLUMN verification_failed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conversation_runs ADD COLUMN unread INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conversation_runs ADD COLUMN unread_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conversation_runs ADD COLUMN read_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conversation_runs ADD COLUMN pinned_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conversation_runs ADD COLUMN dismissed_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conversation_runs ADD COLUMN error_ignored INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conversation_runs ADD COLUMN verification_ignored INTEGER NOT NULL DEFAULT 0;
UPDATE conversation_runs SET
 ended_at=COALESCE(json_extract(CAST(snapshot AS TEXT),'$.ended'),0),
 run_status=COALESCE(json_extract(CAST(snapshot AS TEXT),'$.status'),''),
 run_title=COALESCE(json_extract(CAST(snapshot AS TEXT),'$.title'),''),
 has_question=COALESCE(json_extract(CAST(snapshot AS TEXT),'$.request_kind')='question',0),
 verification_failed=COALESCE(json_extract(CAST(snapshot AS TEXT),'$.verification')='failed' OR json_array_length(CAST(snapshot AS TEXT),'$.verification_failures')>0,0)
 WHERE json_valid(CAST(snapshot AS TEXT));
UPDATE conversation_runs SET read_at=ended_at WHERE ended_at>0;
CREATE INDEX conversation_runs_history ON conversation_runs(ended_at DESC,session_id DESC,run_id DESC);
CREATE INDEX conversation_runs_unread ON conversation_runs(ended_at DESC,session_id DESC,run_id DESC) WHERE unread=1;
`)
	if err != nil {
		return err
	}
	_, err = tx.Exec("INSERT INTO schema_migrations(version) VALUES(?)", version)
	return err
}

func (s *Store) LatestReviewPolicy(ctx context.Context, session string) (string, error) {
	var policy string
	err := s.DB.QueryRowContext(ctx, `SELECT COALESCE((SELECT json_extract(CAST(snapshot AS TEXT),'$.review_policy')
 FROM conversation_runs WHERE session_id=? ORDER BY admitted DESC LIMIT 1),'')`, session).Scan(&policy)
	return policy, err
}

const terminalRun = "run_status IN ('completed','succeeded','failed','errored','interrupted','stopped','canceled','cancelled','shutdown','exited')"

// Each action is one conditional statement. An automatic read is valid only
// for the unread generation that was actually observed by the reader.
func (s *Store) UpdateRunState(ctx context.Context, session, id, action, attention string, generation int64) (bool, error) {
	now := time.Now()
	guard := terminalRun
	var set string
	var args []any
	switch action {
	case "auto_read", "read":
		set = "unread=0,read_at=CASE WHEN read_at=0 THEN ? ELSE read_at END"
		args = []any{now.Unix()}
		if action == "auto_read" {
			guard += " AND unread_at=?"
			args = append(args, generation)
		}
	case "unread":
		set = "unread_at=MAX(unread_at+1,?),unread=1"
		args = []any{now.UnixMilli()}
	case "pin":
		guard = "1"
		set = "pinned_at=CASE WHEN pinned_at=0 THEN ? ELSE pinned_at END,dismissed_at=0"
		args = []any{now.Unix()}
	case "unpin":
		guard = "1"
		set = "pinned_at=0"
	case "ignore":
		switch attention {
		case "execution_error":
			set = "error_ignored=1"
			guard += " AND run_status IN ('failed','errored')"
		case "verification_failed":
			set = "verification_ignored=1"
			guard += " AND verification_failed=1"
		default:
			return false, nil
		}
	case "dismiss", "dismiss_read":
		set = "pinned_at=0,dismissed_at=?"
		args = []any{now.Unix()}
		guard += ` AND (run_status NOT IN ('failed','errored') OR error_ignored=1)
 AND (verification_failed=0 OR verification_ignored=1)
 AND (run_status<>'completed' OR reviewed_at>0 OR COALESCE(json_extract(CAST(snapshot AS TEXT),'$.review_policy'),'')<>'manual'
 OR EXISTS(SELECT 1 FROM conversation_runs n WHERE n.session_id=r.session_id AND n.admitted>r.admitted))
 AND (has_question=0 OR EXISTS(SELECT 1 FROM conversation_runs n WHERE n.session_id=r.session_id AND n.admitted>r.admitted) OR NOT EXISTS (
 SELECT 1 FROM json_each(COALESCE(json_extract(CAST(snapshot AS TEXT),'$.pending_questions'),json_array(json_object('id',json_extract(CAST(snapshot AS TEXT),'$.request_id'))))) q
 WHERE NOT EXISTS(SELECT 1 FROM conversation_async_answers a WHERE a.session_id=r.session_id
 AND a.turn_id=json_extract(CAST(r.snapshot AS TEXT),'$.turn_id') AND a.item_id=json_extract(q.value,'$.id') AND a.status IN ('accepted','skipped'))))`
		if action == "dismiss_read" {
			guard += " AND pinned_at=0 AND unread=0"
		}
	default:
		return false, nil
	}
	result, err := s.DB.ExecContext(ctx, "UPDATE conversation_runs AS r SET "+set+" WHERE "+guard+" AND session_id=? AND run_id=?", append(args, session, id)...)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n == 1, err
}

type receiptState struct {
	Status       string   `json:"status"`
	Title        string   `json:"title"`
	Ended        int64    `json:"ended"`
	RequestKind  string   `json:"request_kind"`
	Verification string   `json:"verification"`
	Failures     []string `json:"verification_failures"`
}

func (s *Store) SaveRunReceipt(ctx context.Context, r RunReceipt) error {
	var state receiptState
	if err := json.Unmarshal(r.Snapshot, &state); err != nil {
		return err
	}
	_, err := s.DB.ExecContext(ctx, `INSERT INTO conversation_runs(session_id,run_id,admitted,snapshot,preview,run_status,ended_at,run_title,has_question,verification_failed,unread)
 VALUES(?,?,?,?,?,?,?,?,?,?,? IN ('completed','succeeded','failed','errored','interrupted','stopped','canceled','cancelled','shutdown','exited'))
 ON CONFLICT(session_id,run_id) DO UPDATE SET snapshot=excluded.snapshot,preview=excluded.preview,
 run_status=excluded.run_status,ended_at=excluded.ended_at,run_title=excluded.run_title,has_question=excluded.has_question,
 verification_failed=excluded.verification_failed,unread=excluded.unread
 WHERE admitted=excluded.admitted AND preview IS NULL AND NOT (`+terminalRun+`)`, r.Session, r.ID, r.Admitted, r.Snapshot, r.Preview, state.Status, state.Ended, state.Title, state.RequestKind == "question", state.Verification == "failed" || len(state.Failures) > 0, state.Status)
	return err
}
