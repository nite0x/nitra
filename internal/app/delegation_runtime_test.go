package app

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/model"
)

func TestResolveDelegationRequiresRegisteredCheckout(t *testing.T) {
	a := testApp(t)
	path := repo(t, "delegation", "main")
	id := register(t, a, "Example", path)
	// Only exercise discovery. Do not start a real provider in this test.
	dir := t.TempDir()
	name := "codex"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	if err := os.WriteFile(filepath.Join(dir, name), nil, 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	d := assistant.DispatchState{EnvironmentID: "local", Provider: model.ProviderCodex, ProjectID: id, WorktreeID: path}
	if err := a.ResolveDelegation(t.Context(), &d, "investigate"); err != nil {
		t.Fatal(err)
	}
	if d.Directory != path || d.Branch != "main" || d.ProjectName != "Example" {
		t.Fatal(d)
	}
	for _, tc := range []struct {
		code   string
		change func(*assistant.DispatchState)
	}{
		{"ENVIRONMENT_UNAVAILABLE", func(d *assistant.DispatchState) { d.EnvironmentID = "offline" }},
		{"PROJECT_UNAVAILABLE", func(d *assistant.DispatchState) { d.ProjectID = "missing" }},
		{"WORKTREE_REQUIRED", func(d *assistant.DispatchState) { d.WorktreeID = dir }},
		{"TARGET_CHANGED", func(d *assistant.DispatchState) { d.Branch = "stale" }},
		{"SESSION_MISSING", func(d *assistant.DispatchState) { d.SessionID = "deleted" }},
		{"AGENT_UNAVAILABLE", func(d *assistant.DispatchState) { d.Provider = "missing" }},
		{"READ_ONLY_UNSUPPORTED", func(d *assistant.DispatchState) { d.Provider = model.ProviderAgy }},
	} {
		t.Run(tc.code, func(t *testing.T) {
			target := d
			tc.change(&target)
			if err := a.ResolveDelegation(t.Context(), &target, "investigate"); err == nil || !strings.Contains(err.Error(), tc.code) {
				t.Fatal(err)
			}
		})
	}
	t.Run("replaced checkout", func(t *testing.T) {
		tree := createWorktree(t, a, id, "replace")
		if err := os.Rename(tree.Path, tree.Path+"-original"); err != nil {
			t.Fatal(err)
		}
		testGit(t, path, "init", "-b", tree.Branch, tree.Path)
		target := d
		target.Directory, target.WorktreeID, target.Branch = tree.Path, tree.Path, tree.Branch
		if err := a.ResolveDelegation(t.Context(), &target, "edit"); err == nil || !strings.Contains(err.Error(), "WORKTREE_REQUIRED") {
			t.Fatal("unrelated repository at former checkout accepted", err)
		}
	})
}
