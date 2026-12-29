package app

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/nite0x/nitra/internal/agy"
	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/cursor"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/opencode"
	"github.com/nite0x/nitra/internal/pi"
	"github.com/nite0x/nitra/internal/platform"
	"github.com/nite0x/nitra/internal/project"
	"github.com/nite0x/nitra/internal/session"
)

// Never connect an offline environment or fall back to a local project with
// the same name. Environment-local stores own provider receipts and sessions.
func (a *App) delegationTarget(id string) (*App, error) {
	if id == "local" {
		return a, nil
	}
	if h := a.environments; id != "" && h != nil {
		h.mu.Lock()
		defer h.mu.Unlock()
		if target := h.apps[id]; target != nil && target.Execution.Remote != nil {
			select {
			case <-target.Execution.Remote.Done():
			default:
				return target, nil
			}
		}
	}
	return nil, errors.New("ENVIRONMENT_UNAVAILABLE: 请选择已连接的执行环境")
}

type delegationAgent struct {
	Provider  string `json:"provider"`
	Available bool   `json:"available"`
	ReadOnly  bool   `json:"read_only"`
	Resume    bool   `json:"resume"`
	Reason    string `json:"reason,omitempty"`
}

// Discovery is deliberately passive: provider login and model validation
// happen at ordinary session startup, never by creating a probe conversation.
func (a *App) delegationAgent(ctx context.Context, provider string) delegationAgent {
	agent := delegationAgent{Provider: provider, ReadOnly: model.CapabilitiesForProvider(provider).EnforceReadOnlyDirectories, Resume: true}
	var path string
	switch {
	case a.Execution.ReadOnlySessions:
		agent.Reason = "当前环境禁止启动对话"
	case a.Execution.Remote != nil:
		if provider != model.ProviderCodex {
			agent.Reason = "远程环境不支持此引擎"
			break
		}
		check, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		if err := a.Execution.Remote.Call(check, execution.Request{Op: "codex-executable"}, &path); err != nil {
			agent.Reason = err.Error()
		}
	case provider == model.ProviderCodex:
		cmd := codex.Command(ctx, "app-server", "daemon", "version")
		if cmd.Err == nil {
			path = cmd.Path
		}
	case provider == model.ProviderAgy:
		path, _ = agy.ResolveBinary()
	case provider == model.ProviderCursor:
		path, _ = cursor.ResolveBinary()
	case provider == model.ProviderOpenCode:
		path, _ = opencode.ResolveBinary()
	case provider == model.ProviderPi:
		path, _ = pi.ResolveBinary()
		if path != "" {
			agent.Reason = "Pi 在审批模式下不能编辑，也无法强制目录隔离"
		}
	}
	if path == "" && agent.Reason == "" {
		agent.Reason = "找不到引擎可执行文件"
	}
	agent.Available = agent.Reason == ""
	return agent
}

func (a *App) DelegationAgents(ctx context.Context, environmentID string) (any, error) {
	target, err := a.delegationTarget(environmentID)
	if err != nil {
		return nil, err
	}
	var agents []delegationAgent
	for _, p := range model.DispatchProviders() {
		agents = append(agents, target.delegationAgent(ctx, p))
	}
	return map[string]any{"agents": agents}, nil
}

func (a *App) ResolveDelegation(ctx context.Context, d *assistant.DispatchState, mode string) error {
	target, err := a.delegationTarget(d.EnvironmentID)
	if err != nil {
		return err
	}
	if mode != "investigate" && mode != "edit" {
		return errors.New("PERMISSION_DENIED: 未知委派权限")
	}
	if d.Provider == "" || !model.SupportedProvider(d.Provider) {
		return errors.New("AGENT_UNAVAILABLE: 请指定可用引擎")
	}
	agent := target.delegationAgent(ctx, d.Provider)
	if mode == "investigate" && !agent.ReadOnly {
		return errors.New("READ_ONLY_UNSUPPORTED: 此引擎无法强制只读，请选择支持只读的引擎")
	}
	if !agent.Available {
		return fmt.Errorf("AGENT_UNAVAILABLE: %s", agent.Reason)
	}
	ctx = execution.WithClient(ctx, target.Execution.Remote)
	p, err := project.LookupProject(ctx, target.Execution, d.ProjectID)
	if err != nil {
		return fmt.Errorf("PROJECT_UNAVAILABLE: %w", err)
	}
	raw, err := execution.Git(ctx, p.Path, "worktree", "list", "--porcelain", "-z")
	if err != nil {
		return err
	}
	var trees []model.Worktree
	for _, wt := range project.ParseWorktrees(raw) {
		if wt.Bare || wt.Prunable || (d.WorktreeID != "" && wt.Path != d.WorktreeID) {
			continue
		}
		if _, err := execution.Stat(ctx, wt.Path, true); err == nil {
			trees = append(trees, wt)
		}
	}
	if len(trees) != 1 {
		return errors.New("WORKTREE_REQUIRED: 请从项目中选择唯一有效的工作树")
	}
	// Do not resolve arbitrary model paths. Recheck only a Git-listed
	// checkout, including its canonical path and repository identity.
	wt, err := project.SelectWorktree(ctx, p, trees[0].Path)
	if err != nil || !platform.SameWorkspacePath(wt.Path, trees[0].Path) {
		return errors.New("WORKTREE_REQUIRED: 工作树已被替换或不再属于该项目")
	}
	if d.Automatic && mode == "edit" && !d.Isolate && (wt.Operation != "" || len(wt.Conflicts) != 0) {
		return errors.New("TARGET_BUSY: 请先完成当前 Git 操作或处理冲突")
	}
	if d.Directory != "" && (d.Directory != wt.Path || d.Branch != wt.Branch) {
		return errors.New("TARGET_CHANGED: 工作树或分支已变化，请重新选择")
	}
	d.WorktreeID, d.Directory, d.Branch, d.ProjectName = wt.Path, wt.Path, wt.Branch, p.Name
	if d.SessionID != "" {
		record, err := target.Execution.Store.Session(d.SessionID)
		if err != nil || record.Archived || record.NitraAssistant || model.NormalizeProvider(record.Provider) != d.Provider || !platform.SameWorkspacePath(record.Cwd, d.Directory) {
			return errors.New("SESSION_MISSING: 原对话已变化或不可用")
		}
		if target.Sessions.ChatBusy(d.SessionID) {
			return errors.New("TARGET_BUSY: 原对话仍在执行")
		}
	}
	return nil
}

func delegatedContext(ctx context.Context, d assistant.DispatchState, mode string) (context.Context, string) {
	access := model.SessionBindingRead
	if mode == "edit" {
		access = model.SessionBindingWrite
	}
	scope := session.DelegationScope{Automatic: d.Automatic, Provider: d.Provider, ProjectID: d.ProjectID, Directory: d.Directory, Branch: d.Branch, Access: access}
	switch d.PreviousMode {
	case "edit":
		scope.PreviousAccess = model.SessionBindingWrite
	case "investigate":
		scope.PreviousAccess = model.SessionBindingRead
	}
	return session.WithDelegation(ctx, scope), access
}

func (a *App) CreateDelegation(ctx context.Context, d assistant.DispatchState, instruction, mode, requestID string) (string, error) {
	if err := a.ResolveDelegation(ctx, &d, mode); err != nil {
		return "", err
	}
	target, err := a.delegationTarget(d.EnvironmentID)
	if err != nil {
		return "", err
	}
	ctx, access := delegatedContext(ctx, d, mode)
	result, err := target.Sessions.CreateSession(ctx, session.CreateSessionInput{
		Text: instruction, Images: dispatchImages(d), Project: d.ProjectID, Cwd: d.Directory, Provider: d.Provider, RequestID: requestID,
		Access: access,
	})
	return result.SessionID, err
}

func (a *App) StartDelegation(ctx context.Context, d assistant.DispatchState, instruction, mode, requestID string) (session.ChatState, error) {
	if err := a.ResolveDelegation(ctx, &d, mode); err != nil {
		return session.ChatState{}, err
	}
	target, err := a.delegationTarget(d.EnvironmentID)
	if err != nil {
		return session.ChatState{}, err
	}
	ctx, _ = delegatedContext(ctx, d, mode)
	state, _, err := target.Sessions.StartTurn(ctx, d.SessionID, session.StartTurnInput{
		Text: instruction, Images: dispatchImages(d), RequestID: requestID,
	})
	return state, err
}
