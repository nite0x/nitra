package session

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/nite0x/nitra/internal/apitypes"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/platform"
	"github.com/nite0x/nitra/internal/project"
)

type bindingInput = apitypes.DirectoryBindingInput

type bindingView struct {
	Automatic     bool   `json:"automatic,omitempty"`
	MainDirectory string `json:"main_directory,omitempty"`
	model.SessionProjectBinding
	ProjectName string          `json:"project_name,omitempty"`
	WorktreeID  string          `json:"worktree_id,omitempty"`
	Worktree    *model.Worktree `json:"worktree,omitempty"`
	Git         *bindingGit     `json:"git,omitempty"`
	Warning     string          `json:"warning,omitempty"`
	Observed    []string        `json:"observed,omitempty"`
	Attributed  []string        `json:"attributed,omitempty"`
	Activities  []HistoryEntry  `json:"activities,omitempty"`
}

type bindingGit struct {
	Files     []project.ChangedFile `json:"files"`
	Additions int                   `json:"additions,omitempty"`
	Deletions int                   `json:"deletions,omitempty"`
}

const maxSessionBindings = 24

func canonicalDirectory(ctx context.Context, path string) (string, error) {
	if !platform.AbsoluteWorkspacePath(path) || strings.ContainsRune(path, 0) || len(path) > 4096 {
		return "", invalidSessionTarget("请选择绝对工作目录")
	}
	for _, part := range strings.FieldsFunc(path, func(ch rune) bool { return ch == '/' || ch == '\\' }) {
		if part == ".." {
			return "", invalidSessionTarget("请选择不包含上级路径的实际目录")
		}
	}
	p, err := execution.Eval(ctx, path)
	if err != nil {
		return "", fmt.Errorf("工作目录不可用 %s：%w", path, err)
	}
	info, err := execution.Stat(ctx, p, false)
	if err != nil || !info.IsDir() {
		return "", fmt.Errorf("工作目录不可用：%s", path)
	}
	return p, nil
}

func (a *Service) inspectBinding(ctx context.Context, input bindingInput, files bool) (bindingView, error) {
	v := bindingView{SessionProjectBinding: model.SessionProjectBinding{
		SessionID: input.SessionID, ProjectID: input.ProjectID, Role: input.Role, Access: input.Access, Status: "pending",
	}}
	if v.Role == "" {
		v.Role = model.SessionBindingAdditional
	}
	if v.Role != model.SessionBindingPrimary && v.Role != model.SessionBindingAdditional {
		return v, invalidSessionTarget("目录角色无效")
	}
	if v.Access == "" {
		v.Access = model.SessionBindingRead
	}
	if v.Access != model.SessionBindingRead && v.Access != model.SessionBindingWrite {
		return v, invalidSessionTarget("目录访问权限无效")
	}
	var p model.Project
	var err error
	if input.ProjectID != "" {
		p, err = project.LookupProject(ctx, a.Execution, input.ProjectID)
		if err != nil {
			return v, err
		}
		v.ProjectName = p.Name
		if input.Directory == "" {
			input.Directory = p.Path
		}
	}
	// Validate membership before running Git or resolving symlinks in a
	// browser-supplied directory. Recheck canonical membership below.
	if input.ProjectID != "" && httpx.BrowserContext(ctx) {
		raw, err := execution.Git(ctx, p.Path, "worktree", "list", "--porcelain", "-z")
		if err != nil {
			return v, err
		}
		found := false
		for _, tree := range project.ParseWorktrees(raw) {
			if !tree.Bare && platform.SameWorkspacePath(tree.Path, input.Directory) {
				input.Directory = tree.Path
				found = true
				break
			}
		}
		if !found {
			return v, invalidSessionTarget("请选择已登记项目的 Worktree")
		}
	}
	v.Directory, err = canonicalDirectory(ctx, input.Directory)
	if err != nil {
		return v, err
	}
	top, gitErr := execution.Git(ctx, v.Directory, "rev-parse", "--show-toplevel")
	if gitErr != nil && input.ProjectID != "" {
		return v, fmt.Errorf("无法验证项目的 Git 工作目录：%w", gitErr)
	}
	isGitRoot := false
	if gitErr == nil {
		top, gitErr = execution.Eval(ctx, strings.TrimSpace(top))
		isGitRoot = gitErr == nil && platform.SameWorkspacePath(top, v.Directory)
	}
	if input.ProjectID != "" {
		if !isGitRoot {
			return v, invalidSessionTarget("请选择该项目实际存在的 Worktree")
		}
		common, err := execution.Git(ctx, v.Directory, "rev-parse", "--path-format=absolute", "--git-common-dir")
		if err != nil {
			return v, err
		}
		common, err = execution.Eval(ctx, strings.TrimSpace(common))
		if err != nil || !platform.SameWorkspacePath(common, p.CommonDir) {
			return v, invalidSessionTarget("工作目录的仓库归属与所选项目不匹配")
		}
		raw, err := execution.Git(ctx, p.Path, "worktree", "list", "--porcelain", "-z")
		if err != nil {
			return v, fmt.Errorf("无法核对登记的 Worktree：%w", err)
		}
		listed := false
		for _, worktree := range project.ParseWorktrees(raw) {
			if !worktree.Bare && platform.SameWorkspacePath(worktree.Path, v.Directory) {
				listed = true
				break
			}
		}
		if !listed {
			return v, invalidSessionTarget("目录已不在项目的 Worktree 列表中")
		}
	}
	if isGitRoot {
		if files {
			if raw, err := execution.Git(ctx, v.Directory, "worktree", "list", "--porcelain", "-z"); err == nil {
				if trees := project.ParseWorktrees(raw); len(trees) > 0 {
					v.MainDirectory = trees[0].Path
				}
			}

			state, err := execution.ReadGitState(ctx, v.Directory)
			if err != nil {
				return v, fmt.Errorf("无法读取 Git 状态：%w", err)
			}
			v.Branch, v.Worktree = state.Branch, &state
			changed, err := project.ReadDirectoryChanges(ctx, v.Directory)
			if err != nil {
				v.Warning = "无法监测 Git 文件状态：" + err.Error()
			} else {
				additions, deletions := project.ReadDirectoryDiffStats(ctx, v.Directory, changed)
				v.Git = &bindingGit{Files: changed, Additions: additions, Deletions: deletions}
			}
		} else {
			branch, err := execution.Git(ctx, v.Directory, "symbolic-ref", "--short", "HEAD")
			if err == nil {
				v.Branch = strings.TrimSpace(branch)
			}
		}
		v.WorktreeID = v.Directory
	} else if files {
		v.Warning = "此目录没有独立 Git 状态。对话期间仅监测普通文件变化。"
	}
	return v, nil
}

func sameOrNested(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	if platform.SameWorkspacePath(a, b) || platform.Within(a, b) || platform.Within(b, a) {
		return true
	}
	// Some local volumes accept multiple case spellings of the same path.
	if !filepath.IsAbs(a) || !filepath.IsAbs(b) {
		return false
	}
	left, leftErr := os.Stat(a)
	right, rightErr := os.Stat(b)
	return leftErr == nil && rightErr == nil && (directoryContainsInode(left, b) || directoryContainsInode(right, a))
}

func directoryContainsInode(ancestor os.FileInfo, directory string) bool {
	for {
		current, err := os.Stat(directory)
		if err == nil && os.SameFile(ancestor, current) {
			return true
		}
		parent := filepath.Dir(directory)
		if parent == directory {
			return false
		}
		directory = parent
	}
}

func validateBindingSet(items []model.SessionProjectBinding) error {
	if len(items) > maxSessionBindings {
		return invalidSessionTarget("对话关联目录数量已达上限")
	}
	for i, item := range items {
		for _, previous := range items[:i] {
			if previous.Role == model.SessionBindingPrimary && item.Role == model.SessionBindingPrimary {
				return invalidSessionTarget("对话只能设置一个主项目目录")
			}
			if sameOrNested(previous.Directory, item.Directory) {
				return invalidSessionTarget("同一对话的关联目录不能重复或互相包含")
			}
		}
	}
	return nil
}

func (a *Service) neutralDirectoryRoot(ctx context.Context) (string, error) {
	root := a.Execution.DataDir
	if a.Execution.Remote != nil {
		root = a.Execution.Remote.Identity.Home
	}
	base, err := canonicalDirectory(ctx, root)
	if err != nil {
		return "", err
	}
	root = platform.JoinWorkspacePath(base, "conversation-directories")
	if a.Execution.Remote != nil {
		root = platform.JoinWorkspacePath(base, ".local", "share", "yolu", "conversation-directories")
	}
	if err := execution.Mkdir(ctx, root, 0700, true); err != nil {
		return "", err
	}
	dir, err := canonicalDirectory(ctx, root)
	if err != nil || !platform.Within(base, dir) || !platform.SameWorkspacePath(dir, root) {
		return "", fmt.Errorf("对话目录根路径已变化")
	}
	return dir, nil
}

func (a *Service) neutralDirectory(ctx context.Context, key string) (string, error) {
	root, err := a.neutralDirectoryRoot(ctx)
	if err != nil {
		return "", fmt.Errorf("无法准备对话目录：%w", err)
	}
	path := platform.JoinWorkspacePath(root, fmt.Sprintf("%x", sha256.Sum256([]byte(key))))
	if err := execution.Mkdir(ctx, path, 0700, true); err != nil {
		return "", fmt.Errorf("无法准备对话目录：%w", err)
	}
	dir, err := canonicalDirectory(ctx, path)
	if err != nil || !platform.SameWorkspacePath(dir, path) {
		return "", fmt.Errorf("对话目录路径已变化")
	}
	return dir, nil
}

func (a *Service) resolveCreation(ctx context.Context, target SessionTarget, key string) (executionContext, error) {
	out := executionContext{bindings: []model.SessionProjectBinding{}}
	if len(target.Bindings) > maxSessionBindings {
		return out, invalidSessionTarget("对话关联目录数量已达上限")
	}
	requested := target.Bindings
	if target.ProjectID != "" || target.Cwd != "" {
		access := target.Access
		if access == "" {
			access = model.SessionBindingWrite
		}
		requested = append([]bindingInput{{
			ProjectID: target.ProjectID, Directory: target.Cwd, Access: access, Role: model.SessionBindingPrimary,
		}}, requested...)
	}
	dirs := []string{}
	for _, input := range requested {
		v, err := a.inspectBinding(ctx, input, false)
		if err != nil {
			return out, err
		}
		if v.Role == model.SessionBindingPrimary {
			out.plan.Cwd = v.Directory
		} else {
			dirs = append(dirs, v.Directory)
		}
		out.bindings = append(out.bindings, v.SessionProjectBinding)
	}
	if err := validateBindingSet(out.bindings); err != nil {
		return out, err
	}
	if out.plan.Cwd == "" {
		var err error
		out.plan.Cwd, err = a.neutralDirectory(ctx, "request:"+key)
		if err != nil {
			return out, err
		}
	}
	out.plan.AdditionalDirectories = dirs
	out.plan.Bindings = out.bindings
	out.plan.ManagedBindings = true
	out.plan.Title = "Codex"
	if model.IsACPProvider(model.NormalizeProvider(target.Provider)) || model.IsPiProvider(target.Provider) {
		out.plan.Title = model.ProviderName(target.Provider)
	}
	return out, nil
}

// savedSessionPlan revalidates every grant on every run. The provider's original
// cwd is metadata and may lag an explicit context switch until the next turn.
func (a *Service) savedSessionPlan(ctx context.Context, record model.Session) (model.LaunchPlan, error) {
	plan := model.LaunchPlan{Cwd: record.Cwd, AdditionalDirectories: []string{}, Permission: record.Permission, NitraAssistant: record.NitraAssistant}
	var err error
	plan.ManagedBindings, err = a.Execution.Store.SessionBindingsManaged(record.ID)
	if err != nil {
		return plan, err
	}
	if !plan.ManagedBindings {
		plan.Cwd, err = canonicalDirectory(ctx, record.Cwd)
		if err != nil {
			return plan, err
		}
		for _, path := range record.AdditionalDirectories {
			dir, err := canonicalDirectory(ctx, path)
			if err != nil {
				return plan, err
			}
			plan.AdditionalDirectories = append(plan.AdditionalDirectories, dir)
		}
		return plan, nil
	}
	plan.Bindings, err = a.Execution.Store.SessionBindings(record.ID)
	if err != nil {
		return plan, err
	}
	if err := validateBindingSet(plan.Bindings); err != nil {
		return plan, err
	}
	plan.Cwd = ""
	for _, binding := range plan.Bindings {
		if _, err := a.validateStoredBinding(ctx, binding, false); err != nil {
			return plan, err
		}
		if binding.Role == model.SessionBindingPrimary {
			plan.Cwd = binding.Directory
		} else {
			plan.AdditionalDirectories = append(plan.AdditionalDirectories, binding.Directory)
		}
	}
	if plan.Cwd == "" {
		root, rootErr := a.neutralDirectoryRoot(ctx)
		if rootErr != nil {
			return plan, rootErr
		}
		if stored, readErr := canonicalDirectory(ctx, record.Cwd); readErr == nil && platform.Within(root, stored) {
			plan.Cwd = stored
		} else {
			plan.Cwd, err = a.neutralDirectory(ctx, "session:"+record.ID)
		}
	}
	return plan, err
}

func (a *Service) validateStoredBinding(ctx context.Context, binding model.SessionProjectBinding, files bool) (bindingView, error) {
	v, err := a.inspectBinding(ctx, bindingInput{SessionID: binding.SessionID, ProjectID: binding.ProjectID, Directory: binding.Directory, Access: binding.Access, Role: binding.Role}, files)
	if err == nil && !platform.SameWorkspacePath(binding.Directory, v.Directory) {
		err = fmt.Errorf("工作目录的实际路径已变化，请重新关联：%s", binding.Directory)
	}
	return v, err
}

// BindingDirectory gives host integrations the current canonical directory for
// a binding only after checking the persisted path and repository identity.
func (a *Service) BindingDirectory(ctx context.Context, id, bindingID string) (string, error) {
	ctx = execution.WithClient(ctx, a.Execution.Remote)
	b, err := a.lookupBinding(id, bindingID)
	if err != nil {
		return "", err
	}
	v, err := a.validateStoredBinding(ctx, b, false)
	return v.Directory, err
}

func (a *Service) lookupBinding(id, bindingID string) (model.SessionProjectBinding, error) {
	bindings, err := a.Execution.Store.SessionBindings(id)
	if err != nil {
		return model.SessionProjectBinding{}, err
	}
	for _, b := range bindings {
		if b.ID == bindingID {
			return b, nil
		}
	}
	return model.SessionProjectBinding{}, sql.ErrNoRows
}

func bindingFailure(err error) error {
	status := 409
	var invalid invalidSessionTarget
	if errors.Is(err, sql.ErrNoRows) {
		status = 404
	} else if errors.As(err, &invalid) {
		status = 400
	}
	return conversationFailure(status, "", err.Error())
}

func writeBindingError(w http.ResponseWriter, err error) {
	writeConversationError(w, bindingFailure(err))
}

func (a *Service) InspectBindingHandler(w http.ResponseWriter, r *http.Request) {
	var input bindingInput
	if !httpx.Decode(w, r, &input) {
		return
	}
	ctx := execution.WithClient(r.Context(), a.Execution.Remote)
	if httpx.IsBrowser(r) && input.ProjectID == "" {
		httpx.WriteError(w, 403, "请使用已登记的项目")
		return
	}
	v, err := a.inspectBinding(ctx, input, !httpx.IsBrowser(r) && r.URL.Query().Get("include_files") != "false")
	if err != nil {
		writeBindingError(w, err)
		return
	}
	httpx.WriteJSON(w, 200, v)
}

func (a *Service) SessionBindingsHandler(w http.ResponseWriter, r *http.Request) {
	record, ok := a.requestSession(w, r)
	if ok {
		a.writeSessionBindings(w, r, record)
	}
}

func (a *Service) writeSessionBindings(w http.ResponseWriter, r *http.Request, record model.Session) {
	ctx := execution.WithClient(r.Context(), a.Execution.Remote)
	managed, err := a.Execution.Store.SessionBindingsManaged(record.ID)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	bindings, err := a.Execution.Store.SessionBindings(record.ID)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	cwd := record.Cwd
	items := make([]bindingView, 0, len(bindings))
	for _, binding := range bindings {
		v, err := a.validateStoredBinding(ctx, binding, true)
		v.ID, v.CreatedAt, v.UpdatedAt = binding.ID, binding.CreatedAt, binding.UpdatedAt
		v.Status = "pending"
		if err != nil {
			v.Directory, v.Status, v.Error = binding.Directory, "error", err.Error()
		} else {
			if binding.Branch != "" && binding.Branch != v.Branch {
				v.Warning = "当前分支已从 " + binding.Branch + " 变化。"
			}
			a.decorateBindingRuntime(ctx, record, &v)
		}
		if v.Role == model.SessionBindingPrimary {
			cwd = v.Directory
		}
		items = append(items, v)
	}
	previews, err := a.Execution.Store.RepoPreviews(ctx, record.ID)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	for _, p := range previews {
		if platform.SameWorkspacePath(cwd, p.Directory) {
			continue
		}
		v, err := a.inspectBinding(ctx, bindingInput{SessionID: record.ID, Directory: p.Directory}, true)
		if err != nil || v.Directory != p.Directory || v.WorktreeID == "" {
			continue
		}
		v.ID, v.Automatic, v.Status, v.Access = p.ID, true, "ready", ""
		items = append(items, v)
	}
	httpx.WriteJSON(w, 200, map[string]any{
		"bindings": items, "cwd": cwd, "capabilities": a.providerCapabilities(record.Provider),
		"native_resume_requires_confirmation": managed,
	})
}

type BindingChange struct {
	apitypes.DirectoryBindingInput
	ProjectIDs []string `json:"project_ids"`
}

func (a *Service) MutateBindingHandler(w http.ResponseWriter, r *http.Request) {
	deleting := r.Method == http.MethodDelete
	var change BindingChange
	if !deleting && !httpx.Decode(w, r, &change) {
		return
	}
	record, err := a.ChangeDirectoryBinding(r.Context(), r.PathValue("session"), r.PathValue("binding"), deleting, change)
	if err != nil {
		writeConversationError(w, err)
		return
	}
	a.writeSessionBindings(w, r, record)
}

// ChangeDirectoryBinding serializes saved directory intent with turn admission
// and native terminal controls. Effective access remains owned by the driver.
func (a *Service) ChangeDirectoryBinding(ctx context.Context, id, bindingID string, deleting bool, change BindingChange) (model.Session, error) {
	if a.Execution.ReadOnlySessions {
		return model.Session{}, conversationFailure(http.StatusMethodNotAllowed, "", "当前为只读对话模式")
	}
	release := a.lockSessionControl(id)
	defer release()
	record, err := a.resolveSession(ctx, id)
	if err != nil {
		return record, err
	}
	if record.Provider == model.ProviderCodexCloud {
		return record, conversationFailure(409, "", "云端目录由 Codex Cloud 环境管理")
	}
	if err := a.checkBindingMutation(ctx, record); err != nil {
		return record, bindingFailure(err)
	}
	if deleting {
		if strings.HasPrefix(bindingID, "auto-") {
			return record, a.Execution.Store.DeleteRepoPreview(ctx, id, bindingID)
		}
		if _, err := a.lookupBinding(id, bindingID); err != nil {
			return record, bindingFailure(err)
		}
		return record, a.Execution.Store.DeleteSessionBinding(id, bindingID)
	}
	if bindingID == "" && change.ProjectIDs != nil {
		if err := a.bindProjectReferences(ctx, record, change.ProjectIDs); err != nil {
			return record, bindingFailure(err)
		}
		return record, nil
	}
	input := change.DirectoryBindingInput
	bindings, err := a.Execution.Store.SessionBindings(id)
	if err != nil {
		return record, conversationStorageFailure(err)
	}
	managed, err := a.Execution.Store.SessionBindingsManaged(id)
	if err != nil {
		return record, conversationStorageFailure(err)
	}
	var old model.SessionProjectBinding
	if bindingID != "" {
		for _, binding := range bindings {
			if binding.ID == bindingID {
				old = binding
				break
			}
		}
		if old.ID == "" {
			return record, bindingFailure(sql.ErrNoRows)
		}
		if input.ProjectID == "" {
			input.ProjectID = old.ProjectID
		}
		if input.Directory == "" {
			input.Directory = old.Directory
		}
		if input.Role == "" {
			input.Role = old.Role
		}
		if input.Access == "" {
			input.Access = old.Access
		}
	}
	ctx = execution.WithClient(ctx, a.Execution.Remote)
	input.SessionID = id
	v, err := a.inspectBinding(ctx, input, false)
	if err == nil && !managed && v.Role != model.SessionBindingPrimary {
		if path, readErr := canonicalDirectory(ctx, record.Cwd); readErr == nil {
			if platform.SameWorkspacePath(v.Directory, path) {
				v.Role = model.SessionBindingPrimary
			} else {
				previous := model.SessionProjectBinding{SessionID: id, Directory: path, Role: model.SessionBindingPrimary, Access: model.SessionBindingRead}
				bindings = append(bindings, previous)
			}
		}
	}
	if err == nil {
		v.ID = bindingID
		next := []model.SessionProjectBinding{v.SessionProjectBinding}
		for _, b := range bindings {
			if b.ID != bindingID {
				if v.Role == model.SessionBindingPrimary {
					b.Role = model.SessionBindingAdditional
				}
				next = append(next, b)
			}
		}
		err = validateBindingSet(next)
	}
	if err != nil {
		return record, bindingFailure(err)
	}
	releaseCheckout, err := a.Execution.Directories.UseDirectories(v.Directory)
	if err != nil {
		return record, conversationFailure(409, "directory_changing", err.Error())
	}
	defer releaseCheckout()
	if !managed {
		err = a.Execution.Store.InsertSessionBindings(id, append(bindings, v.SessionProjectBinding))
	} else {
		_, err = a.Execution.Store.BindSessionDirectory(v.SessionProjectBinding)
	}
	if err != nil {
		return record, bindingFailure(err)
	}
	return record, nil
}

// bindProjectReferences appends read-only grants together. An existing
// project checkout or canonical directory already satisfies the reference.
func (a *Service) bindProjectReferences(ctx context.Context, record model.Session, ids []string) error {
	if len(ids) > maxSessionBindings {
		return invalidSessionTarget("对话关联目录数量已达上限")
	}
	ctx = execution.WithClient(ctx, a.Execution.Remote)
	bindings, err := a.Execution.Store.SessionBindings(record.ID)
	if err != nil {
		return err
	}
	managed, err := a.Execution.Store.SessionBindingsManaged(record.ID)
	if err != nil {
		return err
	}
	var existing, additions []model.SessionProjectBinding
	if !managed {
		paths := append([]string{record.Cwd}, record.AdditionalDirectories...)
		for i, path := range paths {
			directory, err := canonicalDirectory(ctx, path)
			if err != nil {
				return err
			}
			role := model.SessionBindingAdditional
			if i == 0 {
				role = model.SessionBindingPrimary
			}
			if !hasProjectReference(existing, "", directory) {
				existing = append(existing, model.SessionProjectBinding{Directory: directory, Role: role, Access: model.SessionBindingRead})
			}
		}
	}
	bindings = append(bindings, existing...)
	for _, id := range ids {
		if id == "" {
			return invalidSessionTarget("请选择项目")
		}
		if hasProjectReference(bindings, id, "") {
			continue
		}
		v, err := a.inspectBinding(ctx, bindingInput{SessionID: record.ID, ProjectID: id}, false)
		if err != nil {
			return err
		}
		if hasProjectReference(bindings, "", v.Directory) {
			continue
		}
		bindings = append(bindings, v.SessionProjectBinding)
		additions = append(additions, v.SessionProjectBinding)
	}
	if len(additions) == 0 {
		return nil
	}
	if err := validateBindingSet(bindings); err != nil {
		return err
	}
	paths := make([]string, len(additions))
	for i, addition := range additions {
		paths[i] = addition.Directory
	}
	release, err := a.Execution.Directories.UseDirectories(paths...)
	if err != nil {
		return err
	}
	defer release()
	return a.Execution.Store.InsertSessionBindings(record.ID, append(existing, additions...))
}

func hasProjectReference(bindings []model.SessionProjectBinding, projectID, directory string) bool {
	for _, binding := range bindings {
		if projectID != "" && binding.ProjectID == projectID || directory != "" && platform.SameWorkspacePath(binding.Directory, directory) {
			return true
		}
	}
	return false
}

func (a *Service) checkBindingMutation(ctx context.Context, record model.Session) error {
	if a.ChatBusy(record.ID) || a.BridgeFor(record.ID) != nil {
		return fmt.Errorf("请先结束当前 Agent 运行或终端会话，再更新关联目录")
	}
	if model.NormalizeProvider(record.Provider) == model.ProviderCodex {
		if err := a.AppTerminalConflict(record.ID, record.Cwd); err != nil {
			return err
		}
		if activity, ok := a.externalActivity(ctx, record.ID); ok && (activity.Status == "running" || activity.Status == "waiting") {
			return fmt.Errorf("请先结束原生 Codex 运行，再更新关联目录")
		}
	}
	return nil
}

func (a *Service) BindingDiffHandler(w http.ResponseWriter, r *http.Request) {
	ctx := execution.WithClient(r.Context(), a.Execution.Remote)
	id, binding := r.PathValue("session"), r.PathValue("binding")
	var directory string
	var err error
	if strings.HasPrefix(binding, "auto-") {
		directory, err = a.previewDirectory(ctx, id, binding, "")
	} else {
		directory, err = a.BindingDirectory(ctx, id, binding)
	}
	if err != nil {
		writeBindingError(w, err)
		return
	}
	file := r.URL.Query().Get("file")
	if file == "" {
		file = r.URL.Query().Get("path")
	}
	result, err := project.ReadDirectoryDiff(ctx, directory, file, r.URL.Query().Get("mode"))
	if err != nil {
		writeBindingError(w, err)
		return
	}
	httpx.WriteJSON(w, 200, result)
}

func validateProviderBindings(provider string, plan model.LaunchPlan) error {
	if (model.IsACPProvider(model.NormalizeProvider(provider)) || model.IsPiProvider(provider)) && plan.ManagedBindings {
		for _, b := range plan.Bindings {
			if b.Role == model.SessionBindingPrimary && b.Access == model.SessionBindingRead {
				return fmt.Errorf("%s 无法强制只读工作目录。请选择 Codex，或明确允许修改主目录。", model.ProviderName(provider))
			}
		}
	}
	return nil
}
