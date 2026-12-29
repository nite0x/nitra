package app

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/platform"
	"github.com/nite0x/nitra/internal/project"
	"github.com/nite0x/nitra/internal/session"
)

// Include both index and worktree content, including untracked files. Avoid
// copying file contents into the host, or invoking repository diff drivers.
func (s *delegationService) workspaceVersion(ctx context.Context, d assistant.DispatchState) (string, error) {
	if s.target == nil || d.Directory == "" {
		return "", errors.New("WORKSPACE_UNAVAILABLE")
	}
	target, err := s.target(d.EnvironmentID)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(execution.WithClient(ctx, target.Execution.Remote), 6*time.Second)
	defer cancel()
	git := func(args ...string) (string, error) { return execution.Git(ctx, d.Directory, args...) }
	head, err := git("rev-parse", "HEAD")
	if err != nil {
		return "", err
	}
	head = strings.TrimSpace(head)
	status, err := git("status", "--porcelain", "-z", "--no-renames", "-uall", "--ignore-submodules=none")
	if err != nil {
		return "", err
	}
	if status == "" {
		return head + ":clean", nil
	}
	index, err := git("diff", "--cached", "--no-ext-diff", "--no-textconv", "--raw", "--no-abbrev", "--no-renames", "-z")
	if err != nil {
		return "", err
	}
	if len(status) > 65536 || strings.Count(status, "\x00") > 256 {
		return "", errors.New("工作区变更过多，无法核实版本")
	}
	h := sha256.New()
	fmt.Fprint(h, status, "\x00", index)
	args := []string{"hash-object", "--no-filters", "--"}
	var size int64
	for _, line := range strings.Split(strings.TrimSuffix(status, "\x00"), "\x00") {
		if len(line) < 4 || !filepath.IsLocal(line[3:]) {
			return "", errors.New("无法核实变更路径")
		}
		if line[1] == 'D' || line[:2] == "D " {
			continue
		}
		info, err := execution.Stat(ctx, filepath.Join(d.Directory, line[3:]), false)
		if err != nil || !info.Mode().IsRegular() {
			return "", errors.New("无法核实特殊文件或子模块")
		}
		size += info.Size()
		if size > 128<<20 {
			return "", errors.New("变更文件过大")
		}
		fmt.Fprintln(h, info.Mode())
		args = append(args, line[3:])
	}
	if len(args) > 3 {
		hashes, err := git(args...)
		if err != nil {
			return "", err
		}
		fmt.Fprint(h, hashes)
	}
	return fmt.Sprintf("%s:dirty:%x", head, h.Sum(nil)), nil
}

var branchWords = regexp.MustCompile(`[a-z0-9]+`)
var uncommittedDependency = regexp.MustCompile(`(?i)(基于|依赖|沿用|带上|继续).{0,18}(未提交|暂存区|本地改动|本地修改)|未提交.{0,14}(基础|继续|之上)|\b(on top of|based on|include|depend on|use|continue|with)\b.{0,36}\b(uncommitted|unstaged|staged|local changes)\b`)

// The suggestion is a label only. Never allow it to select a namespace
// outside the supported prefixes, a starting ref, or a directory.
func dispatchBranch(hint string) string {
	hint = strings.ToLower(strings.TrimSpace(hint))
	prefix, rest, _ := strings.Cut(hint, "/")
	switch prefix {
	case "feat", "fix", "refactor", "test", "docs", "chore":
	default:
		prefix, rest = "feat", hint
	}
	var words []string
	for _, word := range branchWords.FindAllString(rest, 7) {
		if len(word) <= 24 {
			words = append(words, word)
		}
	}
	name := strings.Join(words, "-")
	if name == "" || name == "head" {
		name = "bot-change"
	}
	return prefix + "/" + strings.TrimRight(name[:min(len(name), 48)], "-")
}

// Only inspect local metadata. Prefer the repository's recorded default
// and its local counterpart, then Nitra's normal worktree suggestion.
func dispatchBase(ctx context.Context, path string) string {
	ref, err := execution.Git(ctx, path, "symbolic-ref", "-q", "refs/remotes/origin/HEAD")
	if name, ok := strings.CutPrefix(strings.TrimSpace(ref), "refs/remotes/origin/"); err == nil && ok && name != "" {
		local := "refs/heads/" + name
		if _, err := execution.Git(ctx, path, "rev-parse", "--verify", local+"^{commit}"); err == nil {
			return local
		}
		return strings.TrimSpace(ref)
	}
	return execution.DefaultBranchSource(ctx, path)
}

func (s *delegationService) checkDirtyDependency(ctx context.Context, d assistant.DispatchState, text string) error {
	if !d.Automatic || !d.Isolate || !uncommittedDependency.MatchString(text) {
		return nil
	}
	target, err := s.target(d.EnvironmentID)
	if err != nil {
		return err
	}
	status, err := execution.Git(execution.WithClient(ctx, target.Execution.Remote), d.Directory, "status", "--porcelain", "-z")
	if err != nil {
		return err
	}
	if status != "" {
		return errors.New("WORKTREE_DIRTY: 新工作树不包含未提交修改。请先提交相关修改，或明确要求直接在当前目录执行")
	}
	return nil
}

func (s *delegationService) isolate(ctx context.Context, d *assistant.DispatchState) error {
	if d.SessionID != "" || d.Branch == "" || d.DelegationID == "" || d.Mode != "edit" {
		return errors.New("WORKTREE_REQUIRED: 仅可为新的修改对话从已选分支创建工作树")
	}
	target, err := s.target(d.EnvironmentID)
	if err != nil {
		return err
	}
	ctx = execution.WithClient(ctx, target.Execution.Remote)
	slug := fmt.Sprintf("bot-%x", sha256.Sum256([]byte(d.DelegationID)))[:20]
	input := project.CreateWorktree{Slug: slug, Mode: "new", Branch: "bot/" + slug[4:], Source: "refs/heads/" + d.Branch}
	var before string
	if d.Automatic {
		p, err := target.Projects.RegisteredProject(ctx, d.ProjectID)
		if err != nil {
			return err
		}
		if platform.SameWorkspacePath(p.Path, d.Directory) {
			input.Source = dispatchBase(ctx, p.Path)
		}
		input.Branch, input.UniqueSuffix = dispatchBranch(d.BranchHint), slug[4:12]
	} else {
		before, err = s.workspaceVersion(ctx, *d)
		if err != nil {
			return err
		}
		if !strings.HasSuffix(before, ":clean") {
			return errors.New("WORKTREE_DIRTY: 当前工作树有未提交的变更，无法自动隔离")
		}
	}
	result, err := target.Projects.CreateProjectWorktree(ctx, d.ProjectID, input)
	if err != nil {
		return fmt.Errorf("WORKTREE_CREATE_FAILED: %w", err)
	}
	origin := *d
	d.Directory, d.WorktreeID, d.Branch = result["path"], result["path"], result["branch"]
	d.Baseline = result["base_commit"] + ":clean"
	if !d.Automatic {
		if after, err := s.workspaceVersion(ctx, origin); err != nil || before != after || before != d.Baseline {
			return errors.New("TARGET_CHANGED: 创建期间版本变化，已保留新工作树，请确认")
		}
	}
	if created, err := s.workspaceVersion(ctx, *d); err != nil || created != d.Baseline {
		return errors.New("TARGET_CHANGED: 新工作树的版本或内容已变化，已保留现场，请确认")
	}
	return nil
}

func verificationEvidence(d assistant.DispatchState, state session.ChatState) (string, string, string) {
	status := "not_run"
	var lines []string
	var success string
	latest := map[[2]string]string{}
	for _, entry := range state.Entries {
		if entry.Kind != "command" || entry.TurnID != state.TurnID || state.TurnID == "" || entry.ExitCode == nil {
			continue
		}
		if entry.Cwd != "" && !platform.SameWorkspacePath(entry.Cwd, d.Directory) && !strings.HasPrefix(filepath.Clean(entry.Cwd), filepath.Clean(d.Directory)+string(filepath.Separator)) {
			continue
		}
		cmd, result := session.VerificationOutcome(entry)
		if result == "" {
			continue
		}
		dir := entry.Cwd
		if dir == "" {
			dir = d.Directory
		}
		key := [2]string{filepath.Clean(dir), cmd}
		if result != "not_run" && (result != "unavailable" || latest[key] != "failed") {
			latest[key] = result
		}
		if result == "passed" {
			success = cmd
		}
		code := *entry.ExitCode
		line := fmt.Sprintf("%s · exit %d", dispatchSummary(cmd), code)
		if entry.Output != nil {
			out := strings.TrimSpace(*entry.Output)
			if len(out) > 8192 {
				out = out[:8192]
			}
			summary := []rune(dispatchSummary(out))
			line += " " + string(summary[:min(180, len(summary))])
		}
		if len(lines) < 8 {
			lines = append(lines, line)
		} else {
			lines[7] = line
		}
	}
	// Keep all evidence, but only the last valid outcome for each exact
	// target can block the Bot. A different command cannot clear a failure.
	for _, result := range latest {
		if result == "failed" {
			status = "failed"
			break
		}
		if status == "not_run" || result == "unavailable" {
			status = result
		}
	}
	if status != "passed" {
		success = ""
	}
	return status, dispatchSummary(strings.Join(lines, "\n")), success
}

func (s *delegationService) finishDispatch(ctx context.Context, d *assistant.DispatchState, state session.ChatState) {
	d.EndVersion, _ = s.workspaceVersion(ctx, *d)
	status, evidence, cmd := verificationEvidence(*d, state)
	d.Verification = status
	var diff string
	switch {
	case d.Baseline == "" || d.EndVersion == "":
		diff = "无法核实代码版本，变更归属待确认"
	case d.Baseline == d.EndVersion:
		diff = "工作区版本未变"
	default:
		diff = "工作区有变化，无法排除外部修改"
		diff += "\n" + s.workspaceChanges(ctx, *d)
	}
	if strings.Contains(d.Baseline, ":dirty:") {
		diff = "执行前已有更改，无法可靠归属。\n" + d.Evidence + "\n执行后 " + diff
	}
	d.Evidence = strings.TrimSpace(evidence + "\n" + diff)
	if status == "passed" && d.Status == "completed" && d.EndVersion != "" && d.EndVersion == d.Baseline {
		s.rememberCheck(ctx, *d, cmd)
	}
}

func (s *delegationService) workspaceChanges(ctx context.Context, d assistant.DispatchState) string {
	if target, err := s.target(d.EnvironmentID); err == nil {
		c := execution.WithClient(ctx, target.Execution.Remote)
		if raw, err := execution.Git(c, d.Directory, "status", "--porcelain", "-uall"); err == nil {
			return clipContext(strings.TrimRight(raw, "\n"), 1200)
		}
	}
	return "无法核实变更文件"
}
