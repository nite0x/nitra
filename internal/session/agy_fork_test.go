package session

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/model"
)

type forkClient struct {
	*fakeACPClient
	child       string
	forks       int
	source, cwd string
}

func (c *forkClient) Call(ctx context.Context, m string, p, out any) error {
	if m == "session/fork" {
		c.forks++
		params := p.(map[string]any)
		c.source = params["sessionId"].(string)
		c.cwd = params["cwd"].(string)
		if c.child == "" {
			return errors.New("lost fork response")
		}
		out.(*acp.SessionSetupResult).SessionID = c.child
		return nil
	}
	return c.fakeACPClient.Call(ctx, m, p, out)
}
func TestAgyForkUsesHandshakeAndDurableReceipt(t *testing.T) {
	for _, child := range []string{"native-child", "", "parent"} {
		t.Run("result-"+child, func(t *testing.T) {
			a, q, _, _ := chatFixture(t)
			c := &forkClient{fakeACPClient: newFakeACPClient(q.Path), child: child}
			a.openAgy = func(context.Context, ...string) (acp.Client, acp.InitializeResult, error) {
				return c, acp.InitializeResult{AgentCapabilities: acp.AgentCapabilities{SessionCapabilities: acp.SessionCapabilities{Fork: json.RawMessage(`{}`)}}}, nil
			}
			code, body := call(t, a, "GET", "/api/agents/chat-options?provider=agy&basic=1", nil)
			if code != 200 || !strings.Contains(string(body), `"fork":true`) || len(c.calls) > 0 {
				t.Fatal(string(body))
			}
			c.sessionID = "parent"
			parent, err := a.CreateSession(t.Context(), CreateSessionInput{Cwd: q.Path, Project: q.ProjectID, Text: "source", Provider: model.ProviderAgy, RequestID: "source", Settings: TurnSettings{Permission: "ask"}})
			if err != nil {
				t.Fatal(err)
			}
			fork := func(turn string) (int, []byte) {
				return call(t, a, "POST", "/api/sessions/"+parent.SessionID+"/manage", map[string]string{"action": "fork", "request_id": "same-key", "turn_id": turn})
			}
			if code, _ := fork(""); code != 409 {
				t.Fatal("busy fork", code)
			}
			c.promptGate <- acp.PromptResult{StopReason: "end_turn"}
			awaitSessionRun(t, a, parent.SessionID, func(s ChatState) bool { return !s.Busy })
			if code, _ := fork("hist-1"); code != 400 {
				t.Fatal("partial fork", code)
			}
			code, body = fork("")
			if child == "native-child" {
				if code != 200 {
					t.Fatalf("fork %d %s", code, body)
				}
				rec, err := a.Execution.Store.Session(child)
				if err != nil || rec.Provider != model.ProviderAgy || rec.Cwd != q.Path || rec.Permission != "ask" {
					t.Fatalf("child: %+v %v", rec, err)
				}
				src, err := a.Execution.Store.SessionBindings(parent.SessionID)
				if err != nil || len(src) == 0 {
					t.Fatal("missing source binding", err)
				}
				copied, err := a.Execution.Store.SessionBindings(child)
				if err != nil || len(copied) != len(src) || copied[0].ID == src[0].ID || copied[0].Directory != src[0].Directory {
					t.Fatalf("child bindings %+v %v", copied, err)
				}
				if code, _ := fork(""); code != 200 {
					t.Fatal("retry", code)
				}
			} else {
				if code != 503 {
					t.Fatal("uncertain result accepted", code)
				}
				if code, _ := fork(""); code != 409 {
					t.Fatal("uncertain fork repeated", code)
				}
			}
			if c.forks != 1 || c.source != parent.SessionID || c.cwd != q.Path {
				t.Fatalf("wrong fork count or params: %d %q %q", c.forks, c.source, c.cwd)
			}
		})
	}
}
