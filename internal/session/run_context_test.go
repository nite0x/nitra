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

func TestProviderChildEvidenceAndTurnIsolation(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "owner", "current")
	send := func(turn, item string) {
		r.handle(codex.Event{Method: "item/completed", Params: []byte(`{"threadId":"owner","turnId":"turn-` + turn + `","item":` + item + `}`)})
	}
	send("old", `{"type":"collabAgentToolCall","id":"old","tool":"spawnAgent","receiverThreadIds":["late"]}`)
	send("current", `{"type":"mcpToolCall","id":"tool","tool":"spawnAgent","receiverThreadIds":["tool"]}`)
	send("current", `{"type":"collabAgentToolCall","id":"list","tool":"listAgents","agentsStates":{"peer":{"status":"running"}}}`)
	send("current", `{"type":"subAgentActivity","id":"foreign","agentThreadId":"other","parentThreadId":"peer","kind":"started"}`)
	if len(snapshots(t, a, RunQuery{Cards: true}, 1)[0].Children) != 0 {
		t.Fatal("foreign activity or ordinary tools produced children")
	}
	spawn := `{"type":"collabAgentToolCall","id":"spawn","tool":"spawnAgent","receiverThreadIds":["worker","worker","owner"],"agentsStates":{"worker":{"status":"running","message":"private draft"}}}`
	send("current", spawn)
	send("current", spawn)
	send("current", `{"type":"subAgentActivity","id":"start","kind":"started","startedAtMs":1500,"agentThreadId":"worker","agentPath":"/Users/private/review"}`)
	send("current", `{"type":"collabAgentToolCall","id":"wait","tool":"wait","agentsStates":{"worker":{"status":"completed","message":"Checked two files\nPASSWORD=hidden"},"peer":{"status":"completed"}}}`)
	send("current", `{"type":"subAgentActivity","id":"late","kind":"interacted","agentThreadId":"worker"}`)
	send("current", `{"type":"subAgentActivity","id":"duration","kind":"completed","agentThreadId":"worker","durationMs":2345}`)
	check := func(row RunOverview) {
		t.Helper()
		if len(row.Children) != 1 {
			t.Fatalf("unexpected children: %+v", row.Children)
		}
		child := row.Children[0]
		if child.Status != "completed" || child.Summary != "Checked two files" || child.ID != "worker" ||
			child.StartedAtMs != 1500 || child.Duration != 2345 || child.StepID != "turn-current|spawn" ||
			child.LatestStepID != "turn-current|wait" || child.Path == "/Users/private/review" {
			t.Fatalf("wrong public projection: %+v", child)
		}
	}
	check(snapshots(t, a, RunQuery{Cards: true}, 1)[0])
	r.change(func(s *ChatState) { s.Busy, s.Status = false, "completed" })
	a.finishRun(r)
	b := New(a.Execution)
	defer b.Close()
	check(snapshots(t, b, RunQuery{History: true}, 1)[0])
}

func TestProviderChildNativeGoalContinuation(t *testing.T) {
	r := &ChatRun{session: "owner", state: ChatState{ID: "same-run", TurnID: "one", Busy: true, Status: "running"}}
	send := func(turn, item string) {
		r.handle(codex.Event{Method: "item/completed", Params: []byte(`{"threadId":"owner","turnId":"` + turn + `","item":` + item + `}`)})
	}
	spawn := `{"type":"collabAgentToolCall","id":"spawn","tool":"spawnAgent","receiverThreadIds":["child"],"agentsStates":{"child":{"status":"running"},"peer":{"status":"completed"}}}`
	send("one", spawn)
	send("one", `{"type":"subAgentActivity","id":"done","kind":"completed","agentThreadId":"child","agentPath":"old","durationMs":500}`)
	r.advanceGoalTurn("two")
	send("one", `{"type":"collabAgentToolCall","id":"late","tool":"spawnAgent","receiverThreadIds":["late"]}`)
	old := r.snapshot()
	if len(old.turn.Children) != 0 || len(old.Entries) != 1 || len(old.Entries[0].Children) != 1 || old.Entries[0].Children[0].Path != "old" {
		t.Fatalf("goal transition lost history or leaked old children: %+v", old)
	}
	send("two", spawn)
	children := r.snapshot().turn.Children
	if len(children) != 1 || children[0].Status != "running" || children[0].StepID != "two|spawn" || children[0].Path != "" || children[0].Duration != 0 {
		t.Fatalf("child ID not scoped to provider turn: %+v", children)
	}
}
