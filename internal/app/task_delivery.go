package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/issue"
	"github.com/nite0x/nitra/internal/task"
)

type taskDeliveryInput struct {
	RequestID   string   `json:"request_id,omitempty"`
	IssueIDs    []string `json:"issue_ids"`
	Summary     string   `json:"summary"`
	Status      string   `json:"status,omitempty"`
	Confirmed   bool     `json:"confirmed,omitempty"`
	PreviewHash string   `json:"preview_hash,omitempty"`
}

type taskDeliveryPreview struct {
	IssueID string `json:"issue_id"`
	Comment string `json:"comment"`
	Status  string `json:"status,omitempty"`
}

type taskDeliveryPreviewResult struct {
	Deliveries []taskDeliveryPreview `json:"deliveries"`
	Hash       string                `json:"hash"`
}

type taskTransitionOption struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func taskTransitionOptions(metadata map[string]any) []taskTransitionOption {
	options := []taskTransitionOption{}
	raw, err := json.Marshal(metadata["transition_options"])
	if err != nil || len(raw) > 100000 || json.Unmarshal(raw, &options) != nil || len(options) > 200 {
		return []taskTransitionOption{}
	}
	valid := options[:0]
	for _, option := range options {
		if option.ID != "" && len(option.ID) <= 200 && option.Name != "" && len(option.Name) <= 500 {
			valid = append(valid, option)
		}
	}
	return valid
}

func (a *App) previewTaskDeliveryHandler(w http.ResponseWriter, r *http.Request) {
	var input taskDeliveryInput
	if !httpx.Decode(w, r, &input) {
		return
	}
	result, err := a.previewTaskDelivery(r.Context(), r.PathValue("id"), input)
	if err != nil {
		writeTaskExecutionError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, result)
}

func (a *App) taskDeliveryCapabilitiesHandler(w http.ResponseWriter, r *http.Request) {
	context, err := a.Tasks.Context(r.Context(), r.PathValue("id"))
	if err != nil {
		writeTaskExecutionError(w, err)
		return
	}
	type capability struct {
		IssueID      string                 `json:"issue_id"`
		Capabilities []string               `json:"capabilities"`
		Transitions  []taskTransitionOption `json:"transitions"`
		Error        string                 `json:"error,omitempty"`
	}
	result := []capability{}
	for _, ref := range context.Issues {
		capabilities, err := a.Issues.DeliveryCapabilities(r.Context(), ref.IssueID)
		entry := capability{IssueID: ref.IssueID, Capabilities: capabilities}
		entry.Transitions = []taskTransitionOption{}
		if err != nil {
			entry.Capabilities = []string{}
			entry.Error = err.Error()
		} else if slices.Contains(capabilities, issue.Transition) {
			if cached, err := a.Issues.Get(r.Context(), ref.IssueID); err == nil {
				entry.Transitions = taskTransitionOptions(cached.Metadata)
			}
		}
		result = append(result, entry)
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"issues": result})
}

func (a *App) previewTaskDelivery(ctx context.Context, taskID string, input taskDeliveryInput) (taskDeliveryPreviewResult, error) {
	context, err := a.Tasks.Context(ctx, taskID)
	if err != nil {
		return taskDeliveryPreviewResult{}, err
	}
	if context.Task.Status != "completed" {
		return taskDeliveryPreviewResult{}, &task.Error{Status: 409, Message: "accept the task before delivering its results"}
	}
	if len(input.IssueIDs) == 0 || len(input.IssueIDs) > 50 || len(input.Summary) > 30000 || len(input.Status) > 200 {
		return taskDeliveryPreviewResult{}, &task.Error{Status: 400, Message: "select linked issues and a summary of at most 30000 bytes"}
	}
	linked := map[string]bool{}
	for _, ref := range context.Issues {
		linked[ref.IssueID] = true
	}
	seen := map[string]bool{}
	result := taskDeliveryPreviewResult{Deliveries: []taskDeliveryPreview{}}
	comment := "## Nitra task: " + context.Task.Title + "\n\n" + strings.TrimSpace(input.Summary)
	if strings.TrimSpace(input.Summary) == "" {
		comment = "## Nitra task: " + context.Task.Title + "\n\n" + context.Task.Objective
	}
	for _, artifact := range context.Artifacts {
		if artifact.Kind == "commit" || artifact.Kind == "pull_request" {
			comment += "\n\n- " + artifact.Title + ": " + artifact.URI
		}
	}
	if len(comment) > 50000 {
		return taskDeliveryPreviewResult{}, &task.Error{Status: 400, Message: "delivery summary and artifact references are too long"}
	}
	for _, id := range input.IssueIDs {
		if !linked[id] || seen[id] {
			return taskDeliveryPreviewResult{}, &task.Error{Status: 400, Message: "select each linked issue once"}
		}
		seen[id] = true
		capabilities, err := a.Issues.DeliveryCapabilities(ctx, id)
		if err != nil {
			return taskDeliveryPreviewResult{}, err
		}
		if !slices.Contains(capabilities, issue.CommentsWrite) || input.Status != "" && !slices.Contains(capabilities, issue.Transition) {
			return taskDeliveryPreviewResult{}, &task.Error{Status: 403, Message: "the issue connection does not authorize the selected remote write"}
		}
		if input.Status != "" {
			cached, err := a.Issues.Get(ctx, id)
			if err != nil {
				return taskDeliveryPreviewResult{}, err
			}
			options := taskTransitionOptions(cached.Metadata)
			if len(options) > 0 && !slices.ContainsFunc(options, func(option taskTransitionOption) bool { return option.ID == input.Status }) {
				return taskDeliveryPreviewResult{}, &task.Error{Status: 400, Message: "the selected issue state is unavailable for one of the delivery targets"}
			}
		}
		result.Deliveries = append(result.Deliveries, taskDeliveryPreview{IssueID: id, Comment: comment, Status: input.Status})
	}
	encoded, _ := json.Marshal(struct {
		TaskID   string                `json:"task_id"`
		Revision int                   `json:"revision"`
		Entries  []taskDeliveryPreview `json:"entries"`
	}{taskID, context.Task.Revision, result.Deliveries})
	sum := sha256.Sum256(encoded)
	result.Hash = hex.EncodeToString(sum[:])
	return result, nil
}

func (a *App) deliverTaskHandler(w http.ResponseWriter, r *http.Request) {
	var input taskDeliveryInput
	if !httpx.Decode(w, r, &input) {
		return
	}
	if !input.Confirmed || input.RequestID == "" || len(input.RequestID) > 100 || input.PreviewHash == "" {
		httpx.WriteError(w, http.StatusBadRequest, "review a delivery preview and explicitly confirm it with a request ID")
		return
	}
	preview, err := a.previewTaskDelivery(r.Context(), r.PathValue("id"), input)
	if err != nil {
		writeTaskExecutionError(w, err)
		return
	}
	if preview.Hash != input.PreviewHash {
		httpx.WriteError(w, http.StatusConflict, "task results changed; review a fresh delivery preview")
		return
	}
	results := []task.Delivery{}
	for _, item := range preview.Deliveries {
		delivery, err := a.deliverTaskIssue(r.Context(), r.PathValue("id"), input.RequestID, item)
		if err != nil {
			writeTaskExecutionError(w, err)
			return
		}
		results = append(results, delivery)
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"deliveries": results})
}

func (a *App) deliverTaskIssue(ctx context.Context, taskID, requestID string, item taskDeliveryPreview) (task.Delivery, error) {
	owner, release, err := a.taskExecution.beginOperation()
	if err != nil {
		return task.Delivery{}, err
	}
	defer release()
	key := sha256.Sum256([]byte(taskID + ":" + requestID + ":" + item.IssueID))
	delivery, created, err := a.Tasks.ReserveDelivery(ctx, taskID, hex.EncodeToString(key[:]), item.IssueID, item.Comment, item.Status)
	if err != nil {
		return task.Delivery{}, err
	}
	if !created {
		if delivery.Status == "failed" {
			delivery, err = a.Tasks.RetryDelivery(ctx, delivery.ID)
			if err != nil {
				return task.Delivery{}, err
			}
		} else {
			return delivery, nil
		}
	}
	if err := a.Tasks.FinishDelivery(ctx, delivery.ID, "sending", delivery.CommentID, ""); err != nil {
		return task.Delivery{}, err
	}
	operation, cancel := context.WithTimeout(owner, 45*time.Second)
	defer cancel()
	comment := ""
	if delivery.CommentID == "" {
		comment = delivery.Comment + "\n\n<!-- yolu-delivery:" + delivery.ID + " -->"
	}
	result, err := a.Issues.Writeback(operation, delivery.IssueID, comment, delivery.Transition)
	// HTTP cancellation, provider timeout and application shutdown must not
	// prevent a durable receipt after a remote operation may have succeeded.
	receipt, finishReceipt := context.WithTimeout(context.Background(), 5*time.Second)
	defer finishReceipt()
	commentID := delivery.CommentID
	if result.Comment != nil {
		commentID = result.Comment.ID
		if checkpointErr := a.Tasks.SetDeliveryCommentID(receipt, delivery.ID, commentID); checkpointErr != nil {
			_ = a.Tasks.FinishDelivery(receipt, delivery.ID, "uncertain", "", "Remote comment succeeded but its receipt could not be saved")
			return task.Delivery{}, checkpointErr
		}
	}
	if err != nil {
		// A transport failure may follow a successful remote mutation. Retrying
		// requires the provider's marker reconciliation, never an unmarked POST.
		status := "failed"
		var uncertain *issue.UncertainWriteError
		if errors.As(err, &uncertain) {
			status = "uncertain"
		}
		if saveErr := a.Tasks.FinishDelivery(receipt, delivery.ID, status, commentID, err.Error()); saveErr != nil {
			return task.Delivery{}, saveErr
		}
	} else {
		if err := a.Tasks.FinishDelivery(receipt, delivery.ID, "succeeded", commentID, ""); err != nil {
			return task.Delivery{}, err
		}
	}
	return a.Tasks.Delivery(receipt, delivery.ID)
}
