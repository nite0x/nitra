package app

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nite0x/nitra/internal/model"
)

func TestOpenWorkspaceFileUsesSelectedScopeAndAction(t *testing.T) {
	a := testApp(t)
	root := repo(t, "file-actions", "main")
	id := register(t, a, "Files", root)
	tree := createWorktree(t, a, id, "open-files")
	file := "notes with spaces.pdf"
	target := filepath.Join(tree.Path, file)
	if err := os.WriteFile(target, []byte{0, 1, 2}, 0600); err != nil {
		t.Fatal(err)
	}
	if err := a.Execution.Store.SaveSession(model.Session{ID: "files", Cwd: tree.Path}); err != nil {
		t.Fatal(err)
	}
	type launch struct {
		path   string
		reveal bool
	}
	var launches []launch
	a.openWorkspaceFile = func(_ context.Context, path string, reveal bool) error {
		launches = append(launches, launch{path, reveal})
		return nil
	}
	for _, input := range []map[string]string{
		{"project": id, "path": tree.Path, "file": file, "action": "reveal"},
		{"session": "files", "path": tree.Path, "file": target, "action": "open"},
	} {
		if code, body := call(t, a, "POST", "/api/files/open", input); code != http.StatusOK {
			t.Fatalf("open file: %d %s", code, body)
		}
	}
	if len(launches) != 2 || launches[0] != (launch{target, true}) || launches[1] != (launch{target, false}) {
		t.Fatalf("unexpected launches: %+v", launches)
	}

	outside := filepath.Join(root, "README.md")
	for _, action := range []string{"open", "reveal"} {
		input := map[string]string{"session": "files", "path": tree.Path, "file": outside, "action": action}
		if code, body := call(t, a, "POST", "/api/files/open", input); code != http.StatusOK || launches[len(launches)-1] != (launch{outside, action == "reveal"}) {
			t.Fatalf("external file: %d %s %+v", code, body, launches)
		}
	}
	if err := os.Symlink(outside, filepath.Join(tree.Path, "outside")); err != nil {
		t.Fatal(err)
	}
	for _, input := range []map[string]string{
		{"project": id, "path": root, "file": file, "action": "open"},
		{"project": id, "path": tree.Path, "file": ".git", "action": "reveal"},
		{"project": id, "path": tree.Path, "file": "outside", "action": "open"},
		{"project": id, "path": tree.Path, "file": outside, "action": "open"},
		{"session": "files", "path": root, "file": "README.md", "action": "reveal"},
		{"session": "files", "path": tree.Path, "file": file, "action": "other"},
	} {
		if code, body := call(t, a, "POST", "/api/files/open", input); code < 400 {
			t.Fatalf("invalid scope/action accepted: %v: %d %s", input, code, body)
		}
	}
	if len(launches) != 4 {
		t.Fatalf("unexpected launches: %+v", launches)
	}
}

func TestWorkspaceFileActionsUseOnlyLocalTransport(t *testing.T) {
	a := testApp(t)
	a.openWorkspaceFile = func(context.Context, string, bool) error {
		t.Fatal("paired browser reached the file opener")
		return nil
	}
	for _, path := range []string{"/", "/?app-page=projects"} {
		for _, paired := range []bool{false, true} {
			req := httptest.NewRequest("GET", "http://localhost:4317"+path, nil)
			if paired {
				req = req.WithContext(context.WithValue(req.Context(), browserRequestKey{}, true))
			}
			w := httptest.NewRecorder()
			a.handler().ServeHTTP(w, req)
			advertised := strings.Contains(w.Body.String(), `name="host-file-actions" content="finder"`)
			if advertised == paired {
				t.Fatalf("%s: advertised=%v paired=%v", path, advertised, paired)
			}
		}
	}
	req := httptest.NewRequest("POST", "http://localhost:4317/api/files/open", nil)
	req = req.WithContext(context.WithValue(req.Context(), browserRequestKey{}, true))
	req.Header.Set("X-CSRF-Token", a.token)
	w := httptest.NewRecorder()
	a.handler().ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("paired browser got HTTP %d", w.Code)
	}
}
