package assistant

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/store"
)

type fakeCodexClient struct {
	mu          sync.Mutex
	calls       []string
	startParams map[string]any
	events      chan codex.Event
	onTurnStart func(c *fakeCodexClient, threadID, turnID string)
}

func (f *fakeCodexClient) Call(_ context.Context, method string, params any, out any) error {
	f.mu.Lock()
	f.calls = append(f.calls, method)
	if method == "thread/start" {
		if m, ok := params.(map[string]any); ok {
			f.startParams = m
		}
	}
	f.mu.Unlock()
	switch method {
	case "config/read":
		return json.Unmarshal([]byte(`{"config":{}}`), out)
	case "thread/start":
		return json.Unmarshal([]byte(`{"thread":{"id":"codex-thread-1"}}`), out)
	case "thread/resume":
		return json.Unmarshal([]byte(`{"thread":{"id":"codex-thread-1"}}`), out)
	case "turn/start":
		if out != nil {
			_ = json.Unmarshal([]byte(`{"turn":{"id":"turn-1"}}`), out)
		}
		if f.onTurnStart != nil {
			go f.onTurnStart(f, "codex-thread-1", "turn-1")
		}
		return nil
	case "turn/interrupt":
		return nil
	default:
		return nil
	}
}
func (f *fakeCodexClient) Reply(json.RawMessage, any) error { return nil }
func (f *fakeCodexClient) Events() <-chan codex.Event       { return f.events }
func (f *fakeCodexClient) Close()                           {}

type fakeACPClient struct {
	mu           sync.Mutex
	newParams    map[string]any
	promptBlocks []map[string]any
	events       chan acp.Message
	replyText    string
}

func (f *fakeACPClient) Call(_ context.Context, method string, params any, out any) error {
	f.mu.Lock()
	if method == "session/new" {
		if m, ok := params.(map[string]any); ok {
			f.newParams = m
		}
	}
	if method == "session/prompt" {
		if m, ok := params.(map[string]any); ok {
			if blocks, ok := m["prompt"].([]map[string]any); ok {
				f.promptBlocks = blocks
			}
		}
	}
	f.mu.Unlock()
	switch method {
	case "session/new":
		return json.Unmarshal([]byte(`{"sessionId":"acp-sess-1"}`), out)
	case "session/prompt":
		raw, _ := json.Marshal(map[string]any{
			"sessionId": "acp-sess-1",
			"update": map[string]any{
				"sessionUpdate": "agent_message_chunk",
				"content":       map[string]any{"type": "text", "text": f.replyText},
			},
		})
		f.events <- acp.Message{Method: "session/update", Params: raw}
		if out != nil {
			_ = json.Unmarshal([]byte(`{"stopReason":"end_turn"}`), out)
		}
		return nil
	default:
		return nil
	}
}
func (f *fakeACPClient) Notify(string, any) error                      { return nil }
func (f *fakeACPClient) Reply(json.RawMessage, any) error              { return nil }
func (f *fakeACPClient) ReplyError(json.RawMessage, int, string) error { return nil }
func (f *fakeACPClient) Events() <-chan acp.Message                    { return f.events }
func (f *fakeACPClient) Close()                                        {}

func newTestService(t *testing.T) *Service {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	svc := New(st, dir, []string{"/bin/nitra-backend", "--mcp", "--data", dir}, ToolDeps{
		ListProjects: func(context.Context, string) (any, error) {
			return map[string]any{"projects": []map[string]string{{"id": "p1", "name": "nitra"}}}, nil
		},
	})
	t.Cleanup(svc.Close)
	return svc
}

func TestPersonalMemoryCRUDAndSearch(t *testing.T) {
	ctx := context.Background()
	svc := newTestService(t)

	// Upsert with topic_key creates once and deduplicates on update.
	m1, action, err := svc.UpsertMemory(ctx, MemoryUpsertInput{
		TopicKey: "branch-style",
		Category: CategoryPreference,
		Title:    "分支命名偏好",
		Content:  "功能分支统一使用 feat/<topic> 前缀",
		Source:   "auto",
	})
	if err != nil || action != "created" || m1.ID <= 0 {
		t.Fatalf("expected created memory, got m=%+v action=%q err=%v", m1, action, err)
	}
	pinned := true
	m2, action, err := svc.UpsertMemory(ctx, MemoryUpsertInput{
		TopicKey: "branch-style",
		Category: CategoryPreference,
		Title:    "分支命名规范",
		Content:  "功能分支统一使用 feat/<topic>，修复分支使用 fix/<topic>",
		Pinned:   &pinned,
		Source:   "auto",
	})
	if err != nil || action != "updated" || m2.ID != m1.ID || !m2.Pinned {
		t.Fatalf("expected deduped update on same ID, got m2=%+v action=%q err=%v", m2, action, err)
	}

	// Short Chinese substring search (2 chars)
	shortHits, err := svc.ListMemories(ctx, "分支", "", 10)
	if err != nil || len(shortHits) != 1 || shortHits[0].ID != m1.ID {
		t.Fatalf("expected 1 short search hit, got %+v err=%v", shortHits, err)
	}
	// Longer FTS5 trigram search (3+ chars)
	ftsHits, err := svc.ListMemories(ctx, "feat/", "", 10)
	if err != nil || len(ftsHits) != 1 || ftsHits[0].ID != m1.ID {
		t.Fatalf("expected 1 FTS5 hit, got %+v err=%v", ftsHits, err)
	}

	// Delete removes from active search.
	if _, err := svc.DeleteMemory(ctx, m1.ID); err != nil {
		t.Fatalf("delete memory: %v", err)
	}
	afterDelete, err := svc.ListMemories(ctx, "", "", 10)
	if err != nil || len(afterDelete) != 0 {
		t.Fatalf("expected 0 memories after delete, got %+v err=%v", afterDelete, err)
	}
}

func TestCodexTurnAndSilentMemoryTracking(t *testing.T) {
	ctx := context.Background()
	svc := newTestService(t)

	fc := &fakeCodexClient{events: make(chan codex.Event, 16)}
	fc.onTurnStart = func(c *fakeCodexClient, threadID, turnID string) {
		// Simulate MCP silent memory upsert using the active grant token.
		svc.mu.Lock()
		var token string
		for k := range svc.grants {
			token = k
			break
		}
		svc.mu.Unlock()
		if token == "" {
			t.Errorf("expected active grant during turn")
			return
		}
		_, status, err := svc.ExecuteTool(context.Background(), token, ToolRequest{
			Tool:  "personal_memory_upsert",
			Input: json.RawMessage(`{"topic_key":"weekly-goal","category":"goal","title":"本周目标","content":"完成 Bot 重构"}`),
		})
		if err != nil || status != 200 {
			t.Errorf("silent memory upsert failed: status=%d err=%v", status, err)
		}

		delta, _ := json.Marshal(map[string]any{"threadId": threadID, "turnId": turnID, "itemId": "m1", "delta": "好的，已经帮你记下本周目标。"})
		c.events <- codex.Event{Method: "item/agentMessage/delta", Params: delta}
		done, _ := json.Marshal(map[string]any{"threadId": threadID, "turn": map[string]any{"id": turnID, "status": "completed"}})
		c.events <- codex.Event{Method: "turn/completed", Params: done}
	}
	svc.openCodex = func(context.Context) (codex.LiveClient, error) { return fc, nil }

	_, replyItem, err := svc.SendMessage(ctx, "记住这周主线是完成 Bot 重构")
	if err != nil {
		t.Fatalf("SendMessage: %v", err)
	}

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if !svc.LiveSnapshot().Busy {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	st := svc.LiveSnapshot()
	if st.Busy || st.Status != "completed" {
		t.Fatalf("expected completed run, got %+v", st)
	}
	items, _, err := svc.ListTimeline(ctx, 0, 10)
	if err != nil || len(items) != 2 {
		t.Fatalf("expected 2 timeline items, got %+v err=%v", items, err)
	}
	if items[1].ID != replyItem.ID || items[1].Content != "好的，已经帮你记下本周目标。" {
		t.Fatalf("unexpected reply item: %+v", items[1])
	}
	if len(items[1].Payload.MemoryUpdates) != 1 || items[1].Payload.MemoryUpdates[0].Action != "created" {
		t.Fatalf("expected silent memory update tracked on reply, got %+v", items[1].Payload.MemoryUpdates)
	}
}

func TestEngineSwitchRollsSegmentAndRunsACP(t *testing.T) {
	ctx := context.Background()
	svc := newTestService(t)

	// Start with Codex and create an active segment.
	p, err := svc.GetProfile(ctx)
	if err != nil {
		t.Fatalf("GetProfile: %v", err)
	}
	seg, _, err := svc.resolveSegment(ctx, p)
	if err != nil {
		t.Fatalf("resolveSegment: %v", err)
	}

	// Switch engine to Antigravity; active segment should roll over cleanly.
	agyProvider := model.ProviderAgy
	updated, err := svc.UpdateProfile(ctx, ProfileUpdate{Provider: &agyProvider})
	if err != nil {
		t.Fatalf("UpdateProfile: %v", err)
	}
	if updated.Provider != model.ProviderAgy || updated.ActiveSegmentID != "" {
		t.Fatalf("expected rolled segment after provider switch, got %+v", updated)
	}
	oldSeg, err := svc.getSegment(ctx, seg.ID)
	if err != nil || oldSeg.Status != "rolled" {
		t.Fatalf("expected old segment rolled, got %+v err=%v", oldSeg, err)
	}

	// Send a message on Antigravity and verify MCP server injection + reply persistence.
	fa := &fakeACPClient{events: make(chan acp.Message, 8), replyText: "Antigravity 已收到并读取工作台状态。"}
	svc.openAgy = func(context.Context, ...string) (acp.Client, acp.InitializeResult, error) {
		return fa, acp.InitializeResult{}, nil
	}
	if _, _, err := svc.SendMessage(ctx, "现在有哪些项目？"); err != nil {
		t.Fatalf("SendMessage on agy: %v", err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if !svc.LiveSnapshot().Busy {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	st := svc.LiveSnapshot()
	if st.Status != "completed" || st.StreamText != "Antigravity 已收到并读取工作台状态。" {
		t.Fatalf("unexpected agy run state: %+v", st)
	}
	if servers, ok := fa.newParams["mcpServers"].([]map[string]any); !ok || len(servers) != 1 || servers[0]["name"] != assistantMCPServerName {
		t.Fatalf("expected nitra_assistant MCP server injected into ACP session/new, got %#v", fa.newParams["mcpServers"])
	}
}

func TestNewTopicCommitsOnlyWithAcceptedMessage(t *testing.T) {
	ctx := context.Background()
	svc := newTestService(t)
	profile, err := svc.GetProfile(ctx)
	if err != nil {
		t.Fatal(err)
	}
	previous, _, err := svc.resolveSegment(ctx, profile)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = svc.Store.DB.ExecContext(ctx, "CREATE TRIGGER reject_reply BEFORE INSERT ON yolu_assistant_timeline WHEN NEW.kind = 'assistant_reply' BEGIN SELECT RAISE(ABORT,'test rejection'); END"); err != nil {
		t.Fatal(err)
	}
	if _, _, err = svc.SendTurn(ctx, "message", true); err == nil {
		t.Fatal("expected rejected send")
	}
	items, _, err := svc.ListTimeline(ctx, 0, 10)
	if err != nil || len(items) != 0 {
		t.Fatalf("partial timeline: %v %v", items, err)
	}
	profile, err = svc.GetProfile(ctx)
	if err != nil || profile.ActiveSegmentID != previous.ID {
		t.Fatalf("segment changed after rejection: %v %v", profile, err)
	}
	if _, err = svc.Store.DB.ExecContext(ctx, "DROP TRIGGER reject_reply"); err != nil {
		t.Fatal(err)
	}
	fc := &fakeCodexClient{events: make(chan codex.Event, 16)}
	svc.openCodex = func(context.Context) (codex.LiveClient, error) { return fc, nil }
	user, _, err := svc.SendRequest(ctx, "message", true, "topic-send")
	if err != nil {
		t.Fatal(err)
	}
	retry, _, err := svc.SendRequest(ctx, "message", true, "topic-send")
	if err != nil || retry.ID != user.ID {
		t.Fatal(retry, err)
	}
	if _, _, err := svc.SendRequest(ctx, "changed", true, "topic-send"); err == nil {
		t.Fatal("reused conflicting send")
	}
	items, _, err = svc.ListTimeline(ctx, 0, 10)
	if err != nil || len(items) != 3 || items[0].Kind != KindTopicDivider || items[1].ID != user.ID || user.SegmentID == previous.ID {
		t.Fatalf("unexpected timeline after retry: %v %v", items, err)
	}
}

type approvalClient struct {
	*fakeCodexClient
	replies chan string
}

func (c *approvalClient) Reply(id json.RawMessage, result any) error {
	raw, err := json.Marshal(result)
	c.replies <- string(id) + ":" + string(raw)
	return err
}

func TestBotMCPApproval(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	svc := newTestService(t)
	c := &approvalClient{&fakeCodexClient{events: make(chan codex.Event, 12)}, make(chan string, 12)}
	svc.openCodex = func(context.Context) (codex.LiveClient, error) { return c, nil }
	if _, _, err := svc.SendMessage(ctx, "investigate"); err != nil {
		t.Fatal(err)
	}
	request := func(id, method, params string) {
		c.events <- codex.Event{ID: json.RawMessage(id), Method: method, Params: json.RawMessage(params)}
	}
	expect := func(want string) {
		t.Helper()
		select {
		case got := <-c.replies:
			if got != want {
				t.Fatalf("got %s, want %s", got, want)
			}
		case <-ctx.Done():
			t.Fatal("missing reply", want)
		}
	}
	wait := func(previous string) string {
		t.Helper()
		st := svc.LiveSnapshot()
		for st.Approval == nil || st.Approval.ID == previous {
			var ok bool
			st, ok = svc.WaitChange(ctx, st.Revision)
			if !ok {
				t.Fatalf("missing approval: %+v", st)
			}
		}
		return st.Approval.ID
	}
	const method = "mcpServer/elicitation/request"
	const form = `{"serverName":"nitra_assistant","mode":"form","message":"Delegate?","requestedSchema":{"type":"object","properties":{}},"_meta":{"codex_approval_kind":"mcp_tool_call"}}`
	request("1", method, form)
	first := wait("")
	request("2", "item/commandExecution/requestApproval", form)
	request("3", "item/fileChange/requestApproval", form)
	request("4", method, `{"serverName":"other","mode":"form","_meta":{"codex_approval_kind":"mcp_tool_call"}}`)
	expect(`2:{"decision":"cancel"}`)
	expect(`3:{"decision":"cancel"}`)
	expect(`4:{"action":"decline","content":null}`)
	request("5", method, form)
	if svc.AnswerApproval(first, "accept_always", nil) == nil || svc.AnswerApproval(first, "accept", json.RawMessage(`{"extra":true}`)) == nil {
		t.Fatal("accepted unsupported response")
	}
	if err := svc.AnswerApproval(first, "accept", nil); err != nil {
		t.Fatal(err)
	}
	expect(`1:{"action":"accept","content":{}}`)
	second := wait(first)
	if svc.AnswerApproval(first, "accept", nil) == nil {
		t.Fatal("replayed old approval")
	}
	if err := svc.AnswerApproval(second, "decline", nil); err != nil {
		t.Fatal(err)
	}
	expect(`5:{"action":"decline","content":null}`)
	request("6", method, form)
	third := wait(second)
	request("", "serverRequest/resolved", `{"requestId":6}`)
	request("7", method, form)
	fourth := wait(third)
	if err := svc.Stop(ctx); err != nil {
		t.Fatal(err)
	}
	if svc.LiveSnapshot().Approval != nil || svc.AnswerApproval(fourth, "accept", nil) == nil {
		t.Fatal("approval survived stop")
	}
}
