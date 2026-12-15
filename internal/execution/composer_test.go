package execution

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/nite0x/nitra/internal/codex"
)

type inventoryClient struct{ method string }

func (c *inventoryClient) Close() {}
func (c *inventoryClient) Call(method string, params, result any) error {
	c.method = method
	return json.Unmarshal([]byte(`{"data":[]}`), result)
}

func TestRemoteComposerInventoryAllowsOnlyReads(t *testing.T) {
	c := &inventoryClient{}
	open := func(context.Context) (codex.SessionClient, error) { return c, nil }
	for _, method := range []string{"skills/list", "plugin/list", "plugin/installed", "mcpServerStatus/list", "mcpServer/resource/read", "review/start", "thread/compact/start", "thread/goal/set", "mcpServer/tool/call"} {
		c.method = ""
		_, err := executeRequestWithSessions(t.Context(), Request{Op: "session", Method: method, Params: json.RawMessage("{}")}, open, nil)
		switch method {
		case "skills/list", "plugin/list", "plugin/installed", "mcpServerStatus/list", "mcpServer/resource/read":
			if err != nil || c.method != method {
				t.Fatalf("inventory %s: %v", method, err)
			}
		default:
			if err == nil || c.method != "" {
				t.Fatalf("unexpected mutation through read client: %s", method)
			}
		}
	}
}
