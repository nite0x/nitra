package opencode

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/platform"
)

var DefaultModes = []string{"build", "plan"}

// DiscoverCatalog probes OpenCode over ACP for available models, modes, and slash commands.
// It immediately deletes the temporary probe session so option discovery does not pollute history.
func DiscoverCatalog(ctx context.Context, open func(context.Context, ...string) (acp.Client, acp.InitializeResult, error)) (acp.OptionCatalog, error) {
	if open == nil {
		open = OpenACP
	}
	dir, err := os.MkdirTemp("", "nitra-opencode-options-")
	if err != nil {
		return acp.OptionCatalog{}, err
	}
	defer os.RemoveAll(dir)
	probeCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	client, _, err := open(probeCtx)
	if err != nil {
		return acp.OptionCatalog{}, err
	}
	defer client.Close()
	setup, commands, err := acp.DiscoverOptions(probeCtx, client, dir)
	if err != nil {
		return acp.OptionCatalog{}, err
	}
	if setup.SessionID == "" {
		return acp.OptionCatalog{}, fmt.Errorf("OpenCode 未返回选项会话标识")
	}
	// Clean up the ephemeral probe session when OpenCode supports session/delete.
	delCtx, delCancel := context.WithTimeout(context.Background(), 3*time.Second)
	_ = client.Call(delCtx, "session/delete", map[string]any{"sessionId": setup.SessionID}, nil)
	delCancel()

	catalog := acp.CatalogFromSetup(setup)
	catalog.Commands = commands
	if len(catalog.Modes) == 0 {
		catalog.Modes = append([]string(nil), DefaultModes...)
	}
	return catalog, nil
}

// IsOptionsDirectory filters out any leftover probe directory if session/delete was skipped.
func IsOptionsDirectory(directory string) bool {
	if !strings.HasPrefix(filepath.Base(directory), "nitra-opencode-options-") {
		return false
	}
	parent := filepath.Dir(directory)
	if platform.SameWorkspacePath(parent, os.TempDir()) {
		return true
	}
	temp, err := filepath.EvalSymlinks(os.TempDir())
	return err == nil && platform.SameWorkspacePath(parent, temp)
}
