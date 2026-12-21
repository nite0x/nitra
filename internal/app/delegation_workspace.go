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

func (s *delegationService) isolate(ctx context.Context, d *assistant.DispatchState) error {
	if d.SessionID != "" || d.Branch == "" || d.DelegationID == "" || d.Mode != "edit" {
		return errors.New("WORKTREE_REQUIRED: 仅可为新的修改对话从已选分支创建工作树")
	}
	before, err := s.workspaceVersion(ctx, *d)
	if err != nil {
		return err
	}
	if !strings.HasSuffix(before, ":clean") {
		return errors.New("WORKTREE_DIRTY: 当前工作树有未提交的变更，无法自动隔离")
	}
	target, err := s.target(d.EnvironmentID)
	if err != nil {
		return err
	}
	slug := fmt.Sprintf("bot-%x", sha256.Sum256([]byte(d.DelegationID)))[:20]
	result, err := target.Projects.CreateProjectWorktree(execution.WithClient(ctx, target.Execution.Remote), d.ProjectID, project.CreateWorktree{Slug: slug, Mode: "new", Branch: "bot/" + slug[4:], Source: "refs/heads/" + d.Branch})
	if err != nil {
		return fmt.Errorf("WORKTREE_CREATE_FAILED: %w", err)
	}
	after, err := s.workspaceVersion(ctx, *d)
	d.Directory, d.WorktreeID, d.Branch = result["path"], result["path"], result["branch"]
	created, checkErr := s.workspaceVersion(ctx, *d)
	if err != nil || checkErr != nil || before != after || before != created {
		return fmt.Errorf("TARGET_CHANGED: 创建期间版本变化，已保留 %s，请确认", d.Directory)
	}
	return nil
}

var verificationCommand = regexp.MustCompile(`^((?:/bin/)?(?:ba)?sh (?:\./)?(?:scripts/)?(?:test|check)\.sh|go (test|build|vet)|cargo (test|build|check)|pytest|python3? -m (pytest|unittest)|node --test|(npm|pnpm|yarn|bun) (run )?(test|typecheck|type-check|build)(:[a-zA-Z0-9_-]+)?|npx (vitest run|jest|tsc)|make (test|check|build)|mvn test|\./gradlew test|dotnet (test|build))( [a-zA-Z0-9_@./:=,+-]+)*$`)
var noChecks = regexp.MustCompile(`(?i)(?:no tests (?:were )?(?:found|collected|ran|to run)|no test files|running 0 tests|collected 0 items)`)
var missingToolchain = regexp.MustCompile(`(?i)command denied by sandbox|xcode-select: error|command not found|sandbox: .*deny|operation not permitted`)
var shellWrapper = regexp.MustCompile(`^(?:/bin/)?(?:zsh|bash|sh) -l?c (?:'([^']+)'|"([^"]+)")$`)

func verificationEvidence(d assistant.DispatchState, state session.ChatState) (string, string, string) {
	status := "not_run"
	var lines []string
	var success string
	for _, entry := range state.Entries {
		if entry.Kind != "command" || entry.TurnID != state.TurnID || state.TurnID == "" || entry.ExitCode == nil {
			continue
		}
		if entry.Cwd != "" && !platform.SameWorkspacePath(entry.Cwd, d.Directory) && !strings.HasPrefix(filepath.Clean(entry.Cwd), filepath.Clean(d.Directory)+string(filepath.Separator)) {
			continue
		}
		cmd := strings.TrimSpace(entry.Command)
		if match := shellWrapper.FindStringSubmatch(cmd); match != nil {
			cmd = match[1] + match[2]
		}
		if len(cmd) > 400 || !verificationCommand.MatchString(cmd) || strings.Contains(cmd, "../") || strings.Contains(cmd, "--collect-only") || strings.Contains(cmd, "--list") || strings.Contains(cmd, "--no-run") || strings.Contains(cmd, "--passWithNoTests") || strings.Contains(cmd, "--help") || strings.Contains(cmd, "--version") || strings.Contains(cmd, "--dry-run") || strings.Contains(cmd, " -h") || strings.Contains(cmd, " -n") || strings.Contains(cmd, " -list") {
			continue
		}
		code := *entry.ExitCode
		line := fmt.Sprintf("%s · exit %d", dispatchSummary(cmd), code)
		skipped := false
		if entry.Output != nil {
			skipped = noChecks.MatchString(*entry.Output) && !strings.Contains(*entry.Output, "ok  ")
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
		switch {
		case code == 126 || code == 127 || code != 0 && entry.Output != nil && missingToolchain.MatchString(*entry.Output):
			if status != "failed" {
				status = "unavailable"
			}
		case code != 0 || entry.Status != "" && entry.Status != "completed":
			status = "failed"
		case skipped:
			continue
		case status == "not_run" || status == "passed":
			status = "passed"
			success = cmd
		}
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
