package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"time"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/platform"
	"github.com/nite0x/nitra/internal/project"
	"github.com/nite0x/nitra/internal/task"
)

type taskWorktreeInput struct {
	RequestID string `json:"request_id"`
	ProjectID string `json:"project_id"`
	Slug      string `json:"slug,omitempty"`
	Mode      string `json:"mode,omitempty"`
	Branch    string `json:"branch,omitempty"`
	Source    string `json:"source,omitempty"`
}

func (a *App) prepareTaskWorktreeHandler(w http.ResponseWriter, r *http.Request) {
	var input taskWorktreeInput
	if !httpx.Decode(w, r, &input) {
		return
	}
	result, created, err := a.prepareTaskWorktree(r.Context(), r.PathValue("id"), input)
	if err != nil {
		writeTaskExecutionError(w, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	httpx.WriteJSON(w, status, result)
}

func (a *App) prepareTaskWorktree(ctx context.Context, taskID string, input taskWorktreeInput) (task.WorktreeReference, bool, error) {
	owner, release, err := a.taskExecution.beginOperation()
	if err != nil {
		return task.WorktreeReference{}, false, err
	}
	defer release()
	if input.Mode == "" {
		input.Mode = "new"
	}
	if input.RequestID == "" || len(input.RequestID) > 100 || input.ProjectID == "" {
		return task.WorktreeReference{}, false, &task.Error{Status: 400, Message: "provide project and worktree request ID"}
	}
	if input.Slug == "" {
		sum := sha256.Sum256([]byte(taskID + ":" + input.RequestID))
		input.Slug = "task-" + hex.EncodeToString(sum[:8])
	}
	p, err := a.Projects.RegisteredProject(ctx, input.ProjectID)
	if err != nil {
		return task.WorktreeReference{}, false, err
	}
	if !execution.ValidSlug.MatchString(input.Slug) {
		return task.WorktreeReference{}, false, &task.Error{Status: 400, Message: "invalid worktree slug"}
	}
	encoded, _ := json.Marshal(input)
	sum := sha256.Sum256(encoded)
	target := platform.JoinWorkspacePath(a.Execution.Root, input.Slug, p.Folder)
	receipt, created, err := a.Tasks.ReserveWorktreePreparation(ctx, task.WorktreePreparation{TaskID: taskID, RequestID: input.RequestID,
		ProjectID: input.ProjectID, Fingerprint: hex.EncodeToString(sum[:]), Path: target})
	if err != nil {
		return task.WorktreeReference{}, false, err
	}
	result := task.WorktreeReference{ProjectID: input.ProjectID, Path: receipt.Path, Mode: "dedicated"}
	if !created {
		if receipt.Status == "prepared" {
			return result, false, nil
		}
		return task.WorktreeReference{}, false, &task.Error{Status: 409, Message: "worktree creation is in progress or uncertain; inspect project worktrees and link the existing result before retrying"}
	}
	// A canceled browser request must not erase the durable result of Git.
	operation, cancel := context.WithTimeout(owner, 90*time.Second)
	defer cancel()
	operation = execution.WithClient(operation, a.Execution.Remote)
	createdWorktree, err := a.Projects.CreateProjectWorktree(operation, input.ProjectID, project.CreateWorktree{Slug: input.Slug, Mode: input.Mode, Branch: input.Branch, Source: input.Source})
	if err == nil {
		result.Path = createdWorktree["path"]
		err = a.Tasks.LinkWorktree(operation, taskID, result)
	}
	if err != nil {
		receipt, end := context.WithTimeout(context.Background(), 5*time.Second)
		_ = a.Tasks.FinishWorktreePreparation(receipt, taskID, input.RequestID, "uncertain", err.Error())
		end()
		return task.WorktreeReference{}, false, err
	}
	receiptContext, finishReceipt := context.WithTimeout(context.Background(), 5*time.Second)
	defer finishReceipt()
	if err := a.Tasks.FinishWorktreePreparation(receiptContext, taskID, input.RequestID, "prepared", ""); err != nil {
		return task.WorktreeReference{}, false, err
	}
	return result, true, nil
}
