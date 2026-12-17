package session

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/store"
)

func monitoredTurn(t *testing.T, a *Service, session, id string) *ChatRun {
	t.Helper()
	if err := a.Execution.Store.SaveSession(model.Session{ID: session, Cwd: t.TempDir(), Name: session}); err != nil {
		t.Fatal(err)
	}
	r := &ChatRun{session: session, state: ChatState{ID: id, TurnID: "turn-" + id, Busy: true, Status: "running"}, cancel: func() {}, finished: make(chan struct{})}
	if err := a.publishRun(r); err != nil {
		t.Fatal(err)
	}
	return r
}

func snapshots(t *testing.T, a *Service, q RunQuery, want int) []RunOverview {
	t.Helper()
	rows, err := a.RunSnapshots(t.Context(), q)
	if err != nil || len(rows) != want {
		t.Fatalf("runs: %+v %v", rows, err)
	}
	return rows
}

func reviewStatus(a *Service, id string) int {
	w := httptest.NewRecorder()
	a.ReviewRunHandler(w, httptest.NewRequest("POST", "/api/runs/review", strings.NewReader(fmt.Sprintf(`{"session":"s","id":%q}`, id))))
	return w.Code
}

func TestRunReceiptsLiveSelectionAndLateEvents(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "s", "a")
	defer a.finishRun(r)
	other := monitoredTurn(t, a, "other", "a")
	defer a.finishRun(other)
	send := func(method, params string) {
		r.handle(codex.Event{Method: method, Params: []byte(`{"threadId":"s","turnId":"turn-a",` + params + `}`)})
	}
	ask := codex.Event{ID: []byte("42"), Method: "item/commandExecution/requestApproval", Params: []byte(`{"threadId":"s","turnId":"turn-a","command":"PRIVATE"}`)}
	r.handle(ask)
	r.handle(ask)
	other.change(func(s *ChatState) { s.Entries = []HistoryEntry{{Kind: "assistant", Text: "OTHER"}} })
	q := RunQuery{Agent: "s", ID: "a"}
	selected := func(q RunQuery) RunOverview {
		rows := snapshots(t, a, q, 2)
		for _, row := range rows {
			if row.Session == "other" && (row.Entries != nil || len(row.Approvals) > 0 || row.Summary != "") {
				t.Fatal("other conversation leaked")
			}
		}
		for _, row := range rows {
			if row.Session == "s" {
				return row
			}
		}
		t.Fatal("missing selection")
		return RunOverview{}
	}
	if row := selected(RunQuery{Agent: "s", ID: "b"}); len(row.Approvals) != 0 || row.RequestID == "" || row.WaitingSince == 0 || len(row.Attention) != 1 {
		t.Fatal(row)
	}
	row := selected(q)
	if len(row.Approvals) != 1 || row.RequestID != row.Approvals[0].ID || row.RequestKind != "approval" || !strings.Contains(row.Approvals[0].Details, "PRIVATE") {
		t.Fatal(row)
	}
	send("serverRequest/resolved", `"requestId":42`)
	r.handle(ask)
	send("item/completed", `"item":{"id":"cmd","type":"commandExecution","command":"echo PRIVATE","aggregatedOutput":"LOG","status":"completed","exitCode":0}`)
	send("item/started", `"item":{"id":"cmd","type":"commandExecution","status":"running"}`)
	send("item/commandExecution/outputDelta", `"itemId":"cmd","delta":"late"`)
	row = selected(q)
	if row.RequestID != "" || len(row.Approvals) != 0 || row.WaitingSince != 0 || row.Commands != 1 || row.Steps[0].Status != "completed" || strings.TrimSpace(row.Output) != "LOG" {
		t.Fatal(row)
	}
	send("turn/completed", `"turn":{"id":"turn-a","status":"completed"}`)
	send("turn/completed", `"turn":{"id":"turn-a","status":"failed"}`)
	r.handle(ask)
	row = selected(q)
	if row.Status != "completed" || row.Ended == 0 || row.CanStop || row.RequestID != "" || row.Review != "" {
		t.Fatal(row)
	}
}

func TestRunReceiptsRestartAndReview(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "s", "one")
	complete := func(s *ChatState) {
		s.Status = "completed"
		s.Busy = false
		s.Entries = []HistoryEntry{{Kind: "user", Text: "PRIVATE"}, {Kind: "command", Command: "sh PRIVATE"}, {Kind: "activity", Tool: "计划", Text: "the plan"}, {Kind: "assistant", Text: "result"}}
	}
	r.change(complete)
	end := r.monitor.ended
	r.change(func(s *ChatState) { s.PredictionPending = false })
	a.finishRun(r)
	b := New(a.Execution)
	defer b.Close()
	card := snapshots(t, b, RunQuery{Cards: true}, 1)[0]
	if card.Summary != "result" || len(card.Entries) != 0 || card.Plan != "" || len(card.Approvals) != 0 {
		t.Fatal(card)
	}
	query := RunQuery{Agent: "s", ID: "one"}
	row := snapshots(t, b, query, 1)[0]
	raw, _ := json.Marshal(row)
	if row.Ended != end || row.Review != "pending" || row.Plan != "the plan" || row.Summary != "result" || strings.Contains(string(raw), "PRIVATE") {
		t.Fatal(string(raw))
	}
	if status := reviewStatus(b, "not-this-id"); status != 409 {
		t.Fatal(status)
	}
	b.Execution.ReadOnlySessions = true
	if status := reviewStatus(b, "one"); status != 405 {
		t.Fatal(status)
	}
	b.Execution.ReadOnlySessions = false
	if status := reviewStatus(b, "one"); status != 200 {
		t.Fatal(status)
	}
	if status := reviewStatus(b, "one"); status != 409 {
		t.Fatal(status)
	}
	snapshots(t, b, query, 0)
	query.History = true
	if got := snapshots(t, b, query, 1)[0]; got.Review != "accepted" || !got.Historical || !got.ReadOnly {
		t.Fatal(got)
	}
	a.recordRun(r, false)
	second := monitoredTurn(t, b, "s", "two")
	second.change(complete)
	third := monitoredTurn(t, b, "s", "three")
	third.change(complete)
	b.finishRun(third)
	b.finishRun(second)
	if reviewStatus(b, "two") != 409 {
		t.Fatal("accepted superseded turn")
	}
	if row := snapshots(t, b, RunQuery{}, 1)[0]; row.ID != "three" || row.Review != "pending" || row.Summary != "" {
		t.Fatal(row)
	}
	if got := snapshots(t, b, query, 3)[2]; got.Review != "accepted" {
		t.Fatal(got)
	}
	if err := a.Execution.Store.ObserveSessionArchive("s", true, time.Now().UnixNano()); err != nil {
		t.Fatal(err)
	}
	snapshots(t, b, query, 0)
	if reviewStatus(b, "three") != 409 {
		t.Fatal("accepted archived turn")
	}
}

func TestRunReceiptsPendingAsyncAfterEviction(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "s", "one")
	r.change(func(s *ChatState) {
		s.Status = "completed"
		s.Busy = false
		s.Entries = []HistoryEntry{{ID: "ask", TurnID: "turn-one", Kind: "assistant", Delivery: "async", Questions: []ChatQuestion{{ID: "0", Header: "Question"}}}}
	})
	a.finishRun(r)
	b := New(a.Execution)
	defer b.Close()
	if !b.currentAsyncRun(t.Context(), "s", "one", "turn-one", "ask") || b.currentAsyncRun(t.Context(), "s", "one", "turn-one", "wrong") {
		t.Fatal("request identity")
	}
	key := store.AsyncQuestionKey{Turn: "turn-one", Item: "ask"}
	if err := a.Execution.Store.SaveAsyncAnswer(t.Context(), "s", key, "req", "fingerprint", "pending"); err != nil {
		t.Fatal(err)
	}
	q := RunQuery{Agent: "s", ID: "one"}
	row := snapshots(t, b, q, 1)[0]
	if row.RequestKind != "question" || row.WaitingSince == 0 || len(row.Entries) != 1 || row.Entries[0].QuestionStatus != "pending" {
		t.Fatal(row)
	}
	if err := a.Execution.Store.AcceptAsyncAnswer(t.Context(), "s", "req"); err != nil {
		t.Fatal(err)
	}
	if b.currentAsyncRun(t.Context(), "s", "one", "turn-one", "ask") {
		t.Fatal("accepted pending question still actionable")
	}
}

func TestRunEventsStreamReconnectAndShutdown(t *testing.T) {
	a := testApp(t).Service
	server := httptest.NewServer(http.HandlerFunc(a.RunEventsHandler))
	defer server.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	for i := range 2 {
		req, _ := http.NewRequestWithContext(ctx, "GET", server.URL, nil)
		resp, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		reader := bufio.NewReader(resp.Body)
		read := func() {
			line, err := reader.ReadString('\n')
			if line != "data: 1\n" || err != nil {
				t.Fatal(line, err)
			}
			if _, err = reader.ReadString('\n'); err != nil {
				t.Fatal(err)
			}
		}
		read()
		a.runEvents.notify()
		read()
		if i == 1 {
			a.CloseChats()
			if _, err := reader.ReadByte(); err == nil || ctx.Err() != nil {
				t.Fatal("shutdown left observer active")
			}
		}
		resp.Body.Close()
	}
}

func TestRunCenterSelectedEntriesAndInterruptedHistory(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "s", "one")
	private := "PRIVATE"
	r.change(func(s *ChatState) {
		s.Entries = []HistoryEntry{
			{Kind: "user", Text: private},
			{Kind: "reasoning", Text: private},
			{ID: "write", Kind: "tool", Tool: "write", Command: private, Output: &private, FileChanges: []HistoryFileChange{{Path: "a.txt"}}},
			{ID: "tool", Kind: "tool", Tool: "api", Command: private, Output: &private},
			{ID: "edit", Kind: "change", Text: "patch", FileChanges: []HistoryFileChange{{Path: "b.txt", Additions: 2}}},
			{ID: "activity", Kind: "activity", Tool: "mcp", Text: private},
		}
	})
	q := RunQuery{Agent: "s", ID: "one"}
	check := func(row RunOverview) {
		raw, _ := json.Marshal(row)
		if strings.Contains(string(raw), private) || len(row.Files) != 2 || row.Files[0].Path != "a.txt" || len(row.Steps) != 4 || !strings.Contains(string(raw), "patch") {
			t.Fatal(string(raw))
		}
	}
	check(snapshots(t, a, q, 1)[0])
	r.change(func(s *ChatState) { s.Status = "interrupted"; s.Busy = false })
	a.finishRun(r)
	b := New(a.Execution)
	defer b.Close()
	snapshots(t, b, q, 0)
	q.History = true
	row := snapshots(t, b, q, 1)[0]
	if !row.Historical || !row.ReadOnly || row.Review != "" {
		t.Fatal(row)
	}
	check(row)
}
