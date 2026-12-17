package session

import (
	"testing"

	"github.com/nite0x/nitra/internal/codex"
)

func TestRunContextConfirmedChangesAndChildren(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "s", "one")
	send := func(method, item string) {
		r.handle(codex.Event{Method: method, Params: []byte(`{"threadId":"s","turnId":"turn-one","item":` + item + `}`)})
	}
	send("item/started", `{"type":"fileChange","id":"proposed","changes":[{"path":"unapproved","diff":"+line"}]}`)
	send("item/completed", `{"type":"fileChange","id":"rejected","status":"declined","changes":[{"path":"rejected","diff":"+line"}]}`)
	if row := snapshots(t, a, RunQuery{}, 1)[0]; len(row.Files) != 0 {
		t.Fatalf("unconfirmed files: %+v", row.Files)
	}
	send("item/completed", `{"type":"fileChange","id":"proposed","status":"completed"}`)
	send("item/completed", `{"type":"fileChange","id":"more","status":"completed","changes":[{"path":"unapproved","diff":"-one\n+two"}]}`)
	send("item/completed", `{"type":"collabAgentToolCall","id":"spawn","receiverThreadIds":["s","child","child"],"agentsStates":{"child":{"status":"running"}}}`)
	send("item/completed", `{"type":"subAgentActivity","id":"done","kind":"completed","agentThreadId":"child","agentPath":"reviewer"}`)
	r.change(func(s *ChatState) {
		s.BackgroundID = "observed-track"
		s.Busy, s.Status = false, "completed"
	})
	check := func(row RunOverview) {
		t.Helper()
		if len(row.Files) != 1 || row.Files[0].Additions != 2 || row.Files[0].Deletions != 1 ||
			len(row.Children) != 1 || row.Children[0].ID != "child" || row.Children[0].Status != "completed" ||
			row.BackgroundID != "observed-track" || row.Review != "pending" {
			t.Fatalf("unexpected context: %+v", row)
		}
	}
	check(snapshots(t, a, RunQuery{}, 1)[0])
	a.finishRun(r)
	b := New(a.Execution)
	defer b.Close()
	check(snapshots(t, b, RunQuery{}, 1)[0])
	next := monitoredTurn(t, b, "s", "two")
	defer b.finishRun(next)
	if row := snapshots(t, b, RunQuery{}, 1)[0]; row.BackgroundID != "" || len(row.Children)+len(row.Files) != 0 {
		t.Fatalf("old context leaked into new turn: %+v", row)
	}
}

func TestRunContextTerminalStatus(t *testing.T) {
	a := &Service{}
	for _, test := range []struct {
		status, want   string
		stop, canceled bool
	}{
		{"interrupted", "stopped", true, true},
		{"interrupted", "interrupted", false, false},
		{"interrupted", "canceled", false, true},
		{"cancelled", "canceled", false, false},
		{"failed", "failed", false, false},
	} {
		r := &ChatRun{stopRequested: test.stop, monitor: runMonitor{providerCanceled: test.canceled}, state: ChatState{Status: test.status, Error: "reason"}}
		row, err := a.overview(t.Context(), r, false, true)
		if err != nil || row.Status != test.want || row.Error != "reason" || row.CanStop || r.state.Status != test.status {
			t.Fatalf("%+v: %+v, %v", test, row, err)
		}
	}
}
