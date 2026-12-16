package session

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/pi"
)

func TestOpenCodeACPLifecycle(t *testing.T) {
	a, q, _, _ := chatFixture(t)
	fakeACP := newFakeACPClient(q.Path)
	fakeACP.sessionID = "ses_opencode_1"
	probeCalls := 0
	a.openOpenCode = func(context.Context, ...string) (acp.Client, acp.InitializeResult, error) {
		probeCalls++
		client := fakeACP
		if probeCalls == 1 {
			client = newFakeACPClient(q.Path)
			client.sessionID = "ses_opencode_probe"
		}
		return client, acp.InitializeResult{
			ProtocolVersion: acp.ProtocolVersion,
			AgentInfo:       acp.AgentInfo{Name: "OpenCode", Version: "2.5.1"},
			AgentCapabilities: acp.AgentCapabilities{
				LoadSession:         true,
				SessionCapabilities: acp.SessionCapabilities{Fork: json.RawMessage(`{}`)},
			},
		}, nil
	}

	code, raw := call(t, a, "GET", "/api/agents/chat-options?provider=opencode", nil)
	if code != 200 || !strings.Contains(string(raw), `"provider":"opencode"`) || !strings.Contains(string(raw), `"steer":true`) || !strings.Contains(string(raw), `"fork":true`) {
		t.Fatalf("opencode chat options failed: %d %s", code, raw)
	}

	// Create session with full permission so permission requests auto-approve.
	code, raw = call(t, a, "POST", "/api/sessions/new", map[string]any{
		"provider":   model.ProviderOpenCode,
		"project_id": q.ProjectID,
		"cwd":        q.Path,
		"text":       "Check opencode integration",
		"request_id": "oc-create-1",
		"settings":   map[string]any{"permission": "full"},
	})
	if code != 202 {
		t.Fatalf("create opencode session failed: %d %s", code, raw)
	}
	var created struct {
		Session model.Session `json:"session"`
	}
	if err := json.Unmarshal(raw, &created); err != nil || created.Session.ID != "ses_opencode_1" || created.Session.Provider != model.ProviderOpenCode {
		t.Fatalf("unexpected created opencode session: %s", raw)
	}

	editedFile := previewTestFile(t)
	fakeACP.emitUpdate(acp.SessionUpdate{SessionUpdate: "tool_call", ToolCallID: "file-edit", Kind: "edit", Status: "in_progress", Locations: []acp.ToolCallLocation{{Path: editedFile}}})
	fakeACP.emitUpdate(acp.SessionUpdate{SessionUpdate: "tool_call_update", ToolCallID: "file-edit", Status: "completed"})
	// Emit a permission request; full permission should auto-select allow_once.
	permParams, _ := json.Marshal(acp.PermissionRequest{
		SessionID: "ses_opencode_1",
		Options: []acp.PermissionOption{
			{OptionID: "allow-1", Name: "Allow once", Kind: "allow_once"},
			{OptionID: "deny-1", Name: "Deny", Kind: "reject_once"},
		},
	})
	fakeACP.events <- acp.Message{ID: json.RawMessage(`99`), Method: "session/request_permission", Params: permParams}
	select {
	case <-fakeACP.replySignal:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for opencode auto-permission reply")
	}
	fakeACP.mu.Lock()
	replyCount := len(fakeACP.replies)
	fakeACP.mu.Unlock()
	if replyCount != 1 {
		t.Fatalf("expected 1 permission reply, got %d", replyCount)
	}

	assertRepoPreview(t, a, created.Session.ID, editedFile)
	// Emit assistant text and finish turn.
	updParams, _ := json.Marshal(acp.SessionUpdateEnvelope{
		SessionID: "ses_opencode_1",
		Update: acp.SessionUpdate{
			SessionUpdate: "agent_message_chunk",
			Content:       json.RawMessage(`{"type":"text","text":"OpenCode reply OK"}`),
		},
	})
	fakeACP.events <- acp.Message{Method: "session/update", Params: updParams}
	fakeACP.promptGate <- acp.PromptResult{StopReason: "end_turn"}

	deadline := time.Now().Add(3 * time.Second)
	var st ChatState
	for time.Now().Before(deadline) {
		code, raw = call(t, a, "GET", "/api/sessions/ses_opencode_1/chat", nil)
		if code == 200 && json.Unmarshal(raw, &st) == nil && st.Status == "completed" {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if st.Status != "completed" || !strings.Contains(string(raw), "OpenCode reply OK") {
		t.Fatalf("expected completed assistant reply in chat state, got status=%q raw=%s", st.Status, raw)
	}
}

type fakePiRPCClient struct {
	mu           sync.Mutex
	sessionID    string
	sessionFile  string
	cwd          string
	model        pi.Model
	thinking     string
	calls        []map[string]any
	replies      []map[string]any
	replySignal  chan struct{}
	events       chan pi.Event
	promptGate   chan struct{}
	aborted      bool
	closed       bool
	cloneSession string
}

func newFakePiRPCClient(cwd, sessionDir, sessionID string) *fakePiRPCClient {
	return &fakePiRPCClient{
		sessionID:    sessionID,
		sessionFile:  filepath.Join(sessionDir, "2026-12-15T01-00-00Z_"+sessionID+".jsonl"),
		cwd:          cwd,
		model:        pi.Model{ID: "claude-sonnet-4", Name: "Claude Sonnet 4", Provider: "anthropic", Reasoning: true},
		thinking:     "medium",
		replySignal:  make(chan struct{}, 4),
		events:       make(chan pi.Event, 64),
		promptGate:   make(chan struct{}, 1),
		cloneSession: sessionID + "-fork",
	}
}

func (f *fakePiRPCClient) Call(ctx context.Context, command map[string]any, result any) error {
	f.mu.Lock()
	f.calls = append(f.calls, command)
	typ, _ := command["type"].(string)
	f.mu.Unlock()

	var out any
	switch typ {
	case "get_state":
		f.mu.Lock()
		out = pi.State{
			Model:         &f.model,
			ThinkingLevel: f.thinking,
			SessionID:     f.sessionID,
			SessionFile:   f.sessionFile,
		}
		f.mu.Unlock()
	case "get_available_models":
		out = map[string]any{"models": []pi.Model{
			{ID: "claude-sonnet-4", Name: "Claude Sonnet 4", Provider: "anthropic", Reasoning: true},
		}}
	case "get_available_thinking_levels":
		out = map[string]any{"levels": []string{"off", "low", "medium", "high"}}
	case "get_commands":
		out = map[string]any{"commands": []pi.CommandInfo{{Name: "skill:test", Description: "Run tests"}}}
	case "set_model":
		f.mu.Lock()
		if p, ok := command["provider"].(string); ok {
			f.model.Provider = p
		}
		if m, ok := command["modelId"].(string); ok {
			f.model.ID = m
		}
		out = f.model
		f.mu.Unlock()
	case "set_thinking_level":
		f.mu.Lock()
		if lv, ok := command["level"].(string); ok {
			f.thinking = lv
		}
		f.mu.Unlock()
	case "prompt":
		out = pi.PromptResponse{Disposition: "started"}
	case "steer":
		out = pi.PromptResponse{Disposition: "queued"}
	case "abort":
		f.mu.Lock()
		f.aborted = true
		f.mu.Unlock()
		f.events <- pi.Event{Type: "agent_settled", Raw: json.RawMessage(`{"type":"agent_settled","aborted":true}`)}
	case "clone":
		f.mu.Lock()
		f.sessionID = f.cloneSession
		f.mu.Unlock()
		out = map[string]any{"cancelled": false}
	}
	if result != nil && out != nil {
		raw, _ := json.Marshal(out)
		return json.Unmarshal(raw, result)
	}
	return nil
}

func (f *fakePiRPCClient) Reply(id json.RawMessage, payload any) error {
	f.mu.Lock()
	entry := map[string]any{"id": string(id), "payload": payload}
	f.replies = append(f.replies, entry)
	f.mu.Unlock()
	select {
	case f.replySignal <- struct{}{}:
	default:
	}
	return nil
}
func (f *fakePiRPCClient) Events() <-chan pi.Event { return f.events }
func (f *fakePiRPCClient) Alive() bool             { return !f.closed }
func (f *fakePiRPCClient) Close() {
	f.mu.Lock()
	f.closed = true
	f.mu.Unlock()
}

func TestPiResumedTurnMatchesHistory(t *testing.T) {
	message := func(role, content string) pi.SessionEntry {
		return pi.SessionEntry{Type: "message", Message: &pi.AgentMessage{Role: role, Content: json.RawMessage(content)}}
	}
	parsed := &pi.ParsedSession{Entries: []pi.SessionEntry{
		message("user", `"测试一下"`),
		message("assistant", `[{"type":"thinking","thinking":"checking"},{"type":"toolCall","id":"cmd","name":"bash"}]`),
		message("assistant", `[{"type":"text","text":"tests passed"}]`),
		message("user", `"你好"`),
		message("assistant", `[{"type":"text","text":"你好！"}]`),
	}}
	r := newPiLiveReducer()
	prior := r.loadHistory(parsed)
	r.startTurn("test", nil)
	for _, event := range []string{
		`{"type":"thinking_start","contentIndex":0}`,
		`{"type":"thinking_delta","contentIndex":0,"delta":""}`,
		`{"type":"thinking_end","contentIndex":0,"content":""}`,
		`{"type":"text_start","contentIndex":1}`,
		`{"type":"text_delta","contentIndex":1,"delta":"OK"}`,
	} {
		r.applyLiveEvent(pi.Event{Type: "message_update", Raw: json.RawMessage(`{"assistantMessageEvent":` + event + `}`)})
	}
	live := r.entries()
	if len(live) != 2 || live[0].TurnID != "pi-turn-3" {
		t.Fatalf("unexpected live turn: %+v", live)
	}
	parsed.Entries = append(parsed.Entries, message("user", `"test"`), message("assistant", `[{"type":"thinking","thinking":""},{"type":"text","text":"OK"}]`))
	want := piEntriesFromSession(parsed, false)
	got := append(prior, live...)
	if len(got) != len(want) {
		t.Fatalf("got %d entries, want %d", len(got), len(want))
	}
	for i, e := range got {
		if e.ID != want[i].ID || e.TurnID != want[i].TurnID || e.Text != want[i].Text {
			t.Fatalf("entry %d: got %+v, want %+v", i, e, want[i])
		}
	}
}

func TestPiDirectNativeLifecycle(t *testing.T) {
	a, q, _, _ := chatFixture(t)
	sdir := t.TempDir()
	a.piSessionDir = sdir

	fake := newFakePiRPCClient(q.Path, sdir, "pi-sess-1")
	a.openPi = func(ctx context.Context, cwd string, extraArgs ...string) (pi.RPCClient, error) {
		return fake, nil
	}

	// 1. Options & defaults
	code, raw := call(t, a, "GET", "/api/agents/chat-options?provider=pi", nil)
	if code != 200 || !strings.Contains(string(raw), `"provider":"pi"`) || !strings.Contains(string(raw), `"anthropic/claude-sonnet-4"`) || !strings.Contains(string(raw), `"steer":true`) || !strings.Contains(string(raw), `"fork":true`) {
		t.Fatalf("pi chat options failed: %d %s", code, raw)
	}
	code, raw = call(t, a, "PUT", "/api/settings/conversation-defaults?provider=pi", conversationPreferences{
		Model: "anthropic/claude-sonnet-4", Effort: "high", Permission: "auto",
	})
	if code != 200 {
		t.Fatalf("save pi defaults failed: %d %s", code, raw)
	}

	// 2. Create session & stream assistant + tool + extension confirm approval + steer
	code, raw = call(t, a, "POST", "/api/sessions/new", map[string]any{
		"provider":   model.ProviderPi,
		"project_id": q.ProjectID,
		"cwd":        q.Path,
		"text":       "Check pi native integration",
		"request_id": "pi-create-1",
		"settings":   map[string]any{"model": "anthropic/claude-sonnet-4", "effort": "high", "permission": "auto"},
	})
	if code != 202 {
		t.Fatalf("create pi session failed: %d %s", code, raw)
	}
	var created struct {
		Session model.Session `json:"session"`
	}
	if err := json.Unmarshal(raw, &created); err != nil || created.Session.ID != "pi-sess-1" || created.Session.Provider != model.ProviderPi {
		t.Fatalf("unexpected created pi session: %s", raw)
	}

	// Wait until run reaches running state.
	var turnID string
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		code, raw = call(t, a, "GET", "/api/sessions/pi-sess-1/chat", nil)
		var st ChatState
		if code == 200 && json.Unmarshal(raw, &st) == nil && st.Status == "running" && st.TurnID != "" {
			turnID = st.TurnID
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if turnID == "" {
		t.Fatalf("pi turn did not enter running state: %s", raw)
	}

	// Steer mid-turn
	code, raw = call(t, a, "POST", "/api/sessions/pi-sess-1/chat/steer", map[string]any{
		"text":       "Also check edge cases",
		"request_id": "pi-steer-1",
		"turn_id":    turnID,
	})
	if code != 200 || !strings.Contains(string(raw), `"accepted":"pi-steer-1"`) {
		t.Fatalf("pi steer failed: %d %s", code, raw)
	}

	editedFile := previewTestFile(t)
	fake.events <- pi.Event{Type: "tool_execution_start", Raw: mustJSON(t, map[string]any{"toolCallId": "file-write", "toolName": "write", "args": map[string]string{"path": editedFile}})}
	fake.events <- pi.Event{Type: "tool_execution_end", Raw: json.RawMessage(`{"toolCallId":"file-write","toolName":"write","isError":false}`)}
	// Stream thinking, tool execution, assistant text, and an extension confirm dialog.
	fake.events <- pi.Event{Type: "message_start", Raw: json.RawMessage(`{"type":"message_start","message":{"role":"assistant","content":[]}}`)}
	fake.events <- pi.Event{Type: "message_update", Raw: json.RawMessage(`{"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","contentIndex":0,"delta":"Thinking..."}}`)}
	fake.events <- pi.Event{Type: "tool_execution_start", Raw: json.RawMessage(`{"type":"tool_execution_start","toolCallId":"tc-1","toolName":"bash","args":{"command":"echo hi"}}`)}
	fake.events <- pi.Event{Type: "tool_execution_end", Raw: json.RawMessage(`{"type":"tool_execution_end","toolCallId":"tc-1","toolName":"bash","result":{"content":[{"type":"text","text":"hi"}]},"isError":false}`)}
	fake.events <- pi.Event{Type: "message_update", Raw: json.RawMessage(`{"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":1,"delta":"Pi native reply!"}}`)}
	fake.events <- pi.Event{Type: "extension_ui_request", Raw: json.RawMessage(`{"type":"extension_ui_request","id":"ext-1","method":"confirm","title":"Run deploy?","message":"Proceed?"}`)}

	var approvalID string
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		code, raw = call(t, a, "GET", "/api/sessions/pi-sess-1/chat", nil)
		var st ChatState
		if code == 200 && json.Unmarshal(raw, &st) == nil && len(st.Approvals) == 1 {
			approvalID = st.Approvals[0].ID
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if approvalID == "" {
		t.Fatalf("expected Pi extension confirm approval, got %s", raw)
	}
	assertRepoPreview(t, a, created.Session.ID, editedFile)
	code, raw = call(t, a, "POST", "/api/sessions/pi-sess-1/chat/approval", map[string]any{
		"run_id":      "pi-create-1",
		"approval_id": approvalID,
		"decision":    "confirm",
	})
	if code != 200 {
		t.Fatalf("approve pi extension dialog failed: %d %s", code, raw)
	}
	<-fake.replySignal

	// Settle turn
	fake.events <- pi.Event{Type: "agent_settled", Raw: json.RawMessage(`{"type":"agent_settled","aborted":false}`)}
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		code, raw = call(t, a, "GET", "/api/sessions/pi-sess-1/chat", nil)
		// A completed tool is not a settled turn. Wait for the root state.
		var state ChatState
		if code == 200 && json.Unmarshal(raw, &state) == nil && !state.Busy && state.Status == "completed" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !strings.Contains(string(raw), "Pi native reply!") || !strings.Contains(string(raw), "echo hi") {
		t.Fatalf("expected reply and tool output in completed Pi chat state, got %s", raw)
	}

	// 3. Persist a Pi JSONL session file and verify history reading & fork
	jsonl := strings.Join([]string{
		`{"type":"session","version":3,"id":"pi-sess-1","timestamp":"2026-12-15T01:00:00Z","cwd":"` + q.Path + `"}`,
		`{"type":"message","id":"m1","parentId":null,"timestamp":"2026-12-15T01:00:01Z","message":{"role":"user","content":"Check pi native integration","timestamp":1765760401000}}`,
		`{"type":"message","id":"m2","parentId":"m1","timestamp":"2026-12-15T01:00:02Z","message":{"role":"assistant","content":[{"type":"text","text":"Pi persisted reply"}],"provider":"anthropic","model":"claude-sonnet-4","timestamp":1765760402000}}`,
	}, "\n") + "\n"
	if err := os.WriteFile(fake.sessionFile, []byte(jsonl), 0o600); err != nil {
		t.Fatal(err)
	}

	code, raw = call(t, a, "GET", "/api/sessions/pi-sess-1/history", nil)
	if code != 200 || !strings.Contains(string(raw), "Pi persisted reply") {
		t.Fatalf("read pi history failed: %d %s", code, raw)
	}

	code, raw = call(t, a, "POST", "/api/sessions/pi-sess-1/manage", map[string]any{
		"action":     "fork",
		"request_id": "pi-fork-1",
	})
	if code != 200 || !strings.Contains(string(raw), `"id":"pi-sess-1-fork"`) {
		t.Fatalf("fork pi session failed: %d %s", code, raw)
	}
}

func TestPiRetryOutcome(t *testing.T) {
	for _, tc := range []struct {
		name, retryEnd, status, failure string
		processExit                     bool
	}{
		{"recovered", `{"success":true}`, "completed", "", false},
		{"exhausted", `{"success":false,"finalError":"retry exhausted"}`, "failed", "retry exhausted", false},
		{"no final message", `{"success":false}`, "failed", "temporary failure", false},
		{"process exited after retry", `{"success":true}`, "failed", "Pi 进程意外退出", true},
		{"stopped during retry", `{"success":false}`, "interrupted", "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, q, _, _ := chatFixture(t)
			a.piSessionDir = t.TempDir()
			fake := newFakePiRPCClient(q.Path, a.piSessionDir, "pi-retry")
			fake.events = make(chan pi.Event)
			a.openPi = func(context.Context, string, ...string) (pi.RPCClient, error) { return fake, nil }
			code, raw := call(t, a, "POST", "/api/sessions/new", map[string]any{
				"provider": model.ProviderPi, "project_id": q.ProjectID, "cwd": q.Path,
				"text": "retry test", "request_id": "retry-1",
			})
			if code != 202 {
				t.Fatalf("create: %d %s", code, raw)
			}
			emit := func(kind, data string) {
				select {
				case fake.events <- pi.Event{Type: kind, Raw: json.RawMessage(data)}:
				case <-time.After(3 * time.Second):
					t.Fatalf("turn did not consume %s", kind)
				}
			}
			emit("message_end", `{"message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":"temporary failure"}}`)
			emit("auto_retry_start", `{"attempt":1,"maxAttempts":3}`)
			if tc.status == "completed" {
				emit("message_end", `{"message":{"role":"assistant","content":[{"type":"text","text":"success after retry"}],"stopReason":"stop"}}`)
			}
			emit("auto_retry_end", tc.retryEnd)
			if tc.status == "interrupted" {
				if started, _ := a.ChatFor("pi-retry").beginStop(); !started {
					t.Fatal("stop request rejected")
				}
			}
			if tc.processExit {
				close(fake.events)
			} else {
				emit("agent_settled", `{"aborted":false}`)
			}
			for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
				code, raw = call(t, a, "GET", "/api/sessions/pi-retry/chat", nil)
				var st ChatState
				if code == 200 && json.Unmarshal(raw, &st) == nil && !st.Busy && st.Status != "" {
					if st.Status != tc.status || st.Error != tc.failure || st.Retrying != "" || (tc.status == "completed" && !strings.Contains(string(raw), "success after retry")) {
						t.Fatalf("unexpected outcome: %s", raw)
					}
					return
				}
			}
			t.Fatalf("turn did not settle: %s", raw)
		})
	}
}
