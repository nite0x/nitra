package session

import (
	"context"
	"testing"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/model"
)

func TestBackgroundLaunchPID(t *testing.T) {
	for _, tt := range []struct {
		cmd, out string
		want     int
	}{
		{`nohup ./worker >worker.log 2>&1 & echo "NITRA_BACKGROUND_PID=$!"`, "ok\nNITRA_BACKGROUND_PID=123\r\n", 123},
		{`/bin/sh -c 'python job.py & echo $!'`, "456\n", 456},
		{"sleep 10 && echo $!", "123", 0},
		{"sleep 10 & echo $!", "12\n13", 0},
		{"sleep 10 & echo $!", "-1", 0},
		{"sleep 10 & echo $!", "2147483648", 0},
		{"cat log", "NITRA_BACKGROUND_PID=123", 0},
		{"app & echo NITRA_BACKGROUND_PID=$!", "NITRA_BACKGROUND_PID=1", 0},
		{"app & echo NITRA_BACKGROUND_PID=$!", "NITRA_BACKGROUND_PID=456\nNITRA_BACKGROUND_PID=123", 0},
	} {
		if got := launchPID(tt.cmd, tt.out); got != tt.want {
			t.Errorf("%q %q: got %d", tt.cmd, tt.out, got)
		}
	}
}

func TestBackgroundLiveCodexOnly(t *testing.T) {
	var launches []BackgroundLaunch
	a := &Service{Execution: &execution.Service{}, TrackBackground: func(_ context.Context, l BackgroundLaunch) string { launches = append(launches, l); return "track" }}
	run := &ChatRun{session: "one", state: ChatState{TurnID: "turn"}}
	run.observeBackground = a.backgroundObserver(t.Context(), run, model.LaunchPlan{Cwd: "/workspace"})
	send := func(method, raw string) { run.handle(codex.Event{Method: method, Params: []byte(raw)}) }
	send("item/started", `{"threadId":"one","turnId":"turn","item":{"type":"commandExecution","id":"job","command":"worker & echo $!"}}`)
	send("item/commandExecution/outputDelta", `{"threadId":"one","turnId":"turn","itemId":"job","delta":"123\n"}`)
	for _, item := range []string{
		`{"threadId":"two","turnId":"turn","item":{"type":"commandExecution","id":"j","command":"worker & echo $!","status":"completed","aggregatedOutput":"123"}}`,
		`{"threadId":"one","turnId":"old","item":{"type":"commandExecution","id":"j","command":"worker & echo $!","status":"completed","aggregatedOutput":"123"}}`,
		`{"threadId":"one","turnId":"turn","item":{"type":"commandExecution","id":"failed","command":"worker & echo $!","status":"completed","exitCode":2,"aggregatedOutput":"123"}}`,
	} {
		send("item/completed", item)
	}
	if len(launches) != 0 {
		t.Fatal(launches)
	}
	for range 2 {
		send("item/completed", `{"threadId":"one","turnId":"turn","item":{"type":"commandExecution","id":"job","status":"completed","exitCode":0}}`)
	}
	if len(launches) != 1 || launches[0].PID != 123 || launches[0].Session != "one" || run.snapshot().BackgroundID != "track" {
		t.Fatal(launches)
	}
	row, err := a.overview(t.Context(), run, false, false)
	if err != nil || row.BackgroundID != "track" {
		t.Fatalf("missing verified service in overview: %+v %v", row, err)
	}
}

func TestBackgroundACPPartialCompletion(t *testing.T) {
	reducer := newACPUpdateReducer()
	reducer.live = true
	reducer.startTurn("run", nil, "")
	reducer.apply(acp.SessionUpdate{SessionUpdate: "tool_call", ToolCallID: "launch", Kind: "execute", RawInput: []byte(`{"command":"service & echo $!"}`), Status: "in_progress"})
	reducer.apply(acp.SessionUpdate{SessionUpdate: "tool_call_update", ToolCallID: "launch", RawOutput: []byte(`{"stdout":"789\n"}`), Status: "completed"})
	entry := reducer.list[reducer.byID["tool:launch"]]
	if entry.Kind != "command" || entry.Status != "completed" || entry.Output == nil || launchPID(entry.Command, *entry.Output) != 789 {
		t.Fatalf("incomplete command: %+v", entry)
	}
}
