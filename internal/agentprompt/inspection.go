package agentprompt

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"sort"
	"strings"
	"sync"
	"time"
)

// Inspection retains only this process's recent prompt calls, never provider
// credentials, MCP environments, audio, or reconstructed historical records.
type Inspection struct {
	ID            uint64         `json:"id"`
	Session       string         `json:"session,omitempty"`
	Purpose       string         `json:"purpose"`
	Method        string         `json:"method"`
	Status        string         `json:"status"`
	CreatedAt     int64          `json:"created_at"`
	UserRevision  uint64         `json:"user_revision"`
	Fragments     []Fragment     `json:"fragments"`
	Input         string         `json:"input,omitempty"`
	Configuration map[string]any `json:"configuration,omitempty"`
}

type Inspector struct {
	mu      sync.Mutex
	next    uint64
	entries []Inspection
}

func (i *Inspector) Begin(session, purpose, method string, params map[string]any, plan Plan) uint64 {
	entry := Inspection{Session: session, Purpose: purpose, Method: method, Status: "sending", CreatedAt: time.Now().UnixMilli(), UserRevision: plan.UserRevision, Fragments: []Fragment{}}
	if method == "turn/start" || method == "turn/steer" {
		for _, fragment := range plan.Fragments {
			fragment.Destination = "thread.developerInstructions"
			entry.Fragments = append(entry.Fragments, fragment)
		}
	}
	if text, _ := params["developerInstructions"].(string); text != "" {
		if text == plan.Text() {
			entry.Fragments = append(entry.Fragments, plan.Fragments...)
		} else {
			entry.Fragments = append(entry.Fragments, Fragment{"nitra", "context", 1, text, "developerInstructions"})
		}
	}
	if text, _ := params["baseInstructions"].(string); text != "" {
		entry.Fragments = append(entry.Fragments, Fragment{"nitra", FeatureFor(text), 1, text, "baseInstructions"})
	}
	if ctx, ok := params["additionalContext"].(map[string]any); ok {
		keys := make([]string, 0, len(ctx))
		for key := range ctx {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		for _, key := range keys {
			if value, ok := ctx[key].(map[string]string); ok {
				entry.Fragments = append(entry.Fragments, Fragment{"nitra", key, 1, value["value"], "additionalContext." + key})
			}
		}
	}
	if text, _ := params["prompt"].(string); text != "" {
		entry.Fragments = append(entry.Fragments, Fragment{"nitra", "voice", 1, text, "prompt"})
	}
	if input := params["input"]; input != nil {
		// Only textual input is retained; image/base64 content is not prompt text.
		if blocks, ok := input.([]any); ok {
			for _, value := range blocks {
				if block, ok := value.(map[string]any); ok {
					if text, ok := block["text"].(string); ok {
						entry.Input += text
					}
				}
			}
		}
	}
	entry.Configuration = map[string]any{}
	for _, key := range []string{"approvalPolicy", "approvalsReviewer", "sandbox", "sandboxPolicy", "permissions", "runtimeWorkspaceRoots", "outputSchema"} {
		if value, ok := params[key]; ok {
			entry.Configuration[key] = value
		}
	}
	if config, ok := params["config"].(map[string]any); ok {
		selected := map[string]any{}
		for key, value := range config {
			if len(key) > 9 && key[:9] == "features." || key == "web_search" {
				selected[key] = value
			}
		}
		if len(selected) > 0 {
			entry.Configuration["features"] = selected
		}
	}
	// Copy all retained fields before the provider or caller can mutate params.
	raw, _ := json.Marshal(entry)
	var frozen Inspection
	_ = json.Unmarshal(raw, &frozen)
	entry = frozen
	i.mu.Lock()
	defer i.mu.Unlock()
	i.next++
	entry.ID = i.next
	i.entries = append(i.entries, entry)
	if len(i.entries) > 128 {
		i.entries = append([]Inspection{}, i.entries[len(i.entries)-128:]...)
	}
	return entry.ID
}

func (i *Inspector) Finish(id uint64, session string, err error) {
	i.mu.Lock()
	defer i.mu.Unlock()
	for n := range i.entries {
		if i.entries[n].ID == id {
			entry := &i.entries[n]
			if session != "" {
				entry.Session = session
			}
			entry.Status = "accepted"
			if err != nil {
				entry.Status = "failed"
				var networkError net.Error
				if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) || errors.Is(err, io.EOF) || errors.As(err, &networkError) || strings.Contains(err.Error(), "连接已断开") || strings.Contains(err.Error(), "broken pipe") || strings.Contains(err.Error(), "EOF") {
					entry.Status = "uncertain"
				}
			}
			return
		}
	}
}

func (i *Inspector) List(session string) []Inspection {
	i.mu.Lock()
	defer i.mu.Unlock()
	result := []Inspection{}
	for n := len(i.entries) - 1; n >= 0; n-- {
		entry := i.entries[n]
		if session == "" || entry.Session == session {
			result = append(result, entry)
		}
	}
	raw, _ := json.Marshal(result)
	var copied []Inspection
	_ = json.Unmarshal(raw, &copied)
	return copied
}
