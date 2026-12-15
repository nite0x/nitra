package codex

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
)

// ComposerMethods reads the installed CLI's public request schema without
// probing mutating RPCs on a real thread.
func ComposerMethods(ctx context.Context) (map[string]bool, error) {
	dir, err := os.MkdirTemp("", "nitra-codex-schema-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	if err = Command(ctx, "app-server", "generate-json-schema", "--out", dir).Run(); err != nil {
		return nil, err
	}
	data, err := os.ReadFile(filepath.Join(dir, "ClientRequest.json"))
	if err != nil {
		return nil, err
	}
	var schema struct {
		OneOf []struct {
			Properties struct{ Method struct{ Enum []string } }
		}
	}
	if err = json.Unmarshal(data, &schema); err != nil {
		return nil, err
	}
	methods := map[string]bool{}
	for _, variant := range schema.OneOf {
		for _, method := range variant.Properties.Method.Enum {
			methods[method] = true
		}
	}
	return methods, nil
}
