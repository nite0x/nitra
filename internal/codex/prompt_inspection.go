package codex

import (
	"context"
	"encoding/json"
	"sync"

	"github.com/nite0x/nitra/internal/agentprompt"
)

type promptClient struct {
	mu sync.Mutex
	LiveClient
	inspector        *agentprompt.Inspector
	purpose, session string
	plan             agentprompt.Plan
}

func InspectPrompts(client LiveClient, inspector *agentprompt.Inspector, purpose, session string) LiveClient {
	return &promptClient{LiveClient: client, inspector: inspector, purpose: purpose, session: session}
}

func (c *promptClient) SetPromptPlan(plan agentprompt.Plan) {
	c.mu.Lock()
	c.plan = plan
	c.mu.Unlock()
}

// Background tasks share transport, not the conversation's instruction plan.
func PromptTask(client LiveClient, purpose, session string) LiveClient {
	if c, ok := client.(*promptClient); ok {
		return InspectPrompts(c.LiveClient, c.inspector, purpose, session)
	}
	return client
}

func (c *promptClient) Call(ctx context.Context, method string, params, out any) error {
	p, ok := params.(map[string]any)
	if !ok || (method != "thread/start" && method != "thread/resume" && method != "turn/start" && method != "turn/steer" && method != "thread/realtime/start") {
		return c.LiveClient.Call(ctx, method, params, out)
	}
	c.mu.Lock()
	if thread, _ := p["threadId"].(string); c.session == "" && thread != "" {
		c.session = thread
	}
	session, plan := c.session, c.plan
	c.mu.Unlock()
	id := c.inspector.Begin(session, c.purpose, method, p, plan)
	err := c.LiveClient.Call(ctx, method, params, out)
	if err == nil && method == "thread/start" {
		raw, _ := json.Marshal(out)
		var result struct {
			Thread struct {
				ID string `json:"id"`
			} `json:"thread"`
		}
		if json.Unmarshal(raw, &result) == nil && session == "" {
			session = result.Thread.ID
			c.mu.Lock()
			c.session = session
			c.mu.Unlock()
		}
	}
	c.inspector.Finish(id, session, err)
	return err
}
