// Package pi connects Nitra directly to the locally installed Pi coding agent
// using its native JSONL RPC protocol and persisted session tree files.
package pi

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/nite0x/nitra/internal/platform"
)

var ErrNotInstalled = errors.New("未找到 Pi CLI（pi），请先安装并确认其在 PATH 中")

func binaryName() string {
	if runtime.GOOS == "windows" {
		return "pi.exe"
	}
	return "pi"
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
	for _, env := range []string{"PI_CLI_PATH", "PI_PATH"} {
		if override := strings.TrimSpace(os.Getenv(env)); override != "" {
			add(override)
		}
	}
	if found, err := exec.LookPath("pi"); err == nil {
		add(found)
	}
	name := binaryName()
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		add(filepath.Join(home, ".local", "bin", name))
		add(filepath.Join(home, ".pi", "agent", "bin", name))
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
		bin = "pi"
	}
	cmd := exec.CommandContext(ctx, bin, args...)
	platform.HideCommand(cmd)
	return cmd
}

func AgentDir() string {
	if override := strings.TrimSpace(os.Getenv("PI_CODING_AGENT_DIR")); override != "" {
		return filepath.Clean(override)
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, ".pi", "agent")
}

func SessionsDir() string {
	if override := strings.TrimSpace(os.Getenv("PI_CODING_AGENT_SESSION_DIR")); override != "" {
		return filepath.Clean(override)
	}
	agentDir := AgentDir()
	if agentDir == "" {
		return ""
	}
	return filepath.Join(agentDir, "sessions")
}

// RPCFlagsForPermission maps Nitra's permission modes to Pi CLI startup flags.
// Pi does not have a per-tool interactive approval sandbox, so "ask" restricts
// Pi to read-only built-in tools and skips untrusted project resources, "auto"
// keeps standard coding tools while skipping untrusted project resources, and
// "full" enables all tools and trusts project resources.
func RPCFlagsForPermission(permission string) []string {
	switch permission {
	case "ask":
		return []string{"--no-approve", "--tools", "read,grep,find,ls"}
	case "auto":
		return []string{"--no-approve"}
	case "full":
		return []string{"--approve"}
	default:
		return nil
	}
}
