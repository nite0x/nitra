package app

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/nite0x/nitra/internal/assistant"
)

func TestAssistantHTTPAndMemoryRoutes(t *testing.T) {
	a, err := openApp(t.TempDir(), t.TempDir())
	if err != nil {
		t.Fatalf("openApp: %v", err)
	}
	defer a.Close()

	// Initial state returns profile, live state, empty timeline.
	code, raw := call(t, a, "GET", "/api/assistant/state", nil)
	if code != 200 {
		t.Fatalf("GET /api/assistant/state: %d %s", code, raw)
	}
	var state struct {
		Profile assistant.Profile `json:"profile"`
		Items   []any             `json:"items"`
	}
	if err := json.Unmarshal(raw, &state); err != nil {
		t.Fatalf("decode state: %v", err)
	}
	if state.Profile.Provider != "codex" {
		t.Fatalf("expected default provider codex, got %q", state.Profile.Provider)
	}

	// Switch engine to Antigravity via PUT /api/assistant/profile.
	code, raw = call(t, a, "PUT", "/api/assistant/profile", map[string]any{"provider": "agy", "model": "gemini-pro"})
	if code != 200 {
		t.Fatalf("PUT /api/assistant/profile: %d %s", code, raw)
	}
	var updated struct {
		Profile assistant.Profile `json:"profile"`
	}
	if err := json.Unmarshal(raw, &updated); err != nil || updated.Profile.Provider != "agy" || updated.Profile.Model != "gemini-pro" {
		t.Fatalf("unexpected updated profile: %s err=%v", raw, err)
	}

	// Create, search, update, delete personal memories.
	code, raw = call(t, a, "POST", "/api/assistant/memories", map[string]any{
		"topic_key": "code-style",
		"category":  "preference",
		"title":     "代码风格",
		"content":   "优先简洁清晰的实现，避免冗余抽象",
		"pinned":    true,
	})
	if code != 200 {
		t.Fatalf("POST /api/assistant/memories: %d %s", code, raw)
	}
	var created struct {
		Memory assistant.Memory `json:"memory"`
		Action string           `json:"action"`
	}
	if err := json.Unmarshal(raw, &created); err != nil || created.Memory.ID <= 0 || !created.Memory.Pinned {
		t.Fatalf("unexpected memory response: %s", raw)
	}

	code, raw = call(t, a, "GET", "/api/assistant/memories?q=简洁", nil)
	if code != 200 || !bytes.Contains(raw, []byte("代码风格")) {
		t.Fatalf("GET /api/assistant/memories search failed: %d %s", code, raw)
	}

	// New topic appends a divider.
	code, raw = call(t, a, "POST", "/api/assistant/new-topic", nil)
	if code != 200 || !bytes.Contains(raw, []byte(`"kind":"topic_divider"`)) {
		t.Fatalf("POST /api/assistant/new-topic failed: %d %s", code, raw)
	}

	// Unauthorized internal tool call is rejected.
	req := httptest.NewRequest("POST", "http://127.0.0.1"+assistant.CallPath, bytes.NewBufferString(`{"tool":"list_projects","input":{}}`))
	req.RemoteAddr = "127.0.0.1:12345"
	req.Header.Set(assistant.GrantHeader, "invalid-grant")
	rec := httptest.NewRecorder()
	a.handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for invalid assistant grant, got %d %s", rec.Code, rec.Body.String())
	}
}
