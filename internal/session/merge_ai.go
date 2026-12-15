package session

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/nite0x/nitra/internal/agentprompt"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/platform"
)

// The directory has already been validated against the registered repository.
func mergeConflictPrompt(ctx context.Context, directory, mergeHead string) (string, error) {
	state, err := execution.ReadGitState(ctx, directory)
	if err != nil {
		return "", err
	}
	if state.Operation != "merge" || mergeHead == "" || state.MergeHead != mergeHead {
		return "", fmt.Errorf("合并状态已变化，请刷新后重新打开 AI")
	}
	return fmt.Sprintf(agentprompt.Merge, directory, state.Branch, state.Head, state.MergeHead, strings.Join(state.Conflicts, "\n")), nil
}

// MergeAIHandler keeps terminal assistance available when in-app runs are disabled.
func (a *Service) MergeAIHandler(w http.ResponseWriter, r *http.Request) {
	if !a.Execution.ReadOnlySessions {
		httpx.WriteError(w, 409, "请在对话中启动合并处理")
		return
	}
	var input struct {
		ProjectID string `json:"project_id"`
		Cwd       string `json:"cwd"`
		MergeHead string `json:"merge_head"`
		RequestID string `json:"request_id"`
	}
	if !httpx.Decode(w, r, &input) {
		return
	}
	if input.ProjectID == "" || input.Cwd == "" || input.MergeHead == "" || input.RequestID == "" || len(input.RequestID) > 80 {
		httpx.WriteError(w, 400, "请选择有待处理合并的项目目录并提供启动标识")
		return
	}
	key := "merge-terminal:" + input.RequestID
	release := a.lockControl(key)
	defer release()
	fingerprint := fmt.Sprintf("%x", sha256.Sum256([]byte(input.ProjectID+"\x00"+input.Cwd+"\x00"+input.MergeHead)))
	id, err := a.createdSessionID(r.Context(), key, fingerprint)
	if err == nil && id == "launched" {
		httpx.WriteJSON(w, 200, map[string]string{"message": "已打开合并处理终端"})
		return
	}
	if errors.Is(err, errCreationMismatch) || errors.Is(err, errCreationUncertain) {
		httpx.WriteError(w, 409, err.Error())
		return
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		httpx.DbError(w, err)
		return
	}
	ctx := execution.WithClient(r.Context(), a.Execution.Remote)
	binding, err := a.inspectBinding(ctx, bindingInput{ProjectID: input.ProjectID, Directory: input.Cwd, Access: model.SessionBindingWrite}, false)
	if err != nil {
		writeBindingError(w, err)
		return
	}
	prompt, err := mergeConflictPrompt(ctx, binding.Directory, input.MergeHead)
	if err != nil {
		writeBindingError(w, err)
		return
	}
	if err := a.Execution.Store.ReserveCreation(r.Context(), key, fingerprint); err != nil {
		httpx.DbError(w, err)
		return
	}
	plan := model.LaunchPlan{Title: "Codex · 合并冲突", Cwd: binding.Directory, Args: []string{"--cd", binding.Directory, prompt}}
	plan.Command = platform.DisplayCommand("codex", plan.Args, platform.NativeWindows() && a.Execution.Remote == nil)
	if err := a.Execution.LaunchSimpleTerminal(plan); err != nil {
		httpx.WriteJSON(w, 503, map[string]string{"error": err.Error(), "command": plan.Command})
		return
	}
	if err := a.Execution.Store.CompleteCreation(context.WithoutCancel(r.Context()), key, "launched"); err != nil {
		httpx.DbError(w, err)
		return
	}
	httpx.WriteJSON(w, 200, map[string]string{"message": "已在所选工作目录打开合并处理终端"})
}
