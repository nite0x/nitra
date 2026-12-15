package pi

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestModelKeyHelpers(t *testing.T) {
	if got := ModelKey("anthropic", "claude-sonnet-4"); got != "anthropic/claude-sonnet-4" {
		t.Fatalf("unexpected model key: %q", got)
	}
	if got := ModelKey("unknown", "unknown"); got != "" {
		t.Fatalf("expected empty key for unknown model, got %q", got)
	}
	p, id := SplitModelKey("openai/gpt-5")
	if p != "openai" || id != "gpt-5" {
		t.Fatalf("unexpected split: provider=%q id=%q", p, id)
	}
}

func TestListAndReadSessionTree(t *testing.T) {
	root := t.TempDir()
	sub := filepath.Join(root, "--tmp-demo--")
	if err := os.MkdirAll(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(sub, "2026-12-15T01-00-00Z_sess-123.jsonl")
	lines := []string{
		`{"type":"session","version":3,"id":"sess-123","timestamp":"2026-12-15T01:00:00Z","cwd":"/tmp/demo"}`,
		`{"type":"model_change","id":"e1","parentId":null,"timestamp":"2026-12-15T01:00:01Z","provider":"anthropic","modelId":"claude-sonnet-4"}`,
		`{"type":"message","id":"e2","parentId":"e1","timestamp":"2026-12-15T01:00:02Z","message":{"role":"user","content":"First prompt","timestamp":1765760402000}}`,
		`{"type":"message","id":"e3","parentId":"e2","timestamp":"2026-12-15T01:00:03Z","message":{"role":"assistant","content":[{"type":"text","text":"Abandoned branch"}],"provider":"anthropic","model":"claude-sonnet-4","timestamp":1765760403000}}`,
		`{"type":"message","id":"e4","parentId":"e2","timestamp":"2026-12-15T01:00:04Z","message":{"role":"assistant","content":[{"type":"text","text":"Active reply"}],"provider":"anthropic","model":"claude-sonnet-4","timestamp":1765760404000}}`,
		`{"type":"session_info","id":"e5","parentId":"e4","timestamp":"2026-12-15T01:00:05Z","name":"Demo Pi Chat"}`,
	}
	content := ""
	for _, l := range lines {
		content += l + "\n"
	}
	if err := os.WriteFile(file, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}

	list, err := ListSessions(root)
	if err != nil {
		t.Fatalf("ListSessions error: %v", err)
	}
	if len(list) != 1 {
		t.Fatalf("expected 1 session, got %d", len(list))
	}
	if list[0].ID != "sess-123" || list[0].Name != "Demo Pi Chat" || list[0].Cwd != "/tmp/demo" || list[0].Model != "anthropic/claude-sonnet-4" {
		t.Fatalf("unexpected summary: %+v", list[0])
	}

	foundPath, err := FindSessionFile(root, "sess-123")
	if err != nil || foundPath != file {
		t.Fatalf("FindSessionFile got (%q, %v), want %q", foundPath, err, file)
	}

	parsed, err := ReadSessionFile(file)
	if err != nil {
		t.Fatalf("ReadSessionFile error: %v", err)
	}
	// Active branch should follow e5 -> e4 -> e2 -> e1 (excluding abandoned e3).
	if len(parsed.Entries) != 4 {
		t.Fatalf("expected 4 active branch entries, got %d", len(parsed.Entries))
	}
	for _, entry := range parsed.Entries {
		if entry.ID == "e3" {
			t.Fatal("abandoned branch entry e3 should not appear in active branch")
		}
	}
}

type fakeRPC struct {
	events chan Event
}

func (f *fakeRPC) Call(ctx context.Context, cmd map[string]any, result any) error {
	switch cmd["type"] {
	case "get_state":
		return json.Unmarshal([]byte(`{"model":{"id":"claude-sonnet-4","name":"Claude Sonnet 4","provider":"anthropic","reasoning":true},"thinkingLevel":"high"}`), result)
	case "get_available_models":
		return json.Unmarshal([]byte(`{"models":[{"id":"claude-sonnet-4","name":"Claude Sonnet 4","provider":"anthropic","reasoning":true},{"id":"gpt-4o","name":"GPT-4o","provider":"openai","reasoning":false}]}`), result)
	case "get_available_thinking_levels":
		return json.Unmarshal([]byte(`{"levels":["off","low","medium","high","max"]}`), result)
	case "get_commands":
		return json.Unmarshal([]byte(`{"commands":[{"name":"skill:review","description":"Review code","source":"skill"}]}`), result)
	}
	return nil
}
func (f *fakeRPC) Reply(json.RawMessage, any) error { return nil }
func (f *fakeRPC) Events() <-chan Event             { return f.events }
func (f *fakeRPC) Alive() bool                      { return true }
func (f *fakeRPC) Close()                           {}

func TestDiscoverCatalog(t *testing.T) {
	cat, err := DiscoverCatalog(t.Context(), func(context.Context, string, ...string) (RPCClient, error) {
		return &fakeRPC{events: make(chan Event)}, nil
	})
	if err != nil {
		t.Fatalf("DiscoverCatalog failed: %v", err)
	}
	if len(cat.Models) != 2 {
		t.Fatalf("expected 2 models, got %d", len(cat.Models))
	}
	if cat.Models[0].Model != "anthropic/claude-sonnet-4" || !cat.Models[0].Default || cat.Models[0].DefaultEffort != "high" || len(cat.Models[0].Efforts) != 5 {
		t.Fatalf("unexpected default model: %+v", cat.Models[0])
	}
	if len(cat.Commands) != 1 || cat.Commands[0].Name != "skill:review" {
		t.Fatalf("unexpected commands: %+v", cat.Commands)
	}
}
