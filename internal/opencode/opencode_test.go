package opencode

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/nite0x/nitra/internal/acp"
)

type fakeACPClient struct {
	events  chan acp.Message
	deleted string
}

func (f *fakeACPClient) Call(ctx context.Context, method string, params any, result any) error {
	switch method {
	case "session/new":
		raw, _ := json.Marshal(acp.SessionSetupResult{
			SessionID: "ses_probe_1",
			ConfigOptions: []acp.ConfigOption{
				{
					ID:           "model",
					Category:     "model",
					CurrentValue: "opencode/big-pickle",
					Options:      json.RawMessage(`[{"value":"opencode/big-pickle","name":"OpenCode / Big Pickle"}]`),
				},
				{
					ID:           "mode",
					Category:     "mode",
					CurrentValue: "build",
					Options:      json.RawMessage(`[{"value":"build","name":"Build"},{"value":"plan","name":"Plan"}]`),
				},
			},
		})
		return json.Unmarshal(raw, result)
	case "session/delete":
		if m, ok := params.(map[string]any); ok {
			f.deleted, _ = m["sessionId"].(string)
		}
		return nil
	case "session/list":
		return json.Unmarshal([]byte(`{"sessions":[]}`), result)
	default:
		return nil
	}
}
func (f *fakeACPClient) Notify(string, any) error                { return nil }
func (f *fakeACPClient) Reply(json.RawMessage, any) error        { return nil }
func (f *fakeACPClient) ReplyError(json.RawMessage, int, string) error { return nil }
func (f *fakeACPClient) Events() <-chan acp.Message              { return f.events }
func (f *fakeACPClient) Close()                                  {}

func TestDiscoverCatalogDeletesProbeSession(t *testing.T) {
	fake := &fakeACPClient{events: make(chan acp.Message, 2)}
	cat, err := DiscoverCatalog(t.Context(), func(context.Context, ...string) (acp.Client, acp.InitializeResult, error) {
		return fake, acp.InitializeResult{ProtocolVersion: acp.ProtocolVersion}, nil
	})
	if err != nil {
		t.Fatalf("DiscoverCatalog failed: %v", err)
	}
	if fake.deleted != "ses_probe_1" {
		t.Fatalf("expected probe session to be deleted, got %q", fake.deleted)
	}
	if len(cat.Models) != 1 || cat.Models[0].Model != "opencode/big-pickle" {
		t.Fatalf("unexpected models: %+v", cat.Models)
	}
	if len(cat.Modes) != 2 || cat.Modes[0] != "build" || cat.Modes[1] != "plan" {
		t.Fatalf("unexpected modes: %+v", cat.Modes)
	}
}

func TestIsOptionsDirectory(t *testing.T) {
	dir := filepath.Join(os.TempDir(), "nitra-opencode-options-12345")
	if !IsOptionsDirectory(dir) {
		t.Fatalf("expected %q to be recognized as options directory", dir)
	}
	if IsOptionsDirectory("/tmp/some-real-project") {
		t.Fatal("unexpected match for non-probe directory")
	}
}
