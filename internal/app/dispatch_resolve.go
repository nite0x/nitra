package app

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/project"
)

// The opener supplies explicit directives. Do not let a later code sample,
// pasted log or quoted specification choose an execution environment.
func dispatchOpening(text string) string {
	head := outerRequest(text)
	if i := strings.IndexAny(head, "`“「\""); i >= 0 {
		head = head[:i]
	}
	return strings.ToLower(strings.TrimSpace(head))
}

// Only non-sensitive feature tags can enter the cache. README prose is
// discarded locally and never forwarded to any provider or used as a grant.
var dispatchFeatures = [][]string{
	{"run center", "运行中心"}, {"bot", "机器人"},
	{"agent conversation", "agent 对话"}, {"project management", "项目管理"},
	{"api schema", "api 模式"}, {"tool discovery", "工具发现"},
	{"invocation", "接口调用"}, {"login", "sign in", "登录"}, {"mcp"},
}

type dispatchSummaryTags struct {
	modified time.Time
	size     int64
	tags     []int
}

func featureTags(text string) []int {
	var result []int
	for i, names := range dispatchFeatures {
		for _, name := range names {
			if mentionsTarget(text, name) {
				result = append(result, i)
				break
			}
		}
	}
	return result
}

func (s *delegationService) summaryTags(p model.Project) []int {
	// Refuse redirected roots and symlinked README files.
	path, err := filepath.EvalSymlinks(p.Path)
	if err != nil || path != p.Path {
		return nil
	}
	root, err := os.OpenRoot(path)
	if err != nil {
		return nil
	}
	defer root.Close()
	info, err := root.Lstat("README.md")
	if err != nil || !info.Mode().IsRegular() {
		return nil
	}
	if v, ok := s.summaries.Load(p.ID); ok {
		e := v.(dispatchSummaryTags)
		if e.size == info.Size() && e.modified.Equal(info.ModTime()) {
			return e.tags
		}
	}
	file, err := root.Open("README.md")
	if err != nil {
		return nil
	}
	defer file.Close()
	raw, err := io.ReadAll(io.LimitReader(file, 32<<10))
	if err != nil {
		return nil
	}
	tags := featureTags(strings.ToLower(string(raw)))
	s.summaries.Store(p.ID, dispatchSummaryTags{info.ModTime(), info.Size(), tags})
	return tags
}

var namedDispatchProject = regexp.MustCompile(`(?i)(?:[a-z0-9_-]+\s*(?:项目|仓库)|(?:项目|仓库)\s*[:：]\s*\S+|\b(?:project|repository)\s+["']?[a-z0-9_-]+)`)

func namesDispatchProject(head string, p model.Project) bool {
	return mentionsTarget(head, p.Name) || mentionsTarget(head, p.Folder) || mentionsTarget(head, filepath.Base(p.Path)) || mentionsTarget(head, p.ID)
}

// A continuation cannot silently cross a project boundary, even when the
// topic has a single active conversation.
func (s *delegationService) checkDispatchProject(ctx context.Context, text, prior string) error {
	projects, err := s.bot.Store.Projects()
	if err != nil {
		return err
	}
	head := dispatchOpening(text)
	found, matched := false, false
	for _, p := range projects {
		if p.ID == prior {
			found = true
		}
		if !namesDispatchProject(head, p) {
			continue
		}
		if p.ID != prior {
			return errors.New("目标项目和原任务不一致，请新建独立任务")
		}
		matched = true
	}
	if !found || !matched && namedDispatchProject.MatchString(head) {
		return errors.New("PROJECT_UNAVAILABLE: 请核对原任务所属项目")
	}
	return ctx.Err()
}

func (s *delegationService) resolveAutomatic(ctx context.Context, src assistant.DispatchSource, in *delegationInput, prefs assistant.DispatchPreferences, kind string) (string, map[string]string, error) {
	ctx = assistant.WithSource(ctx, src.ID)
	policy, err := s.bot.Access(ctx)
	if err != nil {
		return "", nil, err
	}
	if !policy.Delegate || kind == "development" && !policy.Edit || !policy.AllowsEnvironment("local") {
		return "", nil, errBotScope
	}
	if in.Environment != "" && in.Environment != "local" {
		return "", nil, errors.New("请通过手动委派选择远程执行环境")
	}
	local, err := s.target("local")
	if err != nil {
		return "", nil, err
	}
	projects, err := local.Execution.Store.Projects()
	if err != nil {
		return "", nil, err
	}
	head := dispatchOpening(src.Text)
	choices := map[string]string{}
	var named []string
	for _, p := range projects {
		explicit := namesDispatchProject(head, p)
		if !policy.Allows("local", p.ID) {
			if explicit && in.Project == "" {
				return "", nil, errBotScope
			}
			continue
		}
		choices[p.ID] = p.Name
		if explicit {
			named = append(named, p.ID)
		}
	}
	id, reason := in.Project, "本次选择"
	ask := func() (string, map[string]string, error) {
		return "project", choices, errors.New("需要在哪个本机项目执行？")
	}
	if len(choices) == 0 && id == "" {
		return "", nil, errors.New("没有可委派的本机项目，请先登记并授权项目")
	}
	if id == "" {
		switch {
		case len(named) > 1:
			return ask()
		case len(named) == 1:
			id, reason = named[0], "项目名称或目录匹配"
		case namedDispatchProject.MatchString(head):
			return ask()
		default:
			links, e := s.links(ctx, src)
			if e != nil {
				return "", nil, e
			}
			for _, link := range links {
				if link.EnvironmentID != "local" || link.ProjectID == "" || id != "" && id != link.ProjectID {
					return ask()
				}
				id, reason = link.ProjectID, "当前话题关联"
			}
			if id == "" && policy.Bound != "" {
				if !strings.HasPrefix(policy.Bound, "local/") {
					return ask()
				}
				id, reason = strings.TrimPrefix(policy.Bound, "local/"), "绑定项目"
			}
			if id == "" && mentionsTarget(head, "nitra") && strings.HasPrefix(policy.Feedback, "local/") {
				id, reason = strings.TrimPrefix(policy.Feedback, "local/"), "反馈项目"
			}
			if id == "" {
				wanted := featureTags(head)
				if len(wanted) == 0 && in.Instruction != "" {
					// An approved plan may supply a missing feature but never a
					// provider override, project ID, path or permission.
					wanted = featureTags(strings.ToLower(in.Instruction))
				}
				// Bound cold reads. Never guess from an incomplete index.
				if len(wanted) == 0 || len(choices) > 48 {
					return ask()
				}
				for _, p := range projects {
					if _, ok := choices[p.ID]; !ok {
						continue
					}
					if err := ctx.Err(); err != nil {
						return "", nil, err
					}
					for _, tag := range s.summaryTags(p) {
						if !slices.Contains(wanted, tag) {
							continue
						}
						if id != "" && id != p.ID {
							return ask()
						}
						id, reason = p.ID, "项目功能匹配 · "+dispatchFeatures[tag][0]
					}
				}
			}
		}
	}
	if id == "" {
		return ask()
	}
	if _, ok := choices[id]; !ok {
		return "", nil, errors.New("PROJECT_UNAVAILABLE: 项目已移除或授权已变更")
	}
	p, err := project.LookupProject(ctx, local.Execution, id)
	if err != nil {
		return "", nil, errors.New("PROJECT_UNAVAILABLE: 项目目录不可访问或仓库已变化")
	}
	in.Project, in.Environment, in.ProjectReason = p.ID, "local", reason
	if in.Worktree == "" {
		in.Worktree = p.Path
	}
	return s.resolveDispatchAgent(ctx, src, in, prefs, kind)
}

// A named existing checkout must be a live Git entry of this registration.
// The requested label is never used as a path or a git argument.
var requestedCheckout = regexp.MustCompile(`(?i)(?:在|使用已有|复用|on (?:existing )?branch |use existing worktree )\s*([a-z0-9][a-z0-9_./-]*)\s*(分支|工作树|worktree|\b)`)

func (s *delegationService) requestedWorktree(ctx context.Context, projectID, head string) (string, error) {
	var branch string
	for _, m := range requestedCheckout.FindAllStringSubmatch(head, -1) {
		if m[2] == "" && (strings.HasPrefix(m[0], "在") || strings.HasPrefix(m[0], "复用") || strings.HasPrefix(m[0], "使用已有")) {
			continue
		}
		if branch != "" && branch != m[1] {
			return "", errors.New("请选择一个目标工作树")
		}
		branch = m[1]
	}
	if branch == "" {
		return "", nil
	}
	p, err := s.bot.Store.Project(ctx, projectID)
	if err != nil {
		return "", err
	}
	raw, err := execution.Git(ctx, p.Path, "worktree", "list", "--porcelain", "-z")
	if err != nil {
		return "", err
	}
	var path string
	for _, wt := range project.ParseWorktrees(raw) {
		if wt.Branch != branch || wt.Prunable || wt.Bare {
			continue
		}
		if path != "" {
			return "", errors.New("目标工作树不唯一，请在手动委派中选择")
		}
		path = wt.Path
	}
	if path == "" {
		return "", errors.New("指定分支没有可用工作树，请在项目页核对分支")
	}
	return path, nil
}
