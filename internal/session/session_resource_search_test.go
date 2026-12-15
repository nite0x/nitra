package session

import (
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"testing"

	"github.com/nite0x/nitra/internal/model"
)

func TestResourceSearchFindsWorktreesBranchesFilesAndSessionRoots(t *testing.T) {
	a := testApp(t)
	root := repo(t, "search-project", "main")
	id := register(t, a, "Search project", root)
	tree := filepath.Join(filepath.Dir(root), "independent-checkout")
	testGit(t, root, "worktree", "add", "-b", "feature/login", tree)
	testGit(t, root, "branch", "feature/planned")
	os.MkdirAll(filepath.Join(tree, "src"), 0700)
	os.WriteFile(filepath.Join(tree, "src", "权限.ts"), []byte("visible"), 0600)
	os.WriteFile(filepath.Join(tree, ".gitignore"), []byte("ignored/\n"), 0600)
	os.MkdirAll(filepath.Join(tree, "ignored"), 0700)
	os.WriteFile(filepath.Join(tree, "ignored", "secret.ts"), []byte("ignored"), 0600)
	plain, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(plain, "notes.txt"), []byte("session"), 0600)
	if err := a.Execution.Store.SaveSession(model.Session{ID: "bound", Provider: model.ProviderCodex, Cwd: tree, AdditionalDirectories: []string{plain}}); err != nil {
		t.Fatal(err)
	}
	if err := a.Execution.Store.SaveSessionDirectories("bound", []string{plain}); err != nil {
		t.Fatal(err)
	}
	if err := a.Execution.Store.SaveSession(model.Session{ID: "cloud", Provider: model.ProviderCodexCloud, Cwd: plain}); err != nil {
		t.Fatal(err)
	}
	read := func(query string) []resourceSearchResult {
		t.Helper()
		code, raw := call(t, a, "GET", "/api/sessions/search/resources?q="+url.QueryEscape(query), nil)
		var result struct {
			Results    []resourceSearchResult `json:"results"`
			Incomplete bool                   `json:"incomplete"`
		}
		if code != 200 || json.Unmarshal(raw, &result) != nil || result.Incomplete {
			t.Fatalf("%q: %d %s", query, code, raw)
		}
		return result.Results
	}
	for _, query := range []string{"independent-checkout", tree} {
		found := false
		for _, result := range read(query) {
			if result.Kind == "directory" && result.Directory == tree && result.ProjectID == id {
				found = true
			}
		}
		if !found {
			t.Fatalf("missing checkout for %q", query)
		}
	}
	for _, tc := range []struct {
		query   string
		checked bool
	}{{"feature/login", true}, {"feature/planned", false}} {
		found := false
		for _, result := range read(tc.query) {
			if result.Kind == "branch" && result.Name == tc.query && result.CheckedOut == tc.checked {
				found = true
			}
		}
		if !found {
			t.Fatalf("missing branch %s", tc.query)
		}
	}
	files := read("src/权限")
	if len(files) != 1 || files[0].Kind != "file" || files[0].Path != "src/权限.ts" || files[0].Directory != tree {
		t.Fatal(files)
	}
	files = read("notes.txt")
	if len(files) != 1 || files[0].SessionID != "bound" || files[0].ProjectID != "" {
		t.Fatal(files)
	}
	if results := read("secret.ts"); len(results) != 0 {
		t.Fatalf("ignored file visible: %+v", results)
	}
	if results := read(""); len(results) != 0 {
		t.Fatal("empty search scanned roots")
	}
	if err := os.Remove(filepath.Join(tree, "src", "权限.ts")); err != nil {
		t.Fatal(err)
	}
	if results := read("src/权限"); len(results) != 0 {
		t.Fatalf("deleted file returned: %+v", results)
	}
	testGit(t, tree, "branch", "-m", "feature/renamed")
	if results := read("feature/login"); len(results) != 0 {
		t.Fatalf("stale branch returned: %+v", results)
	}
}

func TestResourceSearchRejectsReplacedManagedRoot(t *testing.T) {
	a := testApp(t)
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := a.Execution.Store.SaveSession(model.Session{ID: "managed", Provider: model.ProviderCodex, Cwd: root}); err != nil {
		t.Fatal(err)
	}
	if err := a.Execution.Store.InsertSessionBindings("managed", []model.SessionProjectBinding{{Directory: root, Role: model.SessionBindingPrimary, Access: model.SessionBindingRead}}); err != nil {
		t.Fatal(err)
	}
	outside, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(outside, "private-marker.txt"), []byte("outside"), 0600)
	if err := os.Rename(root, root+"-saved"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Remove(root); os.Rename(root+"-saved", root) })
	if err := os.Symlink(outside, root); err != nil {
		t.Skip("symlinks unavailable")
	}
	code, raw := call(t, a, "GET", "/api/sessions/search/resources?q=private-marker", nil)
	var result struct {
		Results []resourceSearchResult `json:"results"`
	}
	if code != 200 || json.Unmarshal(raw, &result) != nil || len(result.Results) != 0 {
		t.Fatalf("replaced root searched: %d %s", code, raw)
	}
}

func TestResourceSearchRejectsReplacedProjectWorktree(t *testing.T) {
	a := testApp(t)
	root := repo(t, "search-project", "main")
	register(t, a, "Search project", root)
	tree := filepath.Join(filepath.Dir(root), "replaced-checkout")
	testGit(t, root, "worktree", "add", "-b", "feature/replaced", tree)
	outside := t.TempDir()
	os.WriteFile(filepath.Join(outside, "private-marker.txt"), []byte("outside"), 0600)
	if err := os.Rename(tree, tree+"-saved"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, tree); err != nil {
		t.Skip("symlinks unavailable")
	}
	code, raw := call(t, a, "GET", "/api/sessions/search/resources?q=private-marker", nil)
	var result struct {
		Results []resourceSearchResult `json:"results"`
	}
	if code != 200 || json.Unmarshal(raw, &result) != nil || len(result.Results) != 0 {
		t.Fatalf("replaced worktree searched: %d %s", code, raw)
	}
}
