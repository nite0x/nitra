package opencode

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestOpenAIKeyRotation(t *testing.T) {
	bin := os.Getenv("NITRA_TEST_OPENCODE")
	if bin == "" {
		t.Skip("set NITRA_TEST_OPENCODE to a local OpenCode 2 binary")
	}
	dir := t.TempDir()
	t.Chdir(dir)
	t.Setenv("OPENCODE_PATH", bin)
	for _, k := range []string{"HOME", "USERPROFILE", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"} {
		t.Setenv(k, filepath.Join(dir, k))
	}
	for _, k := range []string{"OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT", "OPENCODE_AUTH_CONTENT", "OPENAI_API_KEY"} {
		t.Setenv(k, "")
	}
	ctx := context.Background()
	for _, key := range []string{"fake-first", "fake-second"} {
		if err := SaveOpenAIKey(ctx, key); err != nil {
			t.Fatal(err)
		}
	}
	data, err := Command(ctx, "auth", "export", "openai", "--standalone").Output()
	var accounts []credential
	if err != nil || json.Unmarshal(data, &accounts) != nil || len(accounts) != 1 || !accounts[0].Active || accounts[0].Value.Key != "fake-second" {
		t.Fatal("expected just the replacement key to be active")
	}
}
