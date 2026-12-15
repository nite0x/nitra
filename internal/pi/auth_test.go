package pi

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestSaveAPIKey(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", dir)
	file := filepath.Join(dir, "auth.json")
	initial := `{"other":{"type":"oauth","token":"existing"},"openai":{"type":"api_key","key":"old","env":{"ID":"keep"}}}`
	if err := os.WriteFile(file, []byte(initial), 0600); err != nil {
		t.Fatal(err)
	}
	if err := SaveAPIKey("other", "fake"); err != ErrExistingLogin {
		t.Fatal(err)
	}
	for _, key := range []string{"", "!command", "$HOME", "a\nb"} {
		if err := SaveAPIKey("openai", key); err != ErrInvalidKey {
			t.Fatal(err)
		}
	}
	if err := SaveAPIKey("openai", "new-test-key"); err != nil {
		t.Fatal(err)
	}
	var got map[string]struct {
		Key, Token string
		Env        map[string]string
	}
	data, err := os.ReadFile(file)
	if err != nil || json.Unmarshal(data, &got) != nil || got["other"].Token != "existing" || got["openai"].Key != "new-test-key" || got["openai"].Env["ID"] != "keep" {
		t.Fatal("unexpected credentials")
	}
	if info, err := os.Stat(file); err != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0600 {
		t.Fatal("unexpected permissions")
	}
	if err := os.WriteFile(file, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if SaveAPIKey("openai", "fake") == nil {
		t.Fatal("accepted corrupt file")
	}
	if data, _ := os.ReadFile(file); string(data) != "{" {
		t.Fatal("overwrote corrupt file")
	}
}
