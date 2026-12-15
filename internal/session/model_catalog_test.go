package session

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/nite0x/nitra/internal/codex"
)

type modelCatalogLive struct {
	*fakeLiveClient
	model string
}

func (c *modelCatalogLive) Call(ctx context.Context, method string, params, out any) error {
	var result any
	switch method {
	case "model/list":
		result = map[string]any{"data": []any{map[string]any{
			"id": c.model, "model": c.model, "displayName": c.model, "isDefault": true,
			"defaultReasoningEffort": "medium", "supportedReasoningEfforts": []map[string]string{{"reasoningEffort": "medium"}},
		}}}
	case "collaborationMode/list":
		result = map[string]any{"data": []map[string]string{{"mode": "default"}, {"mode": "plan"}}}
	default:
		return c.fakeLiveClient.Call(ctx, method, params, out)
	}
	raw, _ := json.Marshal(result)
	return json.Unmarshal(raw, out)
}

func TestModelPickersAndSendsUseSharedDaemonCatalog(t *testing.T) {
	for _, daemonModel := range []string{"gpt-6.1-terra", "gpt-6.3-astra"} {
		t.Run(daemonModel, func(t *testing.T) {
			a, _, base, endpoint := chatFixture(t)
			live := &modelCatalogLive{fakeLiveClient: base, model: daemonModel}
			a.openLive = func(context.Context) (codex.LiveClient, error) { return live, nil }
			metadata := a.openSessions
			// A separately upgraded metadata CLI must never supply model options,
			// even when the daemon has an older or newer catalog.
			a.openSessions = func(context.Context) (codex.SessionClient, error) {
				t.Fatal("model discovery used the independent metadata CLI")
				return nil, fmt.Errorf("unexpected metadata client")
			}
			for _, path := range []string{
				"/api/codex/chat-options", "/api/agents/chat-options?provider=codex",
				"/api/settings/conversation-defaults", "/api/settings/session-title",
			} {
				code, raw := call(t, a, "GET", path, nil)
				var result struct {
					Models []chatModel `json:"models"`
				}
				if code != 200 || json.Unmarshal(raw, &result) != nil || len(result.Models) != 1 || result.Models[0].Model != daemonModel {
					t.Fatalf("%s: %d %s", path, code, raw)
				}
				if strings.Contains(path, "chat-options") && !strings.Contains(string(raw), `"plan"`) {
					t.Fatalf("daemon collaboration modes missing: %s", raw)
				}
			}
			for _, path := range []string{"/api/settings/conversation-defaults", "/api/settings/session-title"} {
				if code, raw := call(t, a, "PUT", path, map[string]string{"model": daemonModel}); code != 200 {
					t.Fatalf("daemon model rejected: %s: %d %s", path, code, raw)
				}
				if code, raw := call(t, a, "PUT", path, map[string]string{"model": "metadata-only-model"}); code != 400 {
					t.Fatalf("unavailable model accepted: %s: %d %s", path, code, raw)
				}
			}
			a.openSessions = metadata
			if code, raw := call(t, a, "POST", "/api/sessions/new", map[string]string{"text": "Check selected model", "request_id": "daemon-model"}); code != 202 {
				t.Fatalf("create with picker model: %d %s", code, raw)
			}
			awaitChat(t, a, func(s ChatState) bool { return s.Status == "running" })
			base.mu.Lock()
			startModel, turnModel := base.threadParams["thread/start"]["model"], base.startParams["model"]
			base.mu.Unlock()
			if startModel != daemonModel || turnModel != daemonModel {
				t.Fatalf("creation changed selected model: %v / %v", startModel, turnModel)
			}
			finishFakeTurn(t, a, base)
			if code, raw := call(t, a, "POST", endpoint, map[string]any{
				"text": "Continue selected model", "request_id": "daemon-model-next", "settings": TurnSettings{Model: daemonModel},
			}); code != 202 {
				t.Fatalf("continue with picker model: %d %s", code, raw)
			}
			state := awaitChat(t, a, func(s ChatState) bool { return s.Status == "running" })
			if state.Context == nil || state.Context.Model != daemonModel {
				t.Fatalf("continuation changed model: %+v", state.Context)
			}
			finishFakeTurn(t, a, base)
		})
	}
}

func TestModelPickersDoNotFallbackWhenSharedDaemonIsUnavailable(t *testing.T) {
	a := testApp(t)
	a.openLive = func(context.Context) (codex.LiveClient, error) { return nil, fmt.Errorf("shared daemon offline") }
	a.openSessions = func(context.Context) (codex.SessionClient, error) {
		t.Fatal("unavailable shared daemon fell back to metadata CLI")
		return nil, fmt.Errorf("unexpected metadata client")
	}
	for path, status := range map[string]int{
		"/api/agents/chat-options?provider=codex": 503,
		"/api/settings/session-title":             503,
		"/api/settings/conversation-defaults":     200,
	} {
		code, raw := call(t, a, "GET", path, nil)
		if code != status || !strings.Contains(string(raw), "shared daemon offline") {
			t.Fatalf("%s: %d %s", path, code, raw)
		}
	}
}
