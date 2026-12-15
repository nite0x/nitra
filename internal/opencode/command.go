// Package opencode connects Nitra to the locally installed OpenCode CLI over ACP.
package opencode

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/platform"
)

var ErrNotInstalled = errors.New("未找到 OpenCode CLI（opencode），请先安装并确认其在 PATH 中")

func binaryName() string {
	if runtime.GOOS == "windows" {
		return "opencode.exe"
	}
	return "opencode"
}

func ResolveBinary() (string, []string) {
	candidates := []string{}
	seen := map[string]bool{}
	add := func(path string) {
		path = strings.TrimSpace(path)
		if path == "" {
			return
		}
		path = filepath.Clean(path)
		key := path
		if runtime.GOOS == "windows" {
			key = strings.ToLower(path)
		}
		if seen[key] {
			return
		}
		info, err := os.Stat(path)
		if err != nil || info.IsDir() || (runtime.GOOS != "windows" && info.Mode()&0111 == 0) {
			return
		}
		seen[key] = true
		candidates = append(candidates, path)
	}
	for _, env := range []string{"OPENCODE_PATH", "OPENCODE_CLI_PATH"} {
		if override := strings.TrimSpace(os.Getenv(env)); override != "" {
			add(override)
		}
	}
	if found, err := exec.LookPath("opencode"); err == nil {
		add(found)
	}
	name := binaryName()
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		add(filepath.Join(home, ".opencode", "bin", name))
		add(filepath.Join(home, ".local", "bin", name))
		add(filepath.Join(home, "bin", name))
	}
	if runtime.GOOS != "windows" {
		add(filepath.Join("/opt/homebrew/bin", name))
		add(filepath.Join("/usr/local/bin", name))
	}
	if len(candidates) == 0 {
		return "", candidates
	}
	return candidates[0], candidates
}

func Command(ctx context.Context, args ...string) *exec.Cmd {
	bin, _ := ResolveBinary()
	if bin == "" {
		bin = "opencode"
	}
	cmd := exec.CommandContext(ctx, bin, args...)
	platform.HideCommand(cmd)
	return cmd
}

func OpenACP(ctx context.Context, flags ...string) (acp.Client, acp.InitializeResult, error) {
	bin, _ := ResolveBinary()
	if bin == "" {
		return nil, acp.InitializeResult{}, ErrNotInstalled
	}
	args := append([]string{"acp"}, flags...)
	cmd := exec.CommandContext(ctx, bin, args...)
	platform.HideCommand(cmd)
	client, err := acp.StartStdio(ctx, cmd)
	if err != nil {
		return nil, acp.InitializeResult{}, fmt.Errorf("启动 OpenCode ACP 失败：%w", err)
	}
	initCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	result, err := acp.Initialize(initCtx, client, acp.ClientInfo{Name: "nitra", Version: "0.1.0"})
	if err == nil && result.ProtocolVersion != acp.ProtocolVersion {
		err = fmt.Errorf("OpenCode ACP 协议版本不兼容：%d", result.ProtocolVersion)
	}
	if err != nil {
		client.Close()
		return nil, result, fmt.Errorf("初始化 OpenCode ACP 失败：%w", err)
	}
	return client, result, nil
}

// ACPFlagsForPermission returns CLI flags for `opencode acp`.
// OpenCode's ACP subcommand negotiates permissions through session/request_permission
// rather than CLI sandbox flags, so permission modes are enforced on permission callbacks.
func ACPFlagsForPermission(permission string, directories []string) []string {
	return nil
}
