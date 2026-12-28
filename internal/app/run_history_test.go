package app

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/session"
	"github.com/nite0x/nitra/internal/store"
)

func TestHistoryAndBoardUseIndependentTurnDecisions(t *testing.T) {
	a, _, _ := executionTaskFixture(t)
	db := a.Execution.Store
	if err := db.SaveSession(model.Session{ID: "turns", Name: "Indexed conversation", Cwd: t.TempDir()}); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	for i := 1; i <= 45; i++ {
		id := fmt.Sprintf("run-%02d", i)
		row := session.RunOverview{Session: "turns", ID: id, TurnID: "provider-" + id, Title: "Compile", Started: now - 70, Ended: now - 45 + int64(i), Status: "completed", Provider: "codex", Summary: "private preview", Review: "pending", Files: []session.HistoryFileChange{{Path: "private.go"}}}
		snapshot, err := json.Marshal(row)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.SaveRunReceipt(t.Context(), store.RunReceipt{Session: row.Session, ID: id, Snapshot: snapshot, Admitted: int64(i)}); err != nil {
			t.Fatal(err)
		}
	}
	type result struct {
		Rows   []liveRun `json:"rows"`
		Unread []string  `json:"unread_sessions"`
		Next   string    `json:"next"`
	}
	get := func(path string) result {
		t.Helper()
		var out result
		code, raw := call(t, a, "GET", "/api/runs"+path, nil)
		if code != 200 || json.Unmarshal(raw, &out) != nil {
			t.Fatalf("GET %s: %d %s", path, code, raw)
		}
		if strings.HasPrefix(path, "/history") && (strings.Contains(string(raw), "private") || strings.Contains(string(raw), "pending")) {
			t.Fatalf("history leaked preview or inferred review: %s", raw)
		}
		return out
	}
	mutate := func(id, action string) {
		t.Helper()
		if code, raw := call(t, a, "POST", "/api/runs/state", map[string]string{"id": id, "session": "turns", "action": action}); code != 200 {
			t.Fatalf("%s: %d %s", action, code, raw)
		}
	}
	const board = "?lifecycle=1&desk=1"
	if data := get(board); len(data.Rows) != 1 || data.Rows[0].ID != "run-45" || len(data.Unread) != 1 {
		t.Fatal(data)
	}
	page := get("/history?q=INDEXED&filter=unread")
	if len(page.Rows) != 40 || page.Next == "" || page.Rows[0].TurnID != "provider-run-45" {
		t.Fatal(len(page.Rows), page.Next)
	}
	tail := get("/history?q=INDEXED&filter=unread&cursor=" + url.QueryEscape(page.Next))
	if len(tail.Rows) != 5 || tail.Rows[0].ID != "run-05" || tail.Next != "" {
		t.Fatal(len(tail.Rows), tail.Next)
	}
	mutate("run-45", "read")
	mutate("run-45", "dismiss")
	if data := get(board); len(data.Rows) != 0 || len(data.Unread) != 1 {
		t.Fatal(data)
	}
	mutate("run-02", "pin")
	if data := get(board); len(data.Rows) != 1 || data.Rows[0].ID != "run-02" || !data.Rows[0].Unread {
		t.Fatal(data)
	}
	mutate("run-02", "unpin")
	if rows := get(board).Rows; len(rows) != 0 {
		t.Fatal(rows)
	}
	if rows := get("/history?filter=unread").Rows; len(rows) != 40 || rows[0].ID != "run-44" {
		t.Fatal(rows)
	}
	if code, _ := call(t, a, "GET", "/api/runs/history?cursor=bad", nil); code != 400 {
		t.Fatal(code)
	}
}
