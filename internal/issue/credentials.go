package issue

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strings"
)

// Credentials keeps secrets out of ordinary database/configuration files. Headless
// hosts may explicitly reference a server environment variable instead of a keychain.
type Credentials interface {
	Store(context.Context, string, string) (string, error)
	Resolve(context.Context, string) (string, error)
}
type SystemCredentials struct{}

var envName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

func (SystemCredentials) Store(ctx context.Context, id, secret string) (string, error) {
	if strings.TrimSpace(secret) == "" || len(secret) > 16384 {
		return "", errors.New("invalid credential")
	}
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.CommandContext(ctx, "security", "add-generic-password", "-U", "-a", id, "-s", "yolu.issue-source", "-w", secret)
	case "linux":
		cmd = exec.CommandContext(ctx, "secret-tool", "store", "--label=Nitra issue source", "service", "yolu.issue-source", "connection", id)
		cmd.Stdin = strings.NewReader(secret)
	default:
		return "", errors.New("system credential storage unavailable; use an env:VARIABLE_NAME credential reference")
	}
	// Helper output can contain a secret. It is never included in diagnostics.
	if err := cmd.Run(); err != nil {
		return "", errors.New("system credential storage unavailable; use an env:VARIABLE_NAME credential reference")
	}
	return "keychain:" + id, nil
}
func (SystemCredentials) Resolve(ctx context.Context, ref string) (string, error) {
	if strings.HasPrefix(ref, "env:") {
		name := strings.TrimPrefix(ref, "env:")
		if !envName.MatchString(name) {
			return "", errors.New("invalid environment credential reference")
		}
		value, ok := os.LookupEnv(name)
		if !ok || strings.TrimSpace(value) == "" {
			return "", fmt.Errorf("credential environment variable is unavailable: %s", name)
		}
		return value, nil
	}
	if !strings.HasPrefix(ref, "keychain:") {
		return "", errors.New("configure a system keychain credential or env:VARIABLE_NAME reference")
	}
	id := strings.TrimPrefix(ref, "keychain:")
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.CommandContext(ctx, "security", "find-generic-password", "-a", id, "-s", "yolu.issue-source", "-w")
	case "linux":
		cmd = exec.CommandContext(ctx, "secret-tool", "lookup", "service", "yolu.issue-source", "connection", id)
	default:
		return "", errors.New("system credential storage unavailable")
	}
	out, err := cmd.Output()
	if err != nil || len(out) == 0 {
		return "", errors.New("stored credential is unavailable")
	}
	return strings.TrimRight(string(out), "\r\n"), nil
}
