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
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/platform"
	"github.com/nite0x/nitra/internal/store"
)

func monitoredTurn(t *testing.T, a *Service, session, id string) *ChatRun {
	t.Helper()
	return turnWithPolicy(t, a, session, id, "")
}

func turnWithPolicy(t *testing.T, a *Service, session, id, policy string) *ChatRun {
	t.Helper()
	if err := a.Execution.Store.SaveSession(model.Session{ID: session, Cwd: t.TempDir(), Name: session}); err != nil {
		t.Fatal(err)
	}
	r := &ChatRun{reviewPolicy: policy, session: session, state: ChatState{ID: id, TurnID: "turn-" + id, Busy: true, Status: "running"}, cancel: func() {}, finished: make(chan struct{})}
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
	q.History = true
	row = selected(q)
	if row.Status != "completed" || row.Historical || row.VisibleUntil != row.Ended+recentRunSeconds || row.Ended == 0 || row.CanStop || row.RequestID != "" || row.Review != "" {
		t.Fatal(row)
	}
}

func TestRunReceiptsRestartAndReview(t *testing.T) {
	a := testApp(t).Service
	r := turnWithPolicy(t, a, "s", "one", "manual")
	complete := func(s *ChatState) {
		s.Status = "completed"
		s.Busy = false
		s.Entries = []HistoryEntry{{Kind: "user", Text: "PRIVATE"}, {Kind: "command", Command: "sh PRIVATE"}, {Kind: "activity", Tool: "计划", Text: "the plan"}, {ID: "patch", TurnID: s.TurnID, Kind: "change", Status: "completed", FileChanges: []HistoryFileChange{{Path: "edited.go", Additions: 1}}}, {Kind: "assistant", Text: "result"}}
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
	snapshots(t, b, query, 1)
	query.History = true
	if got := snapshots(t, b, query, 1)[0]; got.Review != "accepted" || got.Historical || got.ReviewedAt == 0 {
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
			{ID: "write", Kind: "tool", Tool: "write", Status: "completed", Command: private, Output: &private, FileChanges: []HistoryFileChange{{Path: "a.txt"}}},
			{ID: "tool", Kind: "tool", Tool: "api", Command: private, Output: &private},
			{ID: "edit", Kind: "change", Status: "completed", Text: "patch", FileChanges: []HistoryFileChange{{Path: "b.txt", Additions: 2}}},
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
	snapshots(t, b, q, 1)
	q.History = true
	row := snapshots(t, b, q, 1)[0]
	if row.Historical || row.VisibleUntil != row.Ended+stoppedRunSeconds || row.Review != "" {
		t.Fatal(row)
	}
	check(row)
}

func TestRunReceiptsPlainAnswerAppearsInRecentAndHistory(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "s", "ordinary")
	r.change(func(s *ChatState) {
		s.Status, s.Busy = "completed", false
		s.Entries = []HistoryEntry{{Kind: "assistant", ID: "answer", TurnID: s.TurnID, Text: "A plain answer"}}
	})
	a.finishRun(r)
	check := func(service *Service) {
		snapshots(t, service, RunQuery{Cards: true}, 1)
		q := RunQuery{History: true, Agent: "s", ID: "ordinary"}
		row := snapshots(t, service, q, 1)[0]
		if row.Historical || !row.Unread || row.Review != "" || row.Summary != "A plain answer" || reviewStatus(service, "ordinary") != 409 {
			t.Fatal(row)
		}
	}
	check(a)
	restarted := New(a.Execution)
	defer restarted.Close()
	check(restarted)
}

func TestRunReceiptsResolveOnlyCurrentQuestion(t *testing.T) {
	a := testApp(t).Service
	r := turnWithPolicy(t, a, "s", "questions", "manual")
	r.change(func(s *ChatState) {
		s.Status, s.Busy = "completed", false
		s.Entries = []HistoryEntry{{Kind: "change", ID: "edit", TurnID: s.TurnID, Status: "completed", FileChanges: []HistoryFileChange{{Path: "file.go", Additions: 2}}}, {Kind: "assistant", ID: "ask", TurnID: s.TurnID, Delivery: "async", Questions: []ChatQuestion{{ID: "1", Header: "check"}}}}
	})
	a.finishRun(r)
	b := New(a.Execution)
	defer b.Close()
	for _, service := range []*Service{a, b} {
		row := snapshots(t, service, RunQuery{}, 1)[0]
		if row.RequestKind != "question" || row.Review != "" || reviewStatus(service, "questions") != 409 {
			t.Fatal(row)
		}
	}
	key := store.AsyncQuestionKey{Turn: "turn-questions", Item: "ask"}
	if err := a.Execution.Store.SaveAsyncAnswer(t.Context(), "s", key, "id", "digest", "skipped"); err != nil {
		t.Fatal(err)
	}
	for _, service := range []*Service{a, b} {
		q := RunQuery{Agent: "s", ID: "questions", Summary: true}
		row := snapshots(t, service, q, 1)[0]
		if row.RequestKind != "" || row.Review != "pending" || len(row.Files) != 1 || len(row.Entries) > 0 {
			t.Fatal(row)
		}
	}
	if reviewStatus(b, "questions") != 200 || reviewStatus(a, "questions") != 409 {
		t.Fatal("cross-window duplicate acceptance")
	}
}

func TestRunReceiptsLegacyDisconnectAndPrivateData(t *testing.T) {
	a := testApp(t).Service
	cwd := t.TempDir()
	if err := a.Execution.Store.SaveSession(model.Session{ID: "s", Cwd: cwd}); err != nil {
		t.Fatal(err)
	}
	saved := RunOverview{ID: "saved", Session: "s", TurnID: "native", Provider: "codex", Status: "waiting", RequestID: "stale", RequestKind: "approval", CanStop: true, CanRetry: true, HasLog: true, ApprovalNote: "PASSWORD=plain-value", Files: []HistoryFileChange{{Path: "/Users/private-account/project/file.go"}}, Children: []RunChild{{ID: "real", Path: "/Users/private-account/private"}}}
	payload, _ := json.Marshal(saved)
	if err := a.Execution.Store.SaveRunReceipt(t.Context(), store.RunReceipt{Session: "s", ID: "saved", Admitted: 1, Snapshot: payload}); err != nil {
		t.Fatal(err)
	}
	row := snapshots(t, a, RunQuery{Agent: "s", ID: "saved"}, 1)[0]
	raw, _ := json.Marshal(row)
	if row.Status != "unknown" || row.RequestKind != "" || row.CanStop || row.CanRetry || row.HasLog || len(row.Files) != 0 || strings.Contains(string(raw), "private-account") || strings.Contains(string(raw), "plain-value") || !row.ChangeScopeUnknown {
		t.Fatalf("restored stale grants or untrusted fields, status=%s, request=%s, stop=%t, retry=%t, log=%t", row.Status, row.RequestKind, row.CanStop, row.CanRetry, row.HasLog)
	}
	if reviewStatus(a, "saved") != 409 {
		t.Fatal("orphaned approval granted review")
	}
}

func TestRunReceiptsRestorePendingAnswersInOrder(t *testing.T) {
	a := testApp(t).Service
	r := turnWithPolicy(t, a, "s", "many", "manual")
	r.change(func(s *ChatState) {
		s.Status, s.Busy = "completed", false
		s.Entries = []HistoryEntry{{ID: "edit", TurnID: s.TurnID, Kind: "change", Status: "completed", FileChanges: []HistoryFileChange{{Path: "work.go", Additions: 1}}}}
		for _, id := range []string{"earlier", "later"} {
			s.Entries = append(s.Entries, HistoryEntry{Kind: "assistant", ID: id, TurnID: s.TurnID, Delivery: "async", Questions: []ChatQuestion{{ID: "0", Header: id}}})
		}
	})
	a.finishRun(r)
	b := New(a.Execution)
	defer b.Close()
	for idx, id := range []string{"later", "earlier", ""} {
		for _, service := range []*Service{a, b} {
			row := snapshots(t, service, RunQuery{Summary: true, Agent: "s", ID: "many"}, 1)[0]
			if row.RequestID != id || (row.Review == "pending") != (id == "") {
				t.Fatalf("after %d answers got %q review=%q expected %q", idx, row.RequestID, row.Review, id)
			}
		}
		if id != "" {
			if reviewStatus(b, "many") != 409 {
				t.Fatal("accepted with a question still open")
			}
			err := a.Execution.Store.SaveAsyncAnswer(t.Context(), "s", store.AsyncQuestionKey{Turn: "turn-many", Item: id}, "req-"+id, id, "skipped")
			if err != nil {
				t.Fatal(err)
			}
		}
	}
}

func TestRunReceiptsRestoreTruncatedQuestion(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "session", "many")
	r.change(func(s *ChatState) {
		s.TurnID, s.Status, s.Busy = "turn", "completed", false
		s.Entries = []HistoryEntry{{Kind: "assistant", ID: "async-question", TurnID: s.TurnID, Delivery: "async", Questions: []ChatQuestion{{ID: "0", Header: "early"}}}}
		for i := range 105 {
			s.Entries = append(s.Entries, HistoryEntry{ID: fmt.Sprint(i), TurnID: s.TurnID, Kind: "change", Status: "completed", FileChanges: []HistoryFileChange{{Path: "demo.go", Additions: 1}}})
		}
		s.Entries = append(s.Entries, HistoryEntry{Kind: "assistant", ID: "later", TurnID: s.TurnID, Delivery: "async", Questions: []ChatQuestion{{ID: "0", Header: "later"}}})
	})
	a.finishRun(r)
	b := New(a.Execution)
	defer b.Close()
	reads := 0
	b.openSessions = func(context.Context) (codex.SessionClient, error) {
		reads++
		return &fakeSessionClient{request: func(method string, params map[string]any) (any, error) {
			switch method {
			case "thread/read":
				return map[string]any{"thread": map[string]any{"id": "session", "cwd": t.TempDir(), "historyMode": "paginated"}}, nil
			case "thread/items/list":
				item := asyncQuestionItem()
				item["text"] = "PRIVATE_UNRELATED"
				item["questions"] = []any{map[string]any{"title": "Authorization: Bearer hiddenvalue"}}
				return map[string]any{"data": []any{map[string]any{"turnId": "turn", "item": item}}}, nil
			}
			return nil, fmt.Errorf("unexpected call %q", method)
		}}, nil
	}
	query := RunQuery{Agent: "session", ID: "many"}
	snapshots(t, b, query, 1) // Later question is already in the preview.
	if err := a.Execution.Store.SaveAsyncAnswer(t.Context(), "session", store.AsyncQuestionKey{Turn: "turn", Item: "later"}, "req-later", "digest", "skipped"); err != nil {
		t.Fatal(err)
	}
	snapshots(t, b, RunQuery{Cards: true}, 1)
	if !b.currentAsyncRun(t.Context(), "session", "many", "turn", "async-question") {
		t.Fatal("earlier question was not selected")
	}
	b.Execution.ReadOnlySessions = true
	snapshots(t, b, query, 1)
	b.Execution.ReadOnlySessions = false
	if reads != 0 {
		t.Fatalf("unexpected provider history reads: %d", reads)
	}
	row := snapshots(t, b, query, 1)[0]
	raw, _ := json.Marshal(row.Entries)
	if reads != 1 || row.RequestID != "async-question" || len(row.Steps) != 100 || row.StepCount != 105 || len(row.Entries) > 100 || len(raw) > 128<<10 ||
		!strings.Contains(string(raw), "[redacted]") || strings.Contains(string(raw), "hiddenvalue") || strings.Contains(string(raw), "PRIVATE_UNRELATED") {
		t.Fatalf("reads=%d request=%s steps=%d total=%d entries=%d bytes=%d", reads, row.RequestID, len(row.Steps), row.StepCount, len(row.Entries), len(raw))
	}
}

func TestRunReceiptsRejectUnconfirmedChangeEvidence(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "s", "incomplete")
	r.change(func(s *ChatState) {
		s.Status, s.Busy = "completed", false
		for i, status := range []string{"", "failed", "interrupted", "inProgress", "declined"} {
			s.Entries = append(s.Entries, HistoryEntry{ID: fmt.Sprint(i), TurnID: s.TurnID, Kind: "change", Status: status, FileChanges: []HistoryFileChange{{Path: "unconfirmed.go", Additions: 1}}})
		}
	})
	a.finishRun(r)
	if row := snapshots(t, a, RunQuery{}, 1)[0]; len(row.Files) > 0 || row.Review != "" {
		t.Fatal(row)
	}
	if reviewStatus(a, "incomplete") != 409 {
		t.Fatal("unconfirmed edits reached acceptance")
	}
}

func TestRunReceiptsRecoverAfterHostReboot(t *testing.T) {
	a := testApp(t).Service
	boot := platform.BootTimeUnix()
	if boot <= 1 || boot > time.Now().Unix() {
		t.Fatalf("invalid system boot time %d", boot)
	}
	db := a.Execution.Store
	save := func(id, provider, status string, started int64, preview []byte) {
		t.Helper()
		if err := db.SaveSession(model.Session{ID: id, Cwd: t.TempDir(), Provider: model.ProviderCodex}); err != nil {
			t.Fatal(err)
		}
		row := RunOverview{ID: id, Session: id, Provider: provider, Status: status, Started: started, Branch: "feature"}
		raw, err := json.Marshal(row)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.SaveRunReceipt(t.Context(), store.RunReceipt{Session: id, ID: id, Admitted: time.Unix(started, 0).UnixNano(), Snapshot: raw, Preview: preview}); err != nil {
			t.Fatal(err)
		}
	}
	save("orphan", "codex", "unknown", boot-1, nil)
	save("same-boot", "codex", "unknown", time.Now().Unix(), nil)
	save("cloud", model.ProviderCodexCloud, "unknown", boot-1, nil)
	save("disconnected", "codex", "unknown", boot-1, []byte("null"))
	save("done", "codex", "completed", boot-1, nil)
	if err := db.InterruptPreBootRuns(t.Context(), 0); err != nil {
		t.Fatal(err)
	}
	query := func(id string) RunQuery { return RunQuery{Agent: id, ID: id, Summary: true} }
	remote := New(&execution.Service{Store: db, Remote: &execution.Client{}})
	remote.Close()
	snapshots(t, a, query("orphan"), 1)
	for range 2 {
		b := New(a.Execution)
		defer b.Close()
		q := query("orphan")
		snapshots(t, b, q, 0)
		q.History = true
		row := snapshots(t, b, q, 1)[0]
		if row.Status != "interrupted" || !row.Historical || !row.ReadOnly || row.CanStop || row.CanRetry || row.Error != "" || row.Ended != 0 || row.Branch != "feature" {
			t.Fatalf("unexpected recovery: %+v", row)
		}
		for _, id := range []string{"same-boot", "disconnected", "cloud", "done"} {
			receipts, err := db.RunReceipts(t.Context(), id, id, true, true)
			if err != nil || len(receipts) != 1 {
				t.Fatalf("%s: %v", id, err)
			}
			var saved RunOverview
			want := "unknown"
			if id == "done" {
				want = "completed"
			}
			if json.Unmarshal(receipts[0].Snapshot, &saved) != nil || saved.Status != want {
				t.Fatalf("%s: %s", id, receipts[0].Snapshot)
			}
		}
	}
}
