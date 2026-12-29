package app

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

func TestServeConfigAndOverrides(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.json")
	if err := os.WriteFile(path, []byte(`{"port":9000,"root":"projects","read_only_sessions":true}`), 0600); err != nil {
		t.Fatal(err)
	}
	got, _, _, err := serverFlags("serve", []string{"--port", "8888", "--config", path, "--read-only-sessions=false"}, dir, "test")
	if err != nil || got.Port != 8888 || got.Host != "127.0.0.1" || got.Root != "projects" || got.ReadOnly {
		t.Fatalf("%+v %v", got, err)
	}
	for _, args := range [][]string{{"--host", "0.0.0.0"}, {"--data", ""}, {"--port", "bogus"}, {"typo"}} {
		if _, _, _, err := serverFlags("serve", args, dir, "test"); err == nil {
			t.Errorf("accepted %v", args)
		}
	}
}

func TestPairedCapabilityBoundary(t *testing.T) {
	a := testApp(t)
	if err := a.browser.configure(context.Background(), true, freeBrowserPort(t), true); err != nil {
		t.Fatal(err)
	}
	cookie := pairBrowser(t, a)
	for _, tc := range []struct{ method, path, body string }{
		{"POST", "/api/service/pair", "{}"},
		{"POST", "/api/files/open", "{}"},
		{"GET", "/api/sessions/id/file?path=/etc/passwd", ""},
		{"POST", "/api/projects", "{}"},
		{"GET", "/api/settings/background", ""},
		{"POST", "/api/settings/background/open", "{}"},
		{"POST", "/api/session-bindings/inspect", `{"directory":"/"}`},
		{"POST", "/api/sessions/new", `{"cwd":"/"}`},
		{"POST", "/api/sessions/new", `{"bindings":[{"directory":"/"}]}`},
		{"POST", "/api/sessions/new", `{"settings":{"permission":"full"}}`},
		{"POST", "/api/sessions/test/chat", `{"native_command":"shell"}`},
		{"POST", "/api/sessions/test/chat", `{"settings":{"permission":"full"}}`},
		{"GET", "/api/settings/mcp", ""},
		{"GET", "/api/projects/id/files", ""},
		{"GET", "/api/terminals", ""},
		{"GET", "/healthz", ""},
	} {
		if res := browserRequest(t, a, tc.method, tc.path, tc.body, cookie, true); res.StatusCode != http.StatusForbidden {
			t.Errorf("%s: %d", tc.path, res.StatusCode)
		}
	}
}

func TestPairedWorktreeScope(t *testing.T) {
	a := testApp(t)
	root := repo(t, "registered", "main")
	project := register(t, a, "Registered", root)
	tree := createWorktree(t, a, project, "paired")
	if err := a.browser.configure(context.Background(), true, freeBrowserPort(t), true); err != nil {
		t.Fatal(err)
	}
	cookie := pairBrowser(t, a)
	for path, want := range map[string]int{root: 200, tree.Path: 200, t.TempDir(): 400} {
		body := fmt.Sprintf(`{"project_id":%q,"directory":%q}`, project, path)
		if got := browserRequest(t, a, "POST", "/api/session-bindings/inspect", body, cookie, true).StatusCode; got != want {
			t.Errorf("%s: %d want %d", path, got, want)
		}
	}
}
