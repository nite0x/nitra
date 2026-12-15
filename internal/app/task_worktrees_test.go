package app

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nite0x/nitra/internal/task"
)

func TestTaskWorktreePreparationIsIdempotentAndKeepsIndependentLifetime(t *testing.T) {
	a, goal, projectID := executionTaskFixture(t)
	input := taskWorktreeInput{RequestID: "prepare-one", ProjectID: projectID, Slug: "task-independent", Branch: "codex/task-independent"}
	worktree, fresh, err := a.prepareTaskWorktree(t.Context(), goal.ID, input)
	if err != nil || !fresh || worktree.Path == "" || worktree.Mode != "dedicated" {
		t.Fatalf("create: %#v %v %v", worktree, fresh, err)
	}
	replayed, fresh, err := a.prepareTaskWorktree(t.Context(), goal.ID, input)
	if err != nil || fresh || replayed.Path != worktree.Path {
		t.Fatalf("replay: %#v %v %v", replayed, fresh, err)
	}
	input.Branch = "codex/different-input"
	if _, _, err := a.prepareTaskWorktree(t.Context(), goal.ID, input); err == nil {
		t.Fatal("worktree request ID accepted different Git inputs")
	}
	file := filepath.Join(worktree.Path, "user-edit.txt")
	if err := os.WriteFile(file, []byte("uncommitted user work"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Tasks.Accept(t.Context(), goal.ID, true, "Reviewed independently"); err != nil {
		t.Fatal(err)
	}
	if err := a.Tasks.Archive(t.Context(), goal.ID, true); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(file); err != nil || string(data) != "uncommitted user work" {
		t.Fatalf("task completion removed independent Git work: %q %v", data, err)
	}
	p, err := a.Execution.Store.Project(t.Context(), projectID)
	if err != nil {
		t.Fatal(err)
	}
	if inventory := testGit(t, p.Path, "worktree", "list", "--porcelain"); strings.Count(inventory, "worktree ") != 2 {
		t.Fatalf("replay created extra worktrees: %s", inventory)
	}
	// Unregistering a project removes live references without deleting the
	// journal or any files. Historical task receipts remain inspectable.
	if _, err := a.Execution.Store.RemoveProject(t.Context(), projectID); err != nil {
		t.Fatal(err)
	}
	journal, err := a.Tasks.WorktreePreparation(t.Context(), goal.ID, "prepare-one")
	if err != nil || journal.Path != worktree.Path || journal.ProjectID != "" {
		t.Fatalf("project unregister destroyed history: %#v %v", journal, err)
	}
}

func TestInterruptedTaskWorktreePreparationIsNeverRepeated(t *testing.T) {
	a, goal, projectID := executionTaskFixture(t)
	receipt := task.WorktreePreparation{TaskID: goal.ID, RequestID: "crashed-git", ProjectID: projectID, Fingerprint: "stable-intent", Path: filepath.Join(a.Execution.Root, "possible-git-result")}
	if _, fresh, err := a.Tasks.ReserveWorktreePreparation(t.Context(), receipt); err != nil || !fresh {
		t.Fatalf("reserve: %v %v", fresh, err)
	}
	if err := a.Tasks.RecoverWorktreePreparations(t.Context()); err != nil {
		t.Fatal(err)
	}
	replayed, fresh, err := a.Tasks.ReserveWorktreePreparation(t.Context(), receipt)
	if err != nil || fresh || replayed.Status != "uncertain" {
		t.Fatalf("crashed Git was retried: %#v %v %v", replayed, fresh, err)
	}
}
