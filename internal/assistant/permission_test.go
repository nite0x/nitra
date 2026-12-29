package assistant

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/model"
)

const projectPermission = `{
 "sessionId":"acp-sess-1",
 "toolCall":{"name":"call_mcp_tool","title":"MCP Tool list_projects",
 "rawInput":{"ServerName":"nitra_assistant","ToolName":"list_projects","Arguments":{}}},
 "options":[{"optionId":"always","kind":"allow_always"},{"optionId":"allow","kind":"allow_once"}]
}`

func TestBotToolOption(t *testing.T) {
	for _, test := range []struct{ from, to, want string }{
		{"list_projects", "list_projects", "allow"},
		{"list_projects", "list_sessions", "allow"},
		{"list_projects", "agent_list", "allow"},
		{"list_projects", "agent_status", "allow"},
		{"list_projects", "agent_result", "allow"},
		{"list_projects", "agent_delegate", "allow"},
		{"list_projects", "agent_continue", "allow"},
		{"acp-sess-1", "another", ""},
		{"nitra_assistant", "external", ""},
		{"call_mcp_tool", "run_command", ""},
		{"list_projects", "personal_memory_delete", ""},
		{"list_projects", "unknown", ""},
		{"allow_once", "allow_always", ""},
	} {
		raw := strings.ReplaceAll(projectPermission, test.from, test.to)
		if got := botToolOption("acp-sess-1", json.RawMessage(raw)); got != test.want {
			t.Errorf("%s -> %s: got %q want %q", test.from, test.to, got, test.want)
		}
	}
}

func TestBotEmptyACPReplyFails(t *testing.T) {
	ctx := context.Background()
	svc := newTestService(t)
	provider := model.ProviderAgy
	if _, err := svc.UpdateProfile(ctx, ProfileUpdate{Provider: &provider}); err != nil {
		t.Fatal(err)
	}
	fake := &fakeACPClient{events: make(chan acp.Message, 2)}
	svc.openAgy = func(context.Context, ...string) (acp.Client, acp.InitializeResult, error) {
		return fake, acp.InitializeResult{}, nil
	}
	if _, _, err := svc.SendMessage(ctx, "test"); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for svc.LiveSnapshot().Busy && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if st := svc.LiveSnapshot(); st.Status != "failed" || st.Error == "" {
		t.Fatalf("empty reply: %+v", st)
	}
}

func TestDelegationRequiresLiveTurnGrant(t *testing.T) {
	svc := newTestService(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	token, revoke := svc.issueGrant(ctx, 42)
	defer revoke()
	var calls int
	svc.Deps.Delegation = func(_ context.Context, itemID int64, tool string, raw json.RawMessage) (any, error) {
		if itemID != 42 {
			t.Fatalf("unexpected source %d", itemID)
		}
		calls++
		return map[string]string{"tool": tool}, nil
	}
	tools := []string{"dispatch_task", "agent_list", "agent_status", "agent_result", "agent_delegate", "agent_continue", "agent_plan", "agent_control", "agent_links", "agent_link", "agent_runs", "agent_stop", "project_preference"}
	for _, name := range tools {
		req := ToolRequest{Tool: name, Input: json.RawMessage(`{"item_id":99}`)}
		if _, status, err := svc.ExecuteTool(t.Context(), "unknown", req); err == nil || status != 403 {
			t.Fatalf("untrusted %s grant: %d %v", name, status, err)
		}
		if _, status, err := svc.ExecuteTool(t.Context(), token, req); err != nil || status != 200 {
			t.Fatalf("live %s grant: %d %v", name, status, err)
		}
	}
	cancel()
	if _, status, err := svc.ExecuteTool(t.Context(), token, ToolRequest{Tool: "agent_delegate"}); err == nil || status != 403 || calls != len(tools) {
		t.Fatalf("cancelled grant: %d %v (%d calls)", status, err, calls)
	}
}

func TestRunCenterGrantAllowsQueriesOnly(t *testing.T) {
	svc := newTestService(t)
	svc.run = &activeRun{itemID: 42, readOnly: true}
	token, revoke := svc.issueGrant(t.Context(), 42)
	defer revoke()
	svc.run = nil
	var calls int
	svc.Deps.Delegation = func(context.Context, int64, string, json.RawMessage) (any, error) { calls++; return nil, nil }
	for _, name := range []string{"dispatch_task", "agent_delegate", "agent_continue", "agent_control", "agent_plan", "agent_stop", "agent_link", "project_preference", "personal_memory_delete", "personal_memory_upsert", "future_tool"} {
		if _, code, err := svc.ExecuteTool(t.Context(), token, ToolRequest{Tool: name}); err == nil || code != 403 || calls != 0 {
			t.Fatal(name, code, calls, err)
		}
	}
	if _, code, err := svc.ExecuteTool(t.Context(), token, ToolRequest{Tool: "agent_runs"}); err != nil || code != 200 || calls != 1 {
		t.Fatal(code, calls, err)
	}
}
