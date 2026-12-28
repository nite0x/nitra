package session

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/pi"
)

func TestRunProjectionRedactsChatStreamHistoryAndLogs(t *testing.T) {
	a := testApp(t)
	r := monitoredTurn(t, a.Service, "s", "private")
	secret := "Authorization: Bearer DEMO_SECRET\nMY_API_KEY=key-content\nhttps://account:password@invalid.example/\n/Users/test-person/.ssh/id_rsa\n-----BEGIN OPENSSH PRIVATE KEY-----\nkey-body\n-----END OPENSSH PRIVATE KEY-----"
	r.handle(codex.Event{ID: []byte("12"), Method: "item/commandExecution/requestApproval", Params: []byte(`{"threadId":"s","turnId":"turn-private","command":"tool --token DEMO_SECRET","availableDecisions":["accept","decline"]}`)})
	r.change(func(s *ChatState) {
		s.Entries = []HistoryEntry{{Kind: "command", ID: "cmd", TurnID: s.TurnID, Command: "rg DEMO_SECRET", Output: &secret, Status: "completed"}, {Kind: "tool", ID: "tool", TurnID: s.TurnID, Command: "private-input", Tool: "unknown", Status: "completed"}}
		s.Error = secret
	})
	check := func(raw []byte) {
		t.Helper()
		for _, forbidden := range []string{"DEMO_SECRET", "key-content", "account:password", "test-person", "key-body", "private-input"} {
			if strings.Contains(string(raw), forbidden) {
				t.Fatalf("secret material reached the display projection: %s", forbidden)
			}
		}
	}
	code, body := call(t, a, "GET", "/api/sessions/s/chat", nil)
	if code != 200 || !strings.Contains(string(body), `"redacted":true`) || !strings.Contains(string(body), `"can_accept":false`) {
		t.Fatal("missing opaque grant guard", code)
	}
	check(body)
	frame, _, err := a.chatFrame(t.Context(), r)
	if err != nil {
		t.Fatal(err)
	}
	check(frame.data)
	q := RunQuery{Agent: "s", ID: "private"}
	row := snapshots(t, a.Service, q, 1)[0]
	raw, _ := json.Marshal(row)
	check(raw)
	if row.Output == "" || row.Approvals[0].CanAccept || !row.Approvals[0].Redacted {
		t.Fatal("expected a redacted log and a blocked request")
	}
	if !strings.Contains(r.snapshot().Approvals[0].Details, "DEMO_SECRET") || r.snapshot().Entries[1].Command != "private-input" {
		t.Fatal("projection modified the live provider state")
	}
	r.change(func(s *ChatState) { s.Status, s.Busy = "failed", false; s.Approvals = nil })
	a.finishRun(r)
	b := New(a.Execution)
	defer b.Close()
	saved := snapshots(t, b, q, 1)[0]
	raw, _ = json.Marshal(saved)
	check(raw)
}

func TestRunProjectionReplayConcurrentChildrenAndTruncation(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "s", "data")
	defer a.finishRun(r)
	send := func(method, item string, rev int) {
		r.handle(codex.Event{Method: method, Params: []byte(fmt.Sprintf(`{"threadId":"s","turnId":"turn-data","revision":%d,"item":%s}`, rev, item))})
	}
	send("item/started", `{"id":"active","type":"commandExecution","command":"git diff"}`, 1)
	send("item/completed", `{"id":"spawn","type":"collabAgentToolCall","receiverThreadIds":["child-1","child-2","s","child-1"],"tool":"spawnAgent"}`, 1)
	send("item/completed", `{"id":"agent","type":"subAgentActivity","agentThreadId":"child-2","kind":"completed","agentPath":"checker","durationMs":190}`, 1)
	send("item/completed", `{"id":"foreign","type":"subAgentActivity","agentThreadId":"peer","kind":"started"}`, 1)
	for i := range 105 {
		send("item/completed", fmt.Sprintf(`{"id":"%d","type":"commandExecution","command":"git status","status":"completed","exitCode":0}`, i), 2)
	}
	send("item/completed", `{"id":"104","type":"commandExecution","status":"failed","exitCode":9}`, 1)
	send("item/started", `{"id":"104","type":"commandExecution","status":"running"}`, 3)
	row := snapshots(t, a, RunQuery{Cards: true}, 1)[0]
	if row.StepCount != 107 || len(row.Steps) != 100 || row.Commands != 106 || row.Failures != 0 || row.Steps[0].Action != "git-diff" || len(row.Children) != 2 || row.Children[1].Duration != 190 {
		t.Fatal(row.StepCount, row.Commands, row.Failures, row.Children)
	}
	for i := range 3 {
		step := row.Steps[len(row.Steps)-1-i]
		if step.Status != "completed" || step.ID != fmt.Sprintf("turn-data|%d", 104-i) {
			t.Fatal(step)
		}
	}
	raw, _ := json.Marshal(r.snapshot())
	var state ChatState
	if json.Unmarshal(raw, &state) != nil || len(state.Entries) != 107 || len(state.Entries[1].Children) != 2 || state.Entries[1].Step == nil || state.Entries[1].Step.Action != "spawn-agent" || state.Entries[1].TurnStepCount != 107 {
		t.Fatal("conversation lost child identities or total")
	}
}

func TestRunProjectionPreservesTrustedTimeline(t *testing.T) {
	start, end, negative := int64(1500), int64(2300), int64(-1)
	var row RunOverview
	row.collectSteps([]HistoryEntry{
		{Kind: "command", Command: "git status", argv: []string{"git", "fetch", "--all"}, StartedAtMs: &start, CompletedAtMs: &end, DurationMs: &negative},
		{Kind: "command", Command: "git status", Status: "completed"},
		{Kind: "command", Command: "git status", Status: "completed"},
		{Kind: "activity", ActivityType: "heartbeat"},
		{Kind: "activity", ActivityType: "transport"},
		{Kind: "assistant", Text: "ok"},
	}, false, false)
	if row.StepCount != 3 || row.Steps[0].Action != "git-fetch" || row.Steps[0].Duration == nil || *row.Steps[0].Duration != 800 || row.Steps[1].ID == row.Steps[2].ID || row.Steps[2].Duration != nil || row.Steps[2].StartedAtMs != nil {
		t.Fatal(row)
	}
	for _, raw := range []string{`zsh -lc 'git status && echo unknown'`, `powershell -EncodedCommand YQ==`, `sh -c 'git diff | cat'`, "bash -lc 'git status " + strings.Repeat("x", 17<<10) + "'"} {
		if action, _, n := commandAction(raw, nil); action != "command" || n != 0 {
			t.Errorf("unsupported syntax was classified as %s", action)
		}
	}
	if action, _, n := commandAction(`zsh -lc 'rg "a;b" src; git diff'`, nil); action != "search" || n != 2 {
		t.Fatal(action, n)
	}
}

func TestCommandReviewDirtyTextAndBinary(t *testing.T) {
	dir := repo(t, "dirty", "main")
	write := func(name, text string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("staged", "staged draft\n")
	testGit(t, dir, "add", "staged")
	write("staged", "staged draft\nunstaged draft\n")
	write("new file", "untracked draft\n")
	write("binary", "old\x00")
	before := captureTurnBaseline(t.Context(), dir)
	write("staged", "staged draft\nunstaged draft\nadded\n")
	write("new file", "untracked draft\nadded\n")
	write("binary", "new\x00")
	final := map[string]fileSnapshot{dir: collectDirectorySnapshot(t.Context(), dir)}
	freezeTurnDiffs(t.Context(), []runRoot{{directory: dir, before: before}}, final)
	changes := final[dir].changes
	if len(changes) != 2 {
		t.Fatal(changes)
	}
	for _, name := range []string{"staged", "new file"} {
		f := changes[name]
		if f.Additions != 1 || f.Deletions != 0 || !strings.Contains(f.Patch, "+added") || strings.Contains(f.Patch, "draft") {
			t.Fatal(f)
		}
	}
}

func TestTurnPatchCountsWithoutPreview(t *testing.T) {
	change, ok := turnPatch(t.Context(), "unchanged\n--- old\nend", "unchanged\n+++ new\nend\n", 1)
	if !ok || change.Additions != 2 || change.Deletions != 2 || change.Patch != "" {
		t.Fatal(change)
	}
}

func TestCommandReviewUsesTurnBaseline(t *testing.T) {
	a := testApp(t).Service
	dir := repo(t, "commands", "main")
	r := monitoredTurn(t, a, "s", "shell")
	r.cwd = dir
	write := func(name, text string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("deleted", "tracked")
	write("shared", "tracked")
	testGit(t, dir, "add", "deleted", "shared")
	testGit(t, dir, "commit", "-m", "base")
	write("staged", "user")
	testGit(t, dir, "add", "staged")
	large := strings.Repeat("user", 32<<10)
	write("untracked", large)
	write("stage-only", "user")
	write("shared", "user edit\nold\n")
	a.capturePlanDirectories(t.Context(), r, model.LaunchPlan{Cwd: dir, Bindings: []model.SessionProjectBinding{{ID: "main", Directory: dir, Access: model.SessionBindingWrite}}})
	finish := a.directoryFinalizer(r)
	write("shared", "user edit\nnew\nextra\n")
	write("new", "shell")
	write("mixed", "explicit")
	write("untracked", "temporary")
	write("untracked", large)
	testGit(t, dir, "add", "stage-only")
	if err := os.Remove(filepath.Join(dir, "deleted")); err != nil {
		t.Fatal(err)
	}
	r.change(func(s *ChatState) {
		s.Status, s.Busy = "completed", false
		s.Entries = []HistoryEntry{{ID: "shell", Kind: "command", TurnID: s.TurnID, Status: "completed"}}
	})
	finish()
	write("later", "not part of the turn")
	row := snapshots(t, a, RunQuery{}, 1)[0]
	if row.Review != "" || len(row.Files) != 4 {
		t.Fatal(row)
	}
	want := [][2]int{{0, 1}, {1, 0}, {1, 0}, {2, 1}}
	for i, name := range []string{"deleted", "mixed", "new", "shared"} {
		f := row.Files[i]
		if f.Path != name || f.BindingID != "main" || f.CountsUnknown || [2]int{f.Additions, f.Deletions} != want[i] {
			t.Fatal(row.Files)
		}
	}
	checkHistory := func() {
		t.Helper()
		entries := []HistoryEntry{{Kind: "command", TurnID: row.TurnID}, {Kind: "command", TurnID: row.TurnID}}
		if err := a.attachTurnHistory(t.Context(), "s", entries); err != nil || len(entries[0].TurnFiles) != 4 || len(entries[1].TurnFiles) != 0 || entries[0].TurnFiles[3].Patch != "@@ -2 +2,2 @@\n-old\n+new\n+extra\n" {
			t.Fatal(err, entries)
		}
		// A paginated history page may only contain the final reply.
		reply := []HistoryEntry{{Kind: "assistant", TurnID: row.TurnID, Text: "Done"}}
		if err := a.attachTurnHistory(t.Context(), "s", reply); err != nil || len(reply[0].TurnFiles) != 4 {
			t.Fatal(err, reply)
		}
	}
	checkHistory()
	r.change(func(s *ChatState) {
		s.Entries = append(s.Entries, HistoryEntry{ID: "edit", Kind: "change", TurnID: s.TurnID, Status: "completed", FileChanges: []HistoryFileChange{{Path: "mixed", Additions: 7}}})
	})
	a.finishRun(r)
	row = snapshots(t, a, RunQuery{History: true}, 1)[0]
	checkHistory()
	if len(row.Files) != 4 || row.Files[1].Additions != 1 || row.Files[1].CountsUnknown {
		t.Fatal(row.Files)
	}
}

func TestRunProjectionReviewComparesActualWorkingTree(t *testing.T) {
	a := testApp(t).Service
	dir := repo(t, "review", "main")
	r := monitoredTurn(t, a, "s", "file")
	r.cwd = dir
	dirty := filepath.Join(dir, "existing.txt")
	if err := os.WriteFile(dirty, []byte("user edit"), 0600); err != nil {
		t.Fatal(err)
	}
	a.captureRunDirectories(t.Context(), r, []model.SessionProjectBinding{{ID: "main", Directory: dir}})
	r.configured = map[string]configuredDirectory{dir: {id: "main"}}
	delivered := filepath.Join(dir, "created.go")
	if err := os.WriteFile(delivered, []byte("package example"), 0600); err != nil {
		t.Fatal(err)
	}
	r.change(func(s *ChatState) {
		s.Status, s.Busy = "completed", false
		s.Entries = []HistoryEntry{{ID: "patch", Kind: "change", TurnID: s.TurnID, Status: "completed", FileChanges: []HistoryFileChange{{Path: delivered, Additions: 1}, {Path: "./existing.txt", Additions: 1}, {Path: "../unbound", Additions: 1}}}}
	})
	a.freezeRunDirectories(r)
	row := snapshots(t, a, RunQuery{}, 1)[0]
	if len(row.Files) != 1 || row.Files[0].BindingID != "main" || row.Files[0].Path != "created.go" || !row.ChangeScopeUnknown || row.Review != "" {
		t.Fatal(row)
	}
	if err := os.Remove(delivered); err != nil {
		t.Fatal(err)
	}
	a.freezeRunDirectories(r)
	a.finishRun(r)
	if row := snapshots(t, a, RunQuery{}, 1)[0]; len(row.Files) > 0 {
		t.Fatal(row)
	}
	if reviewStatus(a, "file") != 409 {
		t.Fatal("reverted patch remained reviewable")
	}
}

func TestRunProviderClockAndTerminalReplay(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "s", "clock")
	defer a.finishRun(r)
	for idx, frame := range []string{
		`{"threadId":"s","startedAtMs":0,"completedAtMs":-1,"item":{"id":"clock-1","type":"commandExecution","command":"git status","startedAtMs":1000,"completedAtMs":1300}}`,
		`{"threadId":"s","item":{"id":"clock-1","type":"commandExecution","status":"failed","exitCode":1}}`,
		`{"threadId":"s","startedAtMs":2000,"completedAtMs":2400,"item":{"id":"clock-2","type":"commandExecution","command":"git status"}}`,
	} {
		r.handle(codex.Event{Method: "item/completed", Sequence: uint64(idx + 1), Params: []byte(frame)})
	}
	row := snapshots(t, a, RunQuery{Cards: true}, 1)[0]
	if row.Failures != 0 || row.StepCount != 2 {
		t.Fatalf("unexpected replay: %d failures, %d steps", row.Failures, row.StepCount)
	}
	for i, step := range row.Steps {
		if step.StartedAtMs == nil || step.CompletedAtMs == nil || step.Duration == nil || *step.StartedAtMs != int64(i+1)*1000 || *step.Duration != int64(300+i*100) {
			t.Fatalf("lost provider timing at %d", i)
		}
	}
}

func TestRunProjectionObserverAndChatShareEvents(t *testing.T) {
	r := &ChatRun{session: "s", state: ChatState{ID: "run", TurnID: "t", Status: "running", Busy: true}}
	var stream HistoryPush
	frames := []string{
		`{"threadId":"s","turnId":"t","revision":2,"item":{"id":"x","type":"commandExecution","command":"git status","startedAtMs":100,"completedAtMs":190}}`,
		`{"threadId":"s","turnId":"t","revision":1,"item":{"id":"x","type":"commandExecution","command":"git diff","exitCode":9}}`,
		`{"threadId":"s","turnId":"t","item":{"type":"commandExecution","command":"git status","completedAtMs":211}}`,
		`{"threadId":"s","turnId":"t","item":{"type":"commandExecution","command":"git status","completedAtMs":222}}`,
	}
	for i, params := range frames {
		frame := codex.Event{Method: "item/completed", Sequence: uint64(i + 1), Params: []byte(params)}
		r.handle(frame)
		stream.apply("s", frame)
	}
	observer := displayHistoryPush(stream)
	live := displayEntries(r.snapshot().Entries, RunOverview{})
	if len(live) != 3 || len(observer.Entries) != 3 {
		t.Fatalf("expected 3 calls after replay: live=%d observer=%d", len(live), len(observer.Entries))
	}
	for i, entry := range observer.Entries {
		got, _ := json.Marshal(entry.Step)
		want, _ := json.Marshal(live[i].Step)
		if string(got) != string(want) {
			t.Fatalf("different public action at %d: %s, expected %s", i, got, want)
		}
	}
}

func TestRunProjectionCredentialsAndControlCharacters(t *testing.T) {
	for _, sample := range []string{
		"Proxy-Authorization: Basic hiddenvalue",
		"AUTHORIZATION=hiddenvalue",
		"AWS_ACCESS_KEY_ID=hiddenvalue",
		"\x1b[31mAP\x1b[0mI_KEY=hiddenvalue",
		"api_\x00key=hiddenvalue",
		"secret=hiddenvalue",
		"PRIVATE_KEY='hiddenvalue'",
		"bearer hiddenvalue",
		"https://user:hiddenvalue@example.test",
		"-----BEGIN RSA PRIVATE KEY-----\nhiddenvalue\n-----END RSA PRIVATE KEY-----",
		"hiddenvalue\n-----END OPENSSH PRIVATE KEY-----\n",
		"sk-hiddenvalue",
		"ghp_hiddenvalue",
		"gho_hiddenvalue",
		"ghr_hiddenvalue",
		"ghs_hiddenvalue",
		"ghu_hiddenvalue",
		"github_pat_hiddenvalue",
		"AKIAhiddenvalue",
		"ASIAhiddenvalue",
		"xoxb-hiddenvalue",
		"eyJhiddenvalue",
		"/home/hiddenvalue/.ssh/id_rsa",
		"/Users/hiddenvalue/.aws/credentials",
		`C:\Users\hiddenvalue\.kube\config`,
		"/Users/guest/.config/gh/hiddenvalue",
		"/private/var/folders/xx/hiddenvalue/T/project",
	} {
		if strings.Contains(SafeExecutionLog(sample), "hiddenvalue") {
			t.Errorf("raw disclosure for %q", sample)
		}
	}
	approval := publicApproval(ChatApproval{CanAccept: true, Questions: []ChatQuestion{{ID: "1", Header: "credential=hiddenvalue"}}})
	if !approval.Redacted || approval.CanAccept {
		t.Error("approval hid its scope but allowed a grant")
	}
}

func TestRunProjectionProviderReplaysCannotPromoteFailedWrites(t *testing.T) {
	r := newPiLiveReducer()
	r.startTurn("one", nil)
	send := func(kind, body string) { r.applyLiveEvent(pi.Event{Type: kind, Raw: json.RawMessage(body)}) }
	send("tool_execution_start", `{"toolCallId":"reused","toolName":"write","args":{"path":"file.go"}}`)
	send("tool_execution_end", `{"toolCallId":"reused","toolName":"write","isError":true}`)
	send("tool_execution_start", `{"toolCallId":"reused","toolName":"write","args":{"path":"other.go"}}`)
	send("tool_execution_end", `{"toolCallId":"reused","toolName":"write","isError":false}`)
	var live RunOverview
	live.collectSteps(r.entries(), false, false)
	if live.StepCount != 1 || live.Failures != 1 || len(live.Files) > 0 || r.entries()[1].FileChanges[0].Path != "file.go" {
		t.Error("Pi stale success replaced a failure or changed the path")
	}
	r.startTurn("two", nil)
	send("tool_execution_start", `{"toolCallId":"reused","toolName":"write","args":{"path":"other.go"}}`)
	send("tool_execution_end", `{"toolCallId":"reused","toolName":"write","isError":false}`)
	var second RunOverview
	second.collectSteps(r.entries(), false, false)
	if second.StepCount != 2 || second.Failures != 1 || len(second.Files) != 1 || second.Files[0].Path != "other.go" {
		t.Error("Pi reused ID collapsed two different turns")
	}

	h := newPiLiveReducer()
	entries := h.loadHistory(&pi.ParsedSession{Entries: []pi.SessionEntry{{Type: "message", Message: &pi.AgentMessage{Role: "assistant", Content: json.RawMessage(`[{"type":"toolCall","id":"unconfirmed","name":"write","arguments":{"path":"file.go"}}]`)}}}})
	var history RunOverview
	history.collectSteps(entries, false, false)
	if len(history.Files) != 0 {
		t.Error("Pi inferred success without a tool result")
	}

	provider := newACPUpdateReducer()
	provider.apply(acp.SessionUpdate{SessionUpdate: "tool_call", ToolCallID: "write", Kind: "edit", RawInput: json.RawMessage(`{"path":"file.go"}`), Status: "in_progress"})
	provider.apply(acp.SessionUpdate{SessionUpdate: "tool_call_update", ToolCallID: "write", Status: "failed"})
	provider.apply(acp.SessionUpdate{SessionUpdate: "tool_call_update", ToolCallID: "write", Status: "completed"})
	var acpRow RunOverview
	acpRow.collectSteps(provider.entries(), false, false)
	if acpRow.Failures != 1 || len(acpRow.Files) > 0 {
		t.Error("ACP stale completion replaced a failure")
	}
}

func TestRunProjectionProviderDurationWaitAndTokenOwnership(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "s", "wall")
	r.change(func(s *ChatState) {
		s.Approvals = []ChatApproval{{ID: "one"}}
		s.Status = "waiting"
	})
	start := time.Now().Add(-time.Second).UnixMilli()
	r.mu.Lock()
	r.monitor.waitingStartMs = start
	r.mu.Unlock()
	r.change(func(s *ChatState) { s.Approvals = append(s.Approvals, ChatApproval{ID: "two"}) })
	r.change(func(s *ChatState) { s.Approvals = s.Approvals[1:] })
	if r.monitor.waitingStartMs != start || r.monitor.waitingMs != 0 {
		t.Fatal("double-counted overlapping waits")
	}
	r.handle(codex.Event{Method: "turn/completed", Params: []byte(`{"threadId":"s","turn":{"id":"turn-wall","status":"completed","durationMs":2400,"usage":{"totalTokens":812}}}`)})
	waited := r.monitor.waitingMs
	a.finishRun(r)
	b := New(a.Execution)
	defer b.Close()
	for _, service := range []*Service{a, b} {
		row := snapshots(t, service, RunQuery{Agent: "s", ID: "wall", History: true, Summary: true}, 1)[0]
		if row.DurationMs != 2400 || row.Tokens != 812 || row.WaitMs != waited || waited < 1000 || row.Historical {
			t.Fatal("provider usage or wall time did not survive restart")
		}
	}
}

func TestRunProjectionFinalFilesRespectBindings(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "s", "bindings")
	defer a.finishRun(r)
	root := t.TempDir()
	nested := filepath.Join(root, "nested")
	first, second := filepath.Join(root, "app.go"), filepath.Join(nested, "app.go")
	finishing := make(chan struct{})
	r.change(func(s *ChatState) {
		r.cwd = root
		r.monitor.finalizing = finishing
		r.configured = map[string]configuredDirectory{root: {id: "primary"}, nested: {id: "secondary"}}
		s.Status, s.Busy = "completed", false
		s.Entries = []HistoryEntry{{ID: "edit", TurnID: s.TurnID, Status: "completed", Kind: "change", FileChanges: []HistoryFileChange{{Path: first}, {Path: second}}, Text: first + "\n@@\n+keep this line\n" + second + "\n@@\n+keep that line\n"}}
	})
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	_, err := a.overview(ctx, r, false, false)
	close(finishing)
	if err != context.Canceled {
		t.Fatal("offered review while the final directory scan was pending")
	}
	row := snapshots(t, a, RunQuery{Agent: "s", ID: "bindings"}, 1)[0]
	if len(row.Files) != 2 || row.Files[0].BindingID != "primary" || row.Files[1].BindingID != "secondary" || row.Files[0].Path != "app.go" || row.Files[1].Path != "app.go" || !row.Files[1].CountsUnknown {
		t.Fatal("collapsed files belonging to different bindings")
	}
	if len(row.Entries) != 1 || row.Entries[0].Text != "app.go\n@@\n+keep this line\napp.go\n@@\n+keep that line\n" {
		t.Fatal("patch header did not resolve against its binding")
	}
}
