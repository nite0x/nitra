package store

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"testing"

	"github.com/nite0x/nitra/internal/model"
)

func TestRunStateMigrationAndRestart(t *testing.T) {
	dir := t.TempDir()
	db, err := sql.Open("sqlite", filepath.Join(dir, "nitra.db"))
	if err != nil {
		t.Fatal(err)
	}
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err := migrateSessions(tx); err != nil {
		t.Fatal(err)
	}
	_, err = tx.Exec(`INSERT INTO sessions(id,name,cwd,created_at,updated_at,source) VALUES('s','Legacy','',1,2,'local');
 INSERT INTO conversation_runs(session_id,run_id,admitted,snapshot,reviewed_at) VALUES
 ('s','a',1,'{"status":"completed","ended":10,"review":"pending"}',0),
 ('s','b',2,'{"status":"completed","ended":20}',23),
 ('s','c',3,'{"status":"failed","ended":30}',0),
 ('s','d',4,'{"status":"completed","ended":40,"review_policy":"manual"}',0)`)
	if err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	db.Close()
	ctx := t.Context()
	for pass := range 2 {
		st, err := Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		rows, err := st.RunHistoryPage(ctx, "", "", "", nil)
		if err != nil || len(rows) != 4 || rows[3].Reviewed || rows[3].Unread || rows[3].ReadAt != 10 || rows[2].ReviewedAt != 23 || rows[1].PinnedAt > 0 != (pass == 1) || rows[3].UnreadAt != 0 {
			t.Fatalf("migration pass %d: %+v %v", pass, rows, err)
		}
		if ok, err := st.UpdateRunState(ctx, "s", "d", "dismiss", "", 0); ok || err != nil {
			t.Fatalf("manual dismissed: %v %v", ok, err)
		}
		if ok, err := st.UpdateRunState(ctx, "s", "c", "pin", "", 0); !ok || err != nil {
			t.Fatal(ok, err)
		}
		st.Close()
	}
}

func TestRunDecisionsAndPaging(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	ctx := t.Context()
	if err := st.SaveSession(model.Session{ID: "s", Name: "Example"}); err != nil {
		t.Fatal(err)
	}
	for i := range 85 {
		r := RunReceipt{Session: "s", ID: fmt.Sprintf("%03d", i), Admitted: int64(i + 1), Snapshot: []byte(`{"status":"completed","ended":99,"title":"Build"}`)}
		if i == 0 {
			r.Snapshot = []byte(`{"status":"failed","verification":"failed","ended":99}`)
		}
		if err := st.SaveRunReceipt(ctx, r); err != nil {
			t.Fatal(err)
		}
	}
	first, err := st.RunHistoryPage(ctx, "", "build", "completed", nil)
	if err != nil || len(first) != 41 || first[39].ID != "045" {
		t.Fatal(len(first), err)
	}
	second, err := st.RunHistoryPage(ctx, "", "Example", "unread", &RunCursor{99, "s", "045"})
	if err != nil || len(second) != 41 || second[0].ID != "044" {
		t.Fatal(len(second), err)
	}
	state := func(action, attention string, want bool) {
		t.Helper()
		if ok, err := st.UpdateRunState(ctx, "s", "000", action, attention, 0); ok != want || err != nil {
			t.Fatal(action, ok, err)
		}
	}
	state("read", "", true)
	state("unread", "", true)
	state("auto_read", "", false)
	state("ignore", "manual_review", false)
	state("ignore", "execution_error", true)
	state("dismiss", "", false)
	state("ignore", "verification_failed", true)
	state("dismiss", "", true)
	state("pin", "", true)
	state("dismiss_read", "", false)
	if err := st.SaveRunReceipt(ctx, RunReceipt{Session: "s", ID: "000", Admitted: 1, Snapshot: []byte(`{"status":"completed"}`)}); err != nil {
		t.Fatal(err)
	}
	rows, err := st.RunHistoryPage(ctx, "", "", "failed", nil)
	if err != nil || len(rows) != 1 || rows[0].ReadAt == 0 || !rows[0].Unread || rows[0].DismissedAt != 0 || rows[0].PinnedAt == 0 || len(rows[0].Ignored) != 2 {
		t.Fatal(rows, err)
	}
	state("unpin", "", true)
	state("read", "", true)
	state("dismiss_read", "", true)
	unread, err := st.UnreadSessions(ctx, "")
	if err != nil || len(unread) != 1 {
		t.Fatal(unread, err)
	}
	if _, err := st.DB.Exec("DELETE FROM sessions WHERE id='s'"); err != nil {
		t.Fatal(err)
	}
	if rows, err := st.RunHistoryPage(ctx, "", "", "", nil); err != nil || len(rows) != 0 {
		t.Fatal(len(rows), err)
	}
}

func TestRunHistoryBeyondLegacyLimit(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.SaveSession(model.Session{ID: "s", Name: "A"}); err != nil {
		t.Fatal(err)
	}
	_, err = st.DB.Exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000)
 INSERT INTO conversation_runs(session_id,run_id,admitted,ended_at,run_status,run_title,snapshot)
 SELECT 's',printf('%05d',i),i,i,'completed','Task '||i,'{}' FROM n`)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := st.RunHistoryPage(t.Context(), "", "Task 999", "completed", nil)
	if err != nil || len(rows) != 11 || rows[10].ID != "00999" {
		t.Fatal(err, len(rows))
	}
	exact, err := st.RunReceipts(t.Context(), "s", "00001", true, true)
	if err != nil || len(exact) != 1 || !exact[0].Historical || exact[0].ID != "00001" {
		t.Fatal(err, exact)
	}
	rows, err = st.RunHistoryPage(t.Context(), "", "", "", &RunCursor{2, "s", "00002"})
	if err != nil || len(rows) != 1 || rows[0].ID != "00001" {
		t.Fatal(err, rows)
	}
}
