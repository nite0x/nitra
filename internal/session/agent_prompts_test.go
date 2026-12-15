package session

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/nite0x/nitra/internal/agentprompt"
)

func TestUserInstructionsDefaultSaveConflictAndClear(t *testing.T) {
	a, q, c, endpoint := chatFixture(t)
	code, raw := call(t, a, "GET", "/api/settings/agent-instructions", nil)
	var initial agentprompt.User
	if code != 200 || json.Unmarshal(raw, &initial) != nil || initial.Enabled || initial.Text != "" || initial.Revision != 0 {
		t.Fatalf("default: %d %s", code, raw)
	}
	user := agentprompt.User{Enabled: true, Text: "Use concise answers.\n  Preserve indentation.", Revision: 0}
	if code, raw := call(t, a, "PUT", "/api/settings/agent-instructions", user); code != 200 {
		t.Fatalf("save: %d %s", code, raw)
	}
	if code, _ := call(t, a, "PUT", "/api/settings/agent-instructions", user); code != 409 {
		t.Fatalf("stale save accepted: %d", code)
	}
	if code, raw := call(t, a, "POST", "/api/sessions/new", map[string]any{"project_id": q.ProjectID, "cwd": q.Path, "request_id": "instructions", "text": "Inspect"}); code != 202 {
		t.Fatalf("create: %d %s", code, raw)
	}
	awaitChat(t, a, func(s ChatState) bool { return s.Status == "running" })
	c.mu.Lock()
	start := c.threadParams["thread/start"]["developerInstructions"].(string)
	c.mu.Unlock()
	if !strings.Contains(start, user.Text) || strings.Contains(start, "AGENTS.md") {
		t.Fatal(start)
	}
	// A settings edit must not change the active turn's inspection or instructions.
	if code, raw := call(t, a, "PUT", "/api/settings/agent-instructions", agentprompt.User{Revision: 1}); code != 200 {
		t.Fatalf("clear: %d %s", code, raw)
	}
	entries := a.PromptInspector.List("session")
	if len(entries) < 2 || entries[0].UserRevision != 1 {
		t.Fatalf("missing frozen plan: %+v", entries)
	}
	var recorded string
	for _, fragment := range entries[0].Fragments {
		if fragment.Owner == "user" {
			recorded = fragment.Text
		}
	}
	if recorded != user.Text {
		t.Fatal("inspection was recomputed from settings", recorded)
	}
	finishFakeTurn(t, a, c)
	if code, raw := call(t, a, "POST", endpoint, map[string]string{"text": "Continue", "request_id": "after-clear"}); code != 202 {
		t.Fatalf("resume: %d %s", code, raw)
	}
	awaitChat(t, a, func(s ChatState) bool { return s.Status == "running" })
	c.mu.Lock()
	resumed := c.threadParams["thread/resume"]["developerInstructions"].(string)
	c.mu.Unlock()
	if strings.Contains(resumed, user.Text) || resumed != agentprompt.Questions {
		t.Fatal("old instructions survived clearing", resumed)
	}
	finishFakeTurn(t, a, c)
}

func TestPromptPreviewHasNoProviderSideEffectsAndUnsupportedIsExplicit(t *testing.T) {
	a, _, c, _ := chatFixture(t)
	if code, raw := call(t, a, "POST", "/api/agent-prompts/preview", map[string]any{"provider": "codex"}); code != 200 || !strings.Contains(string(raw), `"supported":true`) || strings.Contains(string(raw), "AGENTS.md") {
		t.Fatalf("preview: %d %s", code, raw)
	}
	c.mu.Lock()
	methods := len(c.methods)
	c.mu.Unlock()
	if methods != 0 || len(a.PromptInspector.List("")) != 0 {
		t.Fatal("preview mutated a provider or recorded a call")
	}
	if code, raw := call(t, a, "POST", "/api/agent-prompts/preview", map[string]any{"provider": "cursor"}); code != 200 || !strings.Contains(string(raw), `"supported":false`) {
		t.Fatalf("unsupported: %d %s", code, raw)
	}
	if code, raw := call(t, a, "GET", "/api/agent-prompts", nil); code != 200 || !strings.Contains(string(raw), agentprompt.Questions) || !strings.Contains(string(raw), `"calls":[]`) {
		t.Fatalf("catalog: %d %s", code, raw)
	}
	if code, _ := call(t, a, "PUT", "/api/settings/agent-instructions", agentprompt.User{Text: strings.Repeat("a", 32769)}); code != 400 {
		t.Fatal("oversized prompt accepted", code)
	}
}
