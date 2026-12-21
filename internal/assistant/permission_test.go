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

func TestBotReadOption(t *testing.T) {
	for _, test := range []struct{ from, to, want string }{
		{"list_projects", "list_projects", "allow"},
		{"list_projects", "list_sessions", "allow"},
		{"acp-sess-1", "another", ""},
		{"nitra_assistant", "external", ""},
		{"call_mcp_tool", "run_command", ""},
		{"list_projects", "personal_memory_delete", ""},
		{"list_projects", "unknown", ""},
		{"allow_once", "allow_always", ""},
	} {
		raw := strings.ReplaceAll(projectPermission, test.from, test.to)
		if got := botReadOption("acp-sess-1", json.RawMessage(raw)); got != test.want {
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
