package app

import (
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/project"
)

func TestDispatchBranchUntrustedLabels(t *testing.T) {
	valid := regexp.MustCompile(`^(feat|fix|refactor|test|docs|chore)/[a-z0-9]+(-[a-z0-9]+)*$`)
	for _, hint := range []string{
		"", "HEAD", "refs/heads/HEAD", "--orphan", "fix/../../unsafe", "docs/@{1}",
		"fix//", "docs/CON.lock", "test/优化运行中心", "fix/" + strings.Repeat("abcdef-", 80),
	} {
		if branch := dispatchBranch(hint); !valid.MatchString(branch) || len(branch) > 60 {
			t.Errorf("%q became %q", hint, branch)
		}
	}
	if got := dispatchBranch("Refactor/Run Center layout"); got != "refactor/run-center-layout" {
		t.Fatal(got)
	}
}

func TestAutomaticDispatchDirtyBaseAndParallelIsolation(t *testing.T) {
	s, base := dispatchFixture(t)
	base.Automatic, base.Isolate, base.BranchHint = true, true, "feat/run-center-layout"
	ctx := t.Context()
	baseCommit := testGit(t, base.Directory, "rev-parse", "HEAD")
	testGit(t, base.Directory, "branch", "trunk")
	testGit(t, base.Directory, "update-ref", "refs/remotes/origin/trunk", baseCommit)
	testGit(t, base.Directory, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")
	testGit(t, base.Directory, "commit", "--allow-empty", "-m", "local-only")
	head := testGit(t, base.Directory, "rev-parse", "HEAD")
	for _, name := range []string{"README.md", "untracked"} {
		if err := os.WriteFile(filepath.Join(base.Directory, name), []byte("preserve"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	testGit(t, base.Directory, "add", "README.md")
	original := testGit(t, base.Directory, "status", "--porcelain")
	for _, text := range []string{"基于当前未提交修改继续开发", "fix based on my uncommitted work"} {
		if err := s.checkDirtyDependency(ctx, base, text); err == nil || !strings.Contains(err.Error(), "WORKTREE_DIRTY") {
			t.Fatalf("%q: %v", text, err)
		}
	}
	if err := s.checkDirtyDependency(ctx, base, "优化运行中心的任务卡片布局。"); err != nil {
		t.Fatal(err)
	}
	type result struct {
		d   assistant.DispatchState
		err error
	}
	results := make(chan result, 2)
	for _, id := range []string{"left", "right"} {
		go func() {
			d := base
			d.DelegationID = id
			err := s.isolate(ctx, &d)
			results <- result{d, err}
		}()
	}
	a, b := <-results, <-results
	if a.err != nil || b.err != nil {
		t.Fatal(a.err, b.err)
	}
	if a.d.Directory == b.d.Directory || a.d.Branch == b.d.Branch || a.d.Branch != base.BranchHint && b.d.Branch != base.BranchHint {
		t.Fatal(a.d, b.d)
	}
	for _, item := range []result{a, b} {
		d := item.d
		if d.Baseline != baseCommit+":clean" || d.WorktreeID != d.Directory || !strings.HasPrefix(d.Branch, base.BranchHint) || testGit(t, d.Directory, "rev-parse", "HEAD") != baseCommit {
			t.Fatal(d)
		}
		if _, err := os.Stat(filepath.Join(d.Directory, "untracked")); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("untracked file copied")
		}
		if content, err := os.ReadFile(filepath.Join(d.Directory, "README.md")); err != nil || string(content) != "baseline\n" {
			t.Fatal("staged changes copied")
		}
	}
	if testGit(t, base.Directory, "status", "--porcelain") != original || testGit(t, base.Directory, "rev-parse", "HEAD") != head || testGit(t, base.Directory, "branch", "--show-current") != base.Branch {
		t.Fatal("source checkout changed")
	}
	if rows := project.ParseWorktrees(testGit(t, base.Directory, "worktree", "list", "--porcelain", "-z")); len(rows) != 3 {
		t.Fatal(rows)
	}
}

func TestAutomaticDispatchBranchNamespaceConflict(t *testing.T) {
	s, d := dispatchFixture(t)
	testGit(t, d.Directory, "branch", "fix")
	d.Automatic, d.Isolate, d.BranchHint = true, true, "fix/login"
	if err := s.isolate(t.Context(), &d); err != nil || !strings.HasPrefix(d.Branch, "fix-login-") {
		t.Fatal(d, err)
	}
}
