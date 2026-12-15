package acp

import (
	"context"
	"encoding/json"
	"sync"

	"github.com/nite0x/nitra/internal/agentprompt"
)

type inspectedClient struct {
	Client
	mu        sync.Mutex
	inspector *agentprompt.Inspector
	session   string
}

func InspectPrompts(client Client, inspector *agentprompt.Inspector, session string) Client {
	return &inspectedClient{Client: client, inspector: inspector, session: session}
}

func (c *inspectedClient) Alive() bool { return ClientAlive(c.Client) }

func (c *inspectedClient) Call(ctx context.Context, method string, params, out any) error {
	p, ok := params.(map[string]any)
	if !ok || (method != "session/new" && method != "session/load" && method != "session/prompt") {
		return c.Client.Call(ctx, method, params, out)
	}
	c.mu.Lock()
	if session, _ := p["sessionId"].(string); c.session == "" {
		c.session = session
	}
	session := c.session
	c.mu.Unlock()
	view := map[string]any{}
	if blocks, ok := p["prompt"].([]map[string]any); ok {
		input := make([]any, len(blocks))
		for i, block := range blocks {
			input[i] = block
		}
		view["input"] = input
	}
	id := c.inspector.Begin(session, "conversation", method, view, agentprompt.Plan{})
	err := c.Client.Call(ctx, method, params, out)
	if err == nil && session == "" {
		raw, _ := json.Marshal(out)
		var result struct {
			Session string `json:"sessionId"`
		}
		if json.Unmarshal(raw, &result) == nil {
			session = result.Session
			c.mu.Lock()
			c.session = session
			c.mu.Unlock()
		}
	}
	c.inspector.Finish(id, session, err)
	return err
}
