package session

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/codex"
)

func TestRunActivityDisplay(t *testing.T) {
	for _, tc := range []struct{ command, action, label string }{
		{`/bin/zsh -lc 'git diff --stat'`, "git-stat", ""},
		{`bash -c "git status --short"`, "git-status", ""},
		{`sh -c 'cat src/App.tsx'`, "read", "App.tsx"},
		{`PowerShell.exe -NoProfile -Command 'rg "animationType" src'`, "search", "animationType"},
		{`"C:\Windows\System32\cmd.exe" /d /s /c "pnpm test sidebar"`, "test", "sidebar"},
		{`pwsh -c Get-Content C:\src\main.go`, "read", "main.go"},
		{"go test ./...", "go-test", ""},
		{"pnpm build", "build", ""},
		{"apply_patch", "edit", ""},
		{"rg --token secret", "search", ""},
		{"rg sk-12345678", "search", ""},
		{"rg github_pat_12345678", "search", ""},
		{"rg '$TOKEN'", "command", ""},
		{"cat .env", "read", ""},
		{"cat secrets.json", "read", ""},
		{"API_KEY=private git status", "command", ""},
		{"curl -H 'Authorization: Bearer abc'", "command", ""},
		{"zsh -lc 'cat unsafe && echo more'", "command", ""},
		{"bash -c 'broken", "command", ""},
		{"zsh", "command", ""},
	} {
		t.Run(tc.command, func(t *testing.T) {
			got, label, _ := executionAction(HistoryEntry{Kind: "command", Command: tc.command})
			if got != tc.action || label != tc.label {
				t.Fatalf("%q %q", got, label)
			}
		})
	}
}

func TestRunActivityLiveEvents(t *testing.T) {
	r := &ChatRun{session: "s", state: ChatState{TurnID: "one", Busy: true, Status: "running"}}
	a := &Service{}
	a.chats = map[string]*ChatRun{"s": r}
	send := func(method, body string) {
		r.handle(codex.Event{Method: method, Params: []byte(`{"threadId":"s","turnId":"one",` + body + `}`)})
	}
	before := time.Now().UnixMilli()
	send("item/started", `"item":{"type":"commandExecution","id":"cmd","command":"zsh -lc 'echo PRIVATE'","commandActions":[{"type":"read","path":"src/A.go"}]}`)
	send("item/commandExecution/outputDelta", `"itemId":"cmd","delta":"PRIVATE"`)
	live := a.RunOverviews(t.Context(), "")[0]
	if len(live.Steps) != 1 || live.Steps[0].Status != "inProgress" || live.Steps[0].CompletedAtMs != nil {
		t.Fatal(live)
	}
	send("item/completed", `"item":{"type":"commandExecution","id":"cmd","exitCode":0}`)
	row := a.RunOverviews(t.Context(), "")[0]
	raw, _ := json.Marshal(row)
	if strings.Contains(string(raw), "PRIVATE") || len(row.Steps) != 1 {
		t.Fatal(string(raw))
	}
	step := row.Steps[0]
	if step.Action != "read" || step.Label != "A.go" || step.Status != "completed" || step.StartedAtMs == nil || step.CompletedAtMs == nil || *step.StartedAtMs < before || *step.CompletedAtMs < *step.StartedAtMs || *step.CompletedAtMs > time.Now().UnixMilli() {
		t.Fatal(string(raw))
	}
}

func TestRunActivityReceipt(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "s", "one")
	when := time.Now().UnixMilli()
	r.change(func(s *ChatState) {
		s.Busy, s.Status = false, "completed"
		s.Entries = []HistoryEntry{{ID: "search", Kind: "command", Status: "completed", Command: "rg animationType src", CompletedAtMs: &when}}
	})
	a.finishRun(r)
	b := New(a.Execution)
	defer b.Close()
	row := snapshots(t, b, RunQuery{History: true}, 1)[0]
	if len(row.Steps) != 1 || row.Steps[0].Action != "search" || row.Steps[0].Label != "" || row.Steps[0].CompletedAtMs == nil || *row.Steps[0].CompletedAtMs != when {
		t.Fatal(row)
	}
}

func TestRunRecordRedactsCommandArguments(t *testing.T) {
	for raw, want := range map[string]string{
		`/bin/zsh -lc 'git diff --stat'`:                                         "git diff --stat",
		`bash -c 'curl -H "Authorization: Bearer PRIVATE" https://example.test'`: "curl …",
		`pnpm test sidebar --token PRIVATE`:                                      "pnpm test sidebar …",
		`TOKEN=PRIVATE npm run test`:                                             "",
		`cat "$PRIVATE"`:                                                         "",
	} {
		part := runEntries([]HistoryEntry{{Kind: "command", Command: raw}}, RunOverview{})[0]
		if part.Command != want {
			t.Errorf("%q: got %q, want %q", raw, part.Command, want)
		}
	}
}

func TestRunActivityACP(t *testing.T) {
	for _, live := range []bool{true, false} {
		reducer := newACPUpdateReducer()
		reducer.live = live
		reducer.apply(acp.SessionUpdate{SessionUpdate: "tool_call", ToolCallID: "read", Kind: "read", Title: "PRIVATE", RawInput: []byte(`{"path":"src/Result.go"}`), Status: "in_progress"})
		reducer.apply(acp.SessionUpdate{SessionUpdate: "tool_call_update", ToolCallID: "read", Status: "completed"})
		var row RunOverview
		row.collectSteps(reducer.entries(), false, false)
		if len(row.Steps) != 1 {
			t.Fatal(row)
		}
		step := row.Steps[0]
		if step.Action != "read" || step.Label != "Result.go" || (step.StartedAtMs != nil) != live || (step.CompletedAtMs != nil) != live {
			t.Fatal(step)
		}
	}
}

func TestCardCommandDetails(t *testing.T) {
	code := 22
	for raw, want := range map[string]string{
		"zsh -lc 'curl https://example.com'":     "curl",
		"curl -H 'Authorization: Bearer secret'": "",
		"/usr/bin/python3 script.py":             "python3",
		"private-tool secret":                    "",
		"git status && echo secret":              "",
		"echo $TOKEN":                            "",
	} {
		step := executionStep(HistoryEntry{Kind: "command", Command: raw, ExitCode: &code})
		data, err := json.Marshal(step)
		if err != nil || step.Program != want || step.Status != "failed" || step.ExitCode == nil || *step.ExitCode != code || strings.Contains(string(data), "secret") || strings.Contains(string(data), "private") {
			t.Fatalf("%s: %s", raw, data)
		}
	}
}

func TestCommandStepHints(t *testing.T) {
	for raw, want := range map[string]string{
		"/bin/zsh -lc 'npm run desktop:prepare > build.log 2>&1'": "desktop-prepare",
		"cd repo && pnpm run web:build":                           "web-build",
		"npm ci":                                                  "install",
		"npm run chat:check":                                      "check",
		"cargo build --release":                                   "build",
		"git log --oneline | head":                                "git-log",
		"go test ./... | tail":                                    "test-command",
		"npm run desktop:package --token PRIVATE":                 "desktop-package",
		"unknown-tool PRIVATE | head":                             "command",
		"echo PRIVATE || npm run build":                           "command",
	} {
		entry := safeExecutionEntry(HistoryEntry{Kind: "command", Command: raw})
		if entry.Step.Action != want || entry.Step.Label != "" || entry.Command != "" {
			t.Errorf("%q: step %+v, disclosure %q", raw, entry.Step, entry.Command)
		}
	}
	step := executionStep(HistoryEntry{Kind: "command", argv: []string{"/bin/bash", "-lc", "npm run chat:build | tail"}})
	if step.Action != "chat-build" {
		t.Fatal(step)
	}
}
