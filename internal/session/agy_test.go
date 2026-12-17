package session

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/agy"
	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/model"
)

type fakeACPClient struct {
	mu            sync.Mutex
	cwd           string
	sessionID     string
	calls         []string
	newParams     map[string]any
	promptParams  map[string]any
	configChanges []map[string]any
	replies       []map[string]any
	notifications []string
	events        chan acp.Message
	promptActive  bool
	steers        []map[string]any
	steerGate     chan struct{}
	promptGate    chan acp.PromptResult
	replySignal   chan struct{}
	listSessions  []acp.SessionSummary
	replayOnLoad  []acp.SessionUpdate
	closeOnce     sync.Once
	ignoreCancel  bool
}

func newFakeACPClient(cwd string) *fakeACPClient {
	return &fakeACPClient{
		cwd:         cwd,
		sessionID:   "agy-session-1",
		events:      make(chan acp.Message, 64),
		promptGate:  make(chan acp.PromptResult, 1),
		replySignal: make(chan struct{}, 4),
	}
}

func (f *fakeACPClient) Call(ctx context.Context, method string, params any, out any) error {
	f.mu.Lock()
	f.calls = append(f.calls, method)
	var m map[string]any
	if params != nil {
		raw, _ := json.Marshal(params)
		_ = json.Unmarshal(raw, &m)
	}
	f.mu.Unlock()

	var result any
	switch method {
	case "session/list":
		f.mu.Lock()
		items := append([]acp.SessionSummary(nil), f.listSessions...)
		f.mu.Unlock()
		result = acp.SessionListResult{Sessions: items}
	case "session/new":
		f.mu.Lock()
		f.newParams = m
		sid := f.sessionID
		f.mu.Unlock()
		result = acp.SessionSetupResult{
			SessionID: sid,
			ConfigOptions: []acp.ConfigOption{
				{
					ID:           "model",
					Category:     "model",
					CurrentValue: "gemini-3-pro",
					Options:      json.RawMessage(`[{"value":"gemini-3-pro","name":"Gemini 3 Pro"},{"value":"gemini-flash","name":"Gemini Flash"}]`),
				},
				{
					ID:           "thought_level",
					Category:     "thought_level",
					CurrentValue: "low",
					Options:      json.RawMessage(`[{"value":"low","name":"Low"},{"value":"xhigh","name":"Extra high"}]`),
				},
				{
					ID:           "mode",
					Category:     "mode",
					CurrentValue: "default",
					Options:      json.RawMessage(`[{"value":"default","name":"Default"},{"value":"plan","name":"Plan"}]`),
				},
			},
		}
	case "session/load":
		f.mu.Lock()
		sid := f.sessionID
		replay := append([]acp.SessionUpdate(nil), f.replayOnLoad...)
		f.mu.Unlock()
		for _, upd := range replay {
			raw, _ := json.Marshal(acp.SessionUpdateEnvelope{SessionID: sid, Update: upd})
			f.events <- acp.Message{Method: "session/update", Params: raw}
		}
		result = acp.SessionSetupResult{SessionID: sid}
	case "session/resume":
		f.mu.Lock()
		sid := f.sessionID
		f.mu.Unlock()
		result = acp.SessionSetupResult{SessionID: sid}
	case "session/prompt":
		f.mu.Lock()
		if f.promptActive {
			f.steers = append(f.steers, m)
			gate := f.steerGate
			f.mu.Unlock()
			if gate != nil {
				f.emitUpdate(acp.SessionUpdate{SessionUpdate: "user_message_chunk", Content: json.RawMessage(`{"type":"text","text":"extra"}`)})
				select {
				case <-gate:
				case <-ctx.Done():
					return ctx.Err()
				}
			}
			result = acp.PromptResult{StopReason: "end_turn"}
			break
		}
		f.promptActive = true
		f.promptParams = m
		f.mu.Unlock()
		acp.RequestWritten(ctx)
		defer func() { f.mu.Lock(); f.promptActive = false; f.mu.Unlock() }()
		select {
		case res := <-f.promptGate:
			result = res
		case <-ctx.Done():
			return ctx.Err()
		}
	case "session/set_config_option":
		f.mu.Lock()
		f.configChanges = append(f.configChanges, m)
		f.mu.Unlock()
		result = map[string]any{}
		if m["configId"] == "model" && m["value"] == "gemini-flash" {
			result = acp.SessionSetupResult{ConfigOptions: []acp.ConfigOption{
				{ID: "model", Category: "model", CurrentValue: "gemini-flash", Options: json.RawMessage(`[{"value":"gemini-flash"}]`)},
				{ID: "thought_level", Category: "thought_level", CurrentValue: "medium", Options: json.RawMessage(`[{"value":"low"},{"value":"medium"}]`)},
			}}
		}
	case "session/set_model", "session/set_mode", "session/close":
		result = map[string]any{}
	default:
		return fmt.Errorf("unexpected method %s", method)
	}
	if out != nil && result != nil {
		raw, _ := json.Marshal(result)
		return json.Unmarshal(raw, out)
	}
	return nil
}

func (f *fakeACPClient) Notify(method string, params any) error {
	f.mu.Lock()
	f.notifications = append(f.notifications, method)
	f.mu.Unlock()
	if method == "session/cancel" && !f.ignoreCancel {
		select {
		case f.promptGate <- acp.PromptResult{StopReason: "cancelled"}:
		default:
		}
	}
	return nil
}

func (f *fakeACPClient) Reply(id json.RawMessage, result any) error {
	raw, _ := json.Marshal(result)
	var m map[string]any
	_ = json.Unmarshal(raw, &m)
	f.mu.Lock()
	f.replies = append(f.replies, m)
	f.mu.Unlock()
	select {
	case f.replySignal <- struct{}{}:
	default:
	}
	return nil
}

func (f *fakeACPClient) ReplyError(json.RawMessage, int, string) error { return nil }
func (f *fakeACPClient) Events() <-chan acp.Message                    { return f.events }
func (f *fakeACPClient) Close()                                        {}

func (f *fakeACPClient) emitUpdate(upd acp.SessionUpdate) {
	raw, _ := json.Marshal(acp.SessionUpdateEnvelope{SessionID: f.sessionID, Update: upd})
	f.events <- acp.Message{Method: "session/update", Params: raw}
}

func TestACPProviderLifecycleParity(t *testing.T) {
	for _, provider := range []string{model.ProviderAgy, model.ProviderCursor} {
		t.Run(provider, func(t *testing.T) { testACPProviderLifecycle(t, provider) })
	}
}
func testACPProviderLifecycle(t *testing.T, provider string) {
	a, q, _, _ := chatFixture(t)
	const prompt = "帮我检查测试并修复问题"
	fakeACP := newFakeACPClient(q.Path)
	var openFlags []string
	open := func(_ context.Context, flags ...string) (acp.Client, acp.InitializeResult, error) {
		openFlags = flags
		return fakeACP, acp.InitializeResult{AgentInfo: acp.AgentInfo{Name: "Antigravity ACP Server", Version: "1.5.12"}}, nil
	}
	if provider == model.ProviderAgy {
		a.openAgy = open
	}
	if provider == model.ProviderCursor {
		a.openCursor = open
		a.cursorCatalog = &acp.OptionCatalog{Models: []model.ChatModel{
			{Model: "gemini-3-pro", Default: true}, {Model: "gemini-flash", Efforts: []struct {
				Effort string `json:"reasoningEffort"`
			}{{Effort: "low"}, {Effort: "medium"}}},
		}, Modes: []string{"agent", "plan", "ask"}}
	}
	a.diagnoseAgy = func(context.Context) agy.Diagnostics {
		return agy.Diagnostics{Status: "ok", Version: "1.5.12", CLIPath: "/usr/local/bin/agy", Checks: []agy.DiagnosticCheck{{ID: "cli", Name: "CLI", Status: "ok", Message: "/usr/local/bin/agy"}}}
	}

	// 1. Diagnostics & Options
	if provider == model.ProviderAgy {
		if code, raw := call(t, a, "GET", "/api/settings/agy", nil); code != 200 || !strings.Contains(string(raw), `"version":"1.5.12"`) {
			t.Fatalf("Antigravity diagnostics: %d %s", code, raw)
		}
	}
	code, raw := call(t, a, "GET", "/api/agents/chat-options?provider="+provider, nil)
	if code != 200 || !strings.Contains(string(raw), `"provider":"`+provider+`"`) || !strings.Contains(string(raw), fmt.Sprintf(`"steer":%t`, provider == model.ProviderAgy)) {
		t.Fatalf("agy chat options failed: %d %s", code, raw)
	}
	endpoint := "/api/settings/conversation-defaults?provider=" + provider
	desired := conversationPreferences{Model: "gemini-flash", Effort: "low", Permission: "ask"}
	for _, invalid := range []conversationPreferences{
		{Model: desired.Model, Effort: "xhigh"},
		{Model: desired.Model, ServiceTier: "fast"},
	} {
		if code, raw := call(t, a, "PUT", endpoint, invalid); code != 400 {
			t.Fatalf("unsupported Antigravity defaults accepted: %d %s", code, raw)
		}
	}
	if code, raw := call(t, a, "PUT", endpoint, desired); code != 200 {
		t.Fatalf("could not save Antigravity settings: %d %s", code, raw)
	}
	if got, err := a.conversationPreferences(context.Background()); err != nil || got != (conversationPreferences{}) {
		t.Fatal("Antigravity preferences changed Codex defaults", got, err)
	}
	if code, raw := call(t, a, "GET", endpoint, nil); code != 200 || !strings.Contains(string(raw), `"settings":{"model":"gemini-flash","effort":"low","permission":"ask"}`) {
		t.Fatalf("could not reload Antigravity defaults: %d %s", code, raw)
	}

	// 2. Create AGY session
	createInput := map[string]any{
		"provider":   provider,
		"project_id": q.ProjectID,
		"cwd":        q.Path,
		"text":       prompt,
		"request_id": "agy-create-1",
	}
	code, raw = call(t, a, "POST", "/api/sessions/new", createInput)
	if code != 202 {
		t.Fatalf("create agy session failed: %d %s", code, raw)
	}
	var created struct {
		Session model.Session `json:"session"`
		Chat    ChatState     `json:"chat"`
	}
	_ = json.Unmarshal(raw, &created)
	if created.Session.ID != "agy-session-1" || created.Session.Provider != provider {
		t.Fatalf("unexpected created session: %+v", created.Session)
	}

	// Wait until running
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if run := a.ChatFor("agy-session-1"); run != nil && run.snapshot().Status == "running" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	run := a.ChatFor("agy-session-1")
	if run == nil || run.snapshot().Status != "running" {
		t.Fatalf("agy chat did not enter running state: %+v", run)
	}
	if context := run.snapshot().Context; context == nil || context.Model != desired.Model || context.Effort != desired.Effort || (provider == model.ProviderAgy && (context.ApprovalPolicy != "on-request" || len(openFlags) != 1 || openFlags[0] != "--sandbox")) || (provider == model.ProviderCursor && (context.ApprovalPolicy != nil || len(openFlags) != 2 || openFlags[0] != "--sandbox" || openFlags[1] != "enabled")) {
		t.Fatalf("defaults did not reach AGY: context=%+v flags=%v", context, openFlags)
	}

	// No default working habits are appended to ACP sessions.
	fakeACP.mu.Lock()
	meta, _ := fakeACP.newParams["_meta"].(map[string]any)
	lastConfigChange := fakeACP.configChanges[len(fakeACP.configChanges)-1]
	fakeACP.mu.Unlock()
	if lastConfigChange["configId"] != "thought_level" || lastConfigChange["value"] != desired.Effort {
		t.Fatalf("effort was not applied after switching models: %v", lastConfigChange)
	}
	if meta != nil {
		t.Fatalf("unexpected default systemPrompt metadata in session/new: %+v", fakeACP.newParams)
	}

	// 3. Stream the prompt echo, private thought, assistant text and diff.
	userUpdate := acp.SessionUpdate{
		SessionUpdate: "user_message_chunk",
		MessageID:     "live-user",
		Content:       mustJSON(t, map[string]string{"type": "text", "text": prompt}),
	}
	fakeACP.emitUpdate(userUpdate)
	fakeACP.emitUpdate(acp.SessionUpdate{
		SessionUpdate: "agent_thought_chunk",
		Content:       json.RawMessage(`{"type":"text","text":"SECRET_INTERNAL_THOUGHT"}`),
	})
	assistantUpdate := acp.SessionUpdate{
		SessionUpdate: "agent_message_chunk",
		MessageID:     "live-assistant",
		Content:       json.RawMessage(`{"type":"text","text":"正在检查代码"}`),
	}
	fakeACP.emitUpdate(assistantUpdate)
	editedFile := previewTestFile(t)
	oldText := "old line"
	toolUpdate := acp.SessionUpdate{
		SessionUpdate: "tool_call",
		ToolCallID:    "edit-1",
		Title:         "Edit main.go",
		Kind:          "edit",
		Status:        "completed",
		Content:       mustJSON(t, []acp.ToolCallContent{{Type: "diff", Path: editedFile, OldText: &oldText, NewText: "new line"}}),
	}
	fakeACP.emitUpdate(toolUpdate)

	// 4. Permission approval round-trip
	permRaw, _ := json.Marshal(acp.PermissionRequest{
		SessionID: "agy-session-1",
		ToolCall:  &acp.PermissionToolCall{ToolCallID: "cmd-1", Title: "Run go test", Kind: "execute", RawInput: json.RawMessage(`{"command":"go test ./..."}`)},
		Options:   []acp.PermissionOption{{OptionID: "allow_once", Name: "Allow once", Kind: "allow_once"}, {OptionID: "reject_once", Name: "Reject", Kind: "reject_once"}},
	})
	fakeACP.events <- acp.Message{ID: json.RawMessage(`42`), Method: "session/request_permission", Params: permRaw}

	var waitingState ChatState
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		waitingState = run.snapshot()
		if waitingState.Status == "waiting" && len(waitingState.Approvals) == 1 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if waitingState.Status != "waiting" || len(waitingState.Approvals) != 1 || waitingState.Approvals[0].Kind != "acp_permission" {
		t.Fatalf("expected waiting approval, got %+v", waitingState)
	}

	assertRepoPreview(t, a, created.Session.ID, editedFile)
	// Pending permissions must remain intact when a supplement is attempted.
	code, _ = call(t, a, "POST", "/api/sessions/agy-session-1/chat/steer", map[string]any{"text": "extra", "request_id": "s1", "turn_id": waitingState.TurnID, "run_id": waitingState.ID})
	if (provider == model.ProviderAgy && code != 409) || (provider == model.ProviderCursor && code != 400) {
		t.Fatalf("expected steer to be rejected for agy, got %d", code)
	}

	// Approve permission
	code, raw = call(t, a, "POST", "/api/sessions/agy-session-1/chat/approval", map[string]any{
		"run_id":      waitingState.ID,
		"approval_id": waitingState.Approvals[0].ID,
		"decision":    "allow_once",
	})
	if code != 200 {
		t.Fatalf("approval failed: %d %s", code, raw)
	}
	select {
	case <-fakeACP.replySignal:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for ACP permission reply")
	}
	fakeACP.mu.Lock()
	reply := fakeACP.replies[0]
	fakeACP.mu.Unlock()
	outcome, _ := reply["outcome"].(map[string]any)
	if outcome["outcome"] != "selected" || outcome["optionId"] != "allow_once" {
		t.Fatalf("unexpected ACP approval reply: %+v", reply)
	}

	if provider == model.ProviderAgy {
		gate := make(chan struct{})
		fakeACP.mu.Lock()
		fakeACP.steerGate = gate
		fakeACP.mu.Unlock()
		defer func() {
			select {
			case <-gate:
			default:
				close(gate)
			}
		}()
		path := "/api/sessions/agy-session-1/chat/steer"
		extra := map[string]any{"text": "extra", "request_id": "s1", "run_id": "stale", "turn_id": waitingState.TurnID}
		if code, _ := call(t, a, "POST", path, extra); code != 409 {
			t.Fatalf("accepted stale run: %d", code)
		}
		extra["run_id"] = waitingState.ID
		for i := 0; i < 2; i++ {
			if code, raw := call(t, a, "POST", path, extra); code != 200 {
				t.Fatalf("steer failed: %d %s", code, raw)
			}
		}
		fakeACP.mu.Lock()
		if len(fakeACP.steers) != 1 || fakeACP.steers[0]["sessionId"] != "agy-session-1" {
			t.Fatalf("wrong steering delivery: %v", fakeACP.steers)
		}
		fakeACP.mu.Unlock()
		after := run.snapshot()
		if !after.Busy || after.ID != waitingState.ID || len(after.AcceptedInputs) != 1 || after.Entries[len(after.Entries)-1].Text != "extra" {
			t.Fatalf("wrong state after steering: %+v", after)
		}
		close(gate)
	}
	// Complete prompt
	fakeACP.promptGate <- acp.PromptResult{StopReason: "end_turn"}
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if !run.snapshot().Busy {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	doneState := run.snapshot()
	if doneState.Status != "completed" {
		t.Fatalf("expected completed, got %+v", doneState)
	}
	for _, entry := range doneState.Entries {
		if strings.Contains(entry.Text, "SECRET_INTERNAL_THOUGHT") {
			t.Fatal("private thought leaked into visible entries")
		}
	}

	// 5. History replay via session/load
	userUpdate.MessageID = ""
	assistantUpdate.MessageID = ""
	fakeACP.replayOnLoad = []acp.SessionUpdate{userUpdate, assistantUpdate, toolUpdate}
	if provider == model.ProviderAgy {
		fakeACP.replayOnLoad = append(fakeACP.replayOnLoad, acp.SessionUpdate{SessionUpdate: "user_message_chunk", MessageID: "supplement", Content: json.RawMessage(`{"type":"text","text":"extra"}`)})
	}
	code, raw = call(t, a, "GET", "/api/sessions/agy-session-1/history", nil)
	var history SessionHistory
	if code != 200 || json.Unmarshal(raw, &history) != nil || len(history.Entries) != len(fakeACP.replayOnLoad) || len(doneState.Entries) != len(history.Entries) || history.Session.Provider != provider {
		t.Fatalf("agy history failed: %d %s", code, raw)
	}
	// Both public paths must expose the same safe projection. The
	// in-memory provider state intentionally retains the original paths.
	code, raw = call(t, a, "GET", "/api/sessions/agy-session-1/chat", nil)
	var liveState ChatState
	if code != 200 || json.Unmarshal(raw, &liveState) != nil || len(liveState.Entries) != len(doneState.Entries) {
		t.Fatalf("failed to read completed chat: %d", code)
	}
	for i, saved := range history.Entries {
		live := liveState.Entries[i]
		if saved.ID != live.ID || saved.TurnID != live.TurnID || saved.Text != live.Text || saved.Status != "completed" {
			t.Fatalf("replayed entry differs from the completed live entry: %+v versus %+v", saved, live)
		}
	}
	if history.Entries[0].Text != prompt {
		t.Fatalf("expected one copy of the user prompt, got %+v", history.Entries[0])
	}

	// 6. Sessions listing works even when Codex is offline
	a.openSessions = func(context.Context) (codex.SessionClient, error) {
		return nil, fmt.Errorf("codex offline")
	}
	fakeACP.listSessions = []acp.SessionSummary{{SessionID: "agy-session-1", Cwd: q.Path, Title: "AGY 对话", UpdatedAt: json.RawMessage(`1700000000`)}}
	code, raw = call(t, a, "GET", "/api/sessions", nil)
	if code != 200 || !strings.Contains(string(raw), `"provider":"`+provider+`"`) {
		t.Fatalf("sessions list failed when codex offline: %d %s", code, raw)
	}

	// 7. Manage: rename & archive locally; fork rejected
	code, raw = call(t, a, "POST", "/api/sessions/agy-session-1/manage", map[string]any{"action": "rename", "name": "AGY 重命名"})
	if code != 200 || !strings.Contains(string(raw), "AGY 重命名") {
		t.Fatalf("agy rename failed: %d %s", code, raw)
	}
	code, _ = call(t, a, "POST", "/api/sessions/agy-session-1/manage", map[string]any{"action": "fork", "request_id": "f1"})
	if code != 400 {
		t.Fatalf("expected fork rejected for agy, got %d", code)
	}
	code, _ = call(t, a, "POST", "/api/sessions/agy-session-1/manage", map[string]any{"action": "archive"})
	if code != 200 {
		t.Fatalf("agy archive failed: %d", code)
	}
	code, _ = call(t, a, "POST", "/api/sessions/agy-session-1/manage", map[string]any{"action": "restore"})
	if code != 200 {
		t.Fatalf("agy restore failed: %d", code)
	}

	// 8. Resume in terminal launches agy --conversation
	var launched model.LaunchPlan
	a.Execution.Launch = func(p model.LaunchPlan, _ func()) error {
		launched = p
		return nil
	}
	code, raw = call(t, a, "POST", "/api/sessions/agy-session-1/resume", map[string]bool{"native_permissions": true})
	if code != 200 || launched.Tool != map[string]string{"agy": "agy", "cursor": "cursor-agent"}[provider] || !strings.Contains(launched.Command, map[string]string{"agy": "--conversation", "cursor": "--resume"}[provider]) {
		t.Fatalf("agy resume failed: %d %s launched=%+v", code, raw, launched)
	}

	// 9. Continue existing AGY session and stop via session/cancel
	code, raw = call(t, a, "POST", "/api/sessions/agy-session-1/chat", map[string]any{
		"text":       prompt,
		"request_id": "agy-turn-2",
	})
	if code != 202 {
		t.Fatalf("continue agy chat failed: %d %s", code, raw)
	}
	deadline = time.Now().Add(3 * time.Second)
	var secondRun *ChatRun
	for time.Now().Before(deadline) {
		if r := a.ChatFor("agy-session-1"); r != nil && r.snapshot().ID == "agy-turn-2" && r.snapshot().Status == "running" {
			secondRun = r
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if secondRun == nil {
		t.Fatal("second AGY turn did not reach running state")
	}
	secondState := secondRun.snapshot()
	if len(secondState.Entries) != 1 || secondState.Entries[0].Text != prompt || secondState.TurnID == doneState.TurnID {
		t.Fatalf("expected the repeated prompt to start a distinct turn: %+v", secondState)
	}
	code, raw = call(t, a, "POST", "/api/sessions/agy-session-1/chat/stop", map[string]any{"run_id": "agy-turn-2"})
	if code != 200 {
		t.Fatalf("stop agy chat failed: %d %s", code, raw)
	}
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if !secondRun.snapshot().Busy {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if secondRun.snapshot().Status != "interrupted" {
		t.Fatalf("expected interrupted after stop, got %+v", secondRun.snapshot())
	}
	userUpdate.MessageID = "next-prompt"
	fakeACP.replayOnLoad = append(fakeACP.replayOnLoad, userUpdate)
	code, raw = call(t, a, "GET", "/api/sessions/agy-session-1/history", nil)
	if code != 200 || json.Unmarshal(raw, &history) != nil || len(history.Entries) != len(fakeACP.replayOnLoad) {
		t.Fatalf("expected two distinct turns in AGY history: %d %s", code, raw)
	}
	if saved := history.Entries[len(history.Entries)-1]; saved.ID != secondState.Entries[0].ID || saved.TurnID != secondState.TurnID || saved.Text != prompt {
		t.Fatalf("replayed repeated prompt differs from its live entry: %+v", saved)
	}
}

func mustJSON(t *testing.T, v any) json.RawMessage {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
