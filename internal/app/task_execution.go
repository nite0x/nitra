package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
	"github.com/nite0x/nitra/internal/apitypes"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/platform"
	"github.com/nite0x/nitra/internal/project"
	"github.com/nite0x/nitra/internal/session"
	"github.com/nite0x/nitra/internal/task"
)

// taskExecutionCoordinator adapts durable task intent to the existing runtime.
// It owns observers, never agent processes, approvals or conversation lifetime.
type taskExecutionCoordinator struct {
	ctx    context.Context
	cancel context.CancelFunc
	mu     sync.Mutex
	closed bool
	active map[string]bool
	stops  map[string]bool
	wg     sync.WaitGroup
	create func(context.Context, session.CreateSessionInput) (session.CreationResult, error)
	start  func(context.Context, string, session.StartTurnInput) (session.ChatState, int, error)
	watch  func(context.Context, string, string, func(session.ChatState) error) error
}

func (owner *taskExecutionCoordinator) beginOperation() (context.Context, func(), error) {
	if owner == nil {
		return nil, nil, &task.Error{Status: 503, Message: "task execution is unavailable"}
	}
	owner.mu.Lock()
	defer owner.mu.Unlock()
	if owner.closed {
		return nil, nil, &task.Error{Status: 503, Message: "application is stopping"}
	}
	owner.wg.Add(1)
	return owner.ctx, owner.wg.Done, nil
}

func (a *App) setupTaskExecution() error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := a.Tasks.RecoverInterrupted(ctx); err != nil {
		return err
	}
	if err := a.Tasks.RecoverWorktreePreparations(ctx); err != nil {
		return err
	}
	owner, stop := context.WithCancel(context.Background())
	a.taskExecution = &taskExecutionCoordinator{
		ctx: owner, cancel: stop, active: map[string]bool{}, stops: map[string]bool{},
		create: a.Sessions.CreateSession, start: a.Sessions.StartTurn,
		watch: a.Sessions.ObserveTaskTurn,
	}
	return nil
}

func (a *App) closeTaskExecution() {
	owner := a.taskExecution
	if owner == nil {
		return
	}
	owner.mu.Lock()
	owner.closed = true
	owner.cancel()
	owner.mu.Unlock()
	owner.wg.Wait()
}

func (a *App) registerTaskExecutionRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/tasks/{id}/execute", a.executeTaskHandler)
	mux.HandleFunc("POST /api/tasks/{id}/runs/{run}/cancel", a.cancelTaskExecutionHandler)
	mux.HandleFunc("POST /api/tasks/{id}/worktree", a.prepareTaskWorktreeHandler)
	mux.HandleFunc("GET /api/tasks/{id}/planning/result", a.taskPlanResultHandler)
	mux.HandleFunc("POST /api/tasks/{id}/delivery/preview", a.previewTaskDeliveryHandler)
	mux.HandleFunc("POST /api/tasks/{id}/delivery", a.deliverTaskHandler)
	mux.HandleFunc("GET /api/tasks/{id}/delivery/capabilities", a.taskDeliveryCapabilitiesHandler)
	mux.HandleFunc("GET /api/sessions/{session}/tasks", a.conversationTasksHandler)
}

type taskExecutionInput struct {
	RequestID      string `json:"request_id"`
	Mode           string `json:"mode,omitempty"`
	ConversationID string `json:"conversation_id,omitempty"`
	AllowShared    bool   `json:"allow_shared,omitempty"`
}

type taskExecutionResult struct {
	Run            task.Run `json:"run"`
	ConversationID string   `json:"conversation_id"`
	OpenURL        string   `json:"open_url"`
}

func taskRuntimeRequest(run task.Run) string { return "task-" + run.ID }

func executionResult(run task.Run) taskExecutionResult {
	result := taskExecutionResult{Run: run, ConversationID: run.ConversationID}
	if run.ConversationID != "" {
		result.OpenURL = "/sessions/" + url.PathEscape(run.ConversationID)
	}
	return result
}

func (a *App) executeTaskHandler(w http.ResponseWriter, r *http.Request) {
	var input taskExecutionInput
	if !httpx.Decode(w, r, &input) {
		return
	}
	result, created, err := a.executeTask(r.Context(), r.PathValue("id"), input)
	if err != nil {
		writeTaskExecutionError(w, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusAccepted
	}
	httpx.WriteJSON(w, status, result)
}

func (a *App) executeTask(ctx context.Context, taskID string, input taskExecutionInput) (taskExecutionResult, bool, error) {
	if input.Mode == "" {
		input.Mode = "execute"
	}
	if strings.TrimSpace(input.RequestID) == "" || len(input.RequestID) > 100 || input.Mode != "execute" && input.Mode != "plan" {
		return taskExecutionResult{}, false, &task.Error{Status: 400, Message: "provide a request ID and execution or planning mode"}
	}
	owner := a.taskExecution
	if owner == nil {
		return taskExecutionResult{}, false, &task.Error{Status: 503, Message: "task execution is unavailable"}
	}
	// Shutdown cannot close the store while a startup crosses an external effect.
	operationOwner, release, err := owner.beginOperation()
	if err != nil {
		return taskExecutionResult{}, false, err
	}
	defer release()
	run, created, err := a.Tasks.BeginRun(ctx, taskID, input.RequestID, input.Mode)
	if err != nil {
		return taskExecutionResult{}, false, err
	}
	if !created {
		if run.Purpose != input.Mode || input.ConversationID != "" && run.ConversationID != "" && run.ConversationID != input.ConversationID {
			return taskExecutionResult{}, false, &task.Error{Status: 409, Message: "request ID belongs to a different execution"}
		}
		return executionResult(run), false, nil
	}
	resolved, err := a.Tasks.RunContext(ctx, run.ID)
	if err != nil {
		_ = a.finishTaskRun(run.ID, "failed", err.Error())
		return taskExecutionResult{}, false, err
	}
	if input.Mode == "plan" && (resolved.Assignment.Provider != model.ProviderCodex || input.ConversationID != "") {
		_ = a.finishTaskRun(run.ID, "failed", "Selected agent cannot enforce read-only planning")
		return taskExecutionResult{}, false, &task.Error{Status: 409, Message: "AI planning requires a new Codex conversation with enforced read-only directories; other agents can use a manually reviewed plan"}
	}
	if input.ConversationID != "" {
		if err := a.validateTaskConversation(ctx, taskID, input.ConversationID, resolved); err != nil {
			_ = a.finishTaskRun(run.ID, "failed", err.Error())
			return taskExecutionResult{}, false, err
		}
	}
	startup, cancel := context.WithTimeout(operationOwner, 95*time.Second)
	defer cancel()
	startup = execution.WithClient(startup, a.Execution.Remote)
	startup = a.taskToolContext(startup, taskID, run.ID)
	text := resolved.Instruction
	settings := session.TurnSettings{Model: resolved.Assignment.Model, Permission: resolved.Assignment.Permission}
	access := "write"
	if input.Mode == "plan" {
		text += "\n\nPrepare a proposed implementation plan only. Do not edit files, start execution, install software, create branches or write to external trackers. Return one JSON object with exactly this schema: {\"text\":\"plan and constraints\",\"confirmed\":false,\"subtasks\":[{\"title\":\"title\",\"objective\":\"goal\",\"acceptance_criteria\":[\"check\"],\"depends_on\":[]}]}. depends_on contains zero-based indices of prior sibling subtasks. Keep at most 30 subtasks. The user will review and explicitly confirm the proposal before execution."
		settings.Permission, settings.Mode, access = "ask", "plan", "read"
	}
	conversation := input.ConversationID
	if conversation == "" {
		bindings, err := a.taskExecutionBindings(startup, taskID, resolved, access)
		if err != nil {
			a.closeTaskToolContext(run.ID)
			_ = a.finishTaskRun(run.ID, "failed", err.Error())
			return taskExecutionResult{}, false, err
		}
		result, err := owner.create(startup, session.CreateSessionInput{
			Text: text, Project: resolved.ProjectID, Cwd: resolved.Cwd,
			RequestID: taskRuntimeRequest(run), Provider: resolved.Assignment.Provider,
			Settings: settings, Access: access, Bindings: bindings[1:], AllowShared: input.AllowShared,
		})
		if err != nil {
			if recovered, ok := a.recoverTaskCreation(run, err); ok {
				return executionResult(recovered), true, nil
			}
			return taskExecutionResult{}, false, err
		}
		conversation = result.SessionID
		if err := a.Tasks.AttachRunConversation(startup, run.ID, conversation); err != nil {
			a.closeTaskToolContext(run.ID)
			_ = a.finishTaskRun(run.ID, "uncertain", "Conversation "+conversation+" was created but its task link could not be saved: "+err.Error())
			return taskExecutionResult{}, false, err
		}
	} else {
		// Save the reference before sending to an existing conversation. A failed
		// turn leaves a traceable receipt and never causes another conversation.
		if err := a.Tasks.AttachRunConversation(startup, run.ID, conversation); err != nil {
			a.closeTaskToolContext(run.ID)
			_ = a.finishTaskRun(run.ID, "failed", err.Error())
			return taskExecutionResult{}, false, err
		}
		if _, _, err := owner.start(startup, conversation, session.StartTurnInput{Text: text, RequestID: taskRuntimeRequest(run), Settings: settings, AllowShared: input.AllowShared}); err != nil {
			a.closeTaskToolContext(run.ID)
			status := "uncertain"
			check, end := context.WithTimeout(context.Background(), 5*time.Second)
			_, _, receiptErr := a.Execution.Store.InputReceipt(check, conversation, "turn-start:"+taskRuntimeRequest(run))
			end()
			if errors.Is(receiptErr, sql.ErrNoRows) {
				status = "failed"
			}
			_ = a.finishTaskRun(run.ID, status, err.Error())
			return taskExecutionResult{}, false, err
		}
	}
	run.ConversationID = conversation
	a.observeTaskExecution(run)
	if current, err := a.Tasks.Run(startup, run.ID); err == nil {
		run = current
	}
	return executionResult(run), true, nil
}

// Recover a local receipt after provider startup returns an error. Only a
// missing durable receipt proves that no provider create operation was sent.
func (a *App) recoverTaskCreation(run task.Run, cause error) (task.Run, bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conversation, _, receiptErr := a.Execution.Store.CreationReceipt(ctx, taskRuntimeRequest(run))
	status := "uncertain"
	if errors.Is(receiptErr, sql.ErrNoRows) {
		status = "failed"
	} else if receiptErr == nil && conversation != "" {
		if err := a.Tasks.AttachRunConversation(ctx, run.ID, conversation); err == nil {
			run.ConversationID = conversation
			if _, owned := a.Sessions.TaskTurnSnapshot(conversation, taskRuntimeRequest(run)); owned {
				a.observeTaskExecution(run)
				return run, true
			}
			status = "interrupted"
		}
	}
	a.closeTaskToolContext(run.ID)
	_ = a.finishTaskRun(run.ID, status, cause.Error())
	return task.Run{}, false
}

func (a *App) taskExecutionBindings(ctx context.Context, taskID string, resolved task.ResolvedContext, access string) ([]apitypes.DirectoryBindingInput, error) {
	context, err := a.Tasks.Context(ctx, taskID)
	if err != nil {
		return nil, err
	}
	bindings := []apitypes.DirectoryBindingInput{{ProjectID: resolved.ProjectID, Directory: resolved.Cwd, Role: "primary", Access: access}}
	seen := map[string]bool{platform.CleanWorkspacePath(resolved.Cwd): true}
	for _, p := range context.Projects {
		if p.ID == resolved.ProjectID {
			continue
		}
		path := p.Path
		for _, worktree := range context.Worktrees {
			if worktree.ProjectID == p.ID {
				path = worktree.Path
				break
			}
		}
		key := platform.CleanWorkspacePath(path)
		if !seen[key] {
			bindings = append(bindings, apitypes.DirectoryBindingInput{ProjectID: p.ID, Directory: path, Role: "additional", Access: "read"})
			seen[key] = true
		}
	}
	if len(bindings) > 1 && !model.CapabilitiesForProvider(resolved.Assignment.Provider).MultipleDirectories {
		return nil, &task.Error{Status: 409, Message: "the selected agent cannot enforce this task's multiple directory bindings"}
	}
	return bindings, nil
}

func (a *App) validateTaskConversation(ctx context.Context, taskID, conversation string, resolved task.ResolvedContext) error {
	record, err := a.Execution.Store.Session(conversation)
	if errors.Is(err, sql.ErrNoRows) {
		return &task.Error{Status: 404, Message: "conversation not found"}
	}
	if err != nil {
		return err
	}
	if record.Archived || !platform.SameWorkspacePath(record.Cwd, resolved.Cwd) || model.NormalizeProvider(record.Provider) != model.NormalizeProvider(resolved.Assignment.Provider) {
		return &task.Error{Status: 409, Message: "conversation agent and working directory must match the task assignment"}
	}
	bindings, err := a.taskExecutionBindings(ctx, taskID, resolved, "write")
	if err != nil {
		return err
	}
	allowed := map[string]string{}
	for _, b := range bindings {
		allowed[platform.CleanWorkspacePath(b.Directory)] = b.Access
	}
	saved, err := a.Execution.Store.SessionBindingsContext(ctx, conversation)
	if err != nil {
		return err
	}
	for _, b := range saved {
		access := allowed[platform.CleanWorkspacePath(b.Directory)]
		if access == "" {
			return &task.Error{Status: 409, Message: "conversation has directory grants outside the task context; use a new conversation or adjust its bindings"}
		}
		if access == "read" && b.Access == "write" {
			return &task.Error{Status: 409, Message: "conversation has write access to a task reference directory that is admitted read-only; use a new conversation or reduce that binding's access"}
		}
	}
	for _, path := range record.AdditionalDirectories {
		if allowed[platform.CleanWorkspacePath(path)] == "" {
			return &task.Error{Status: 409, Message: "conversation has native directories outside the task context"}
		}
	}
	return nil
}

func (a *App) observeTaskExecution(run task.Run) {
	owner := a.taskExecution
	owner.mu.Lock()
	if owner.closed {
		owner.mu.Unlock()
		_ = a.finishTaskRun(run.ID, "interrupted", "Application stopped after starting the conversation; inspect it before retrying")
		a.closeTaskToolContext(run.ID)
		return
	}
	if owner.active[run.ID] {
		owner.mu.Unlock()
		return
	}
	owner.active[run.ID] = true
	owner.wg.Add(1)
	owner.mu.Unlock()
	go func() {
		defer owner.wg.Done()
		defer a.closeTaskToolContext(run.ID)
		defer func() {
			owner.mu.Lock()
			delete(owner.active, run.ID)
			delete(owner.stops, run.ID)
			owner.mu.Unlock()
		}()
		var final session.ChatState
		var previousStatus, previousTurn string
		err := owner.watch(owner.ctx, run.ConversationID, taskRuntimeRequest(run), func(state session.ChatState) error {
			final = state
			if state.Status != previousStatus || state.TurnID != previousTurn {
				ctx, cancel := context.WithTimeout(owner.ctx, 5*time.Second)
				err := a.Tasks.RecordRuntimeProgress(ctx, run.ID, state.TurnID, state.Status)
				cancel()
				if err == nil {
					previousStatus, previousTurn = state.Status, state.TurnID
				}
			}
			return nil
		})
		status, message := taskRunOutcome(final, err)
		owner.mu.Lock()
		if status == "interrupted" && owner.stops[run.ID] {
			status = "canceled"
		}
		owner.mu.Unlock()
		if err := a.finishTaskRun(run.ID, status, message); err == nil && status == "succeeded" {
			if run.Purpose == "plan" {
				if plan, err := taskPlanFromState(final); err == nil {
					ctx, cancel := context.WithTimeout(owner.ctx, 5*time.Second)
					_ = a.Tasks.StorePlanProposal(ctx, run.TaskID, run.ID, plan)
					cancel()
				}
			} else {
				a.collectTaskExecutionArtifacts(run, final)
			}
		}
	}()
}

func (a *App) cancelTaskExecutionHandler(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Confirmed bool `json:"confirmed"`
	}
	if !httpx.Decode(w, r, &input) {
		return
	}
	if !input.Confirmed {
		httpx.WriteError(w, http.StatusBadRequest, "confirm stopping this agent execution")
		return
	}
	owner, release, err := a.taskExecution.beginOperation()
	if err != nil {
		writeTaskExecutionError(w, err)
		return
	}
	defer release()
	run, err := a.Tasks.Run(r.Context(), r.PathValue("run"))
	if err != nil {
		writeTaskExecutionError(w, err)
		return
	}
	if run.TaskID != r.PathValue("id") || run.ConversationID == "" || run.Status != "running" {
		httpx.WriteError(w, http.StatusConflict, "this task run does not own an active conversation")
		return
	}
	a.taskExecution.mu.Lock()
	a.taskExecution.stops[run.ID] = true
	a.taskExecution.mu.Unlock()
	operation, cancel := context.WithTimeout(owner, 10*time.Second)
	defer cancel()
	state, err := a.Sessions.StopTurn(operation, run.ConversationID, taskRuntimeRequest(run))
	if err != nil {
		a.taskExecution.mu.Lock()
		delete(a.taskExecution.stops, run.ID)
		a.taskExecution.mu.Unlock()
		writeTaskExecutionError(w, err)
		return
	}
	_ = a.Tasks.RecordRuntimeProgress(operation, run.ID, state.TurnID, state.Status)
	httpx.WriteJSON(w, http.StatusAccepted, map[string]any{"run": run, "runtime_status": state.Status})
}

func taskRunOutcome(state session.ChatState, err error) (string, string) {
	if err != nil {
		return "interrupted", "Runtime observation ended: " + err.Error()
	}
	if state.Busy {
		return "interrupted", "Runtime stopped without a final execution result"
	}
	switch state.Status {
	case "completed":
		return "succeeded", "Agent execution finished. Review results and accept the task explicitly."
	case "failed", "conflict":
		return "failed", state.Error
	default:
		return "interrupted", state.Error
	}
}

func (a *App) finishTaskRun(id, status, message string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return a.Tasks.FinishRun(ctx, id, status, message)
}

func (a *App) collectTaskExecutionArtifacts(run task.Run, state session.ChatState) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for _, entry := range state.Entries {
		if entry.Kind != "command" || entry.ExitCode == nil || entry.Command == "" {
			continue
		}
		// Structured command outcomes are evidence of a process exit, never proof
		// that a natural-language agent assertion or all acceptance criteria pass.
		kind := "command_result"
		if isTestCommand(entry.Command) {
			kind = "test_result"
		}
		title := entry.Command
		if len(title) > 300 {
			title = title[:300]
		}
		_, _ = a.Tasks.AddArtifact(ctx, run.TaskID, task.Artifact{RunID: run.ID, Kind: kind, Title: title,
			URI:     "conversation://" + url.PathEscape(run.ConversationID) + "/" + url.PathEscape(state.TurnID) + "#" + url.PathEscape(entry.ID),
			Summary: fmt.Sprintf("Observed command exit code: %d", *entry.ExitCode), Verified: *entry.ExitCode == 0})
	}
}

func isTestCommand(command string) bool {
	fields := strings.Fields(command)
	if len(fields) < 2 {
		return false
	}
	return fields[0] == "go" && fields[1] == "test" || fields[0] == "cargo" && fields[1] == "test" || fields[0] == "npm" && (fields[1] == "test" || fields[1] == "run" && len(fields) > 2 && strings.Contains(fields[2], "test")) || fields[0] == "pytest" || fields[0] == "python" && len(fields) > 2 && fields[1] == "-m" && (fields[2] == "pytest" || fields[2] == "unittest") || fields[0] == "node" && fields[1] == "--test"
}

func (a *App) conversationTasksHandler(w http.ResponseWriter, r *http.Request) {
	rows, err := a.Tasks.TasksForConversation(r.Context(), r.PathValue("session"))
	if err != nil {
		writeTaskExecutionError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"tasks": rows})
}

func writeTaskExecutionError(w http.ResponseWriter, err error) {
	var domain *task.Error
	if errors.As(err, &domain) {
		httpx.WriteError(w, domain.Status, domain.Message)
		return
	}
	var git *project.OperationError
	if errors.As(err, &git) {
		httpx.WriteError(w, git.Status, git.Message)
		return
	}
	if errors.Is(err, sql.ErrNoRows) {
		httpx.WriteError(w, http.StatusNotFound, "resource not found")
		return
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		httpx.WriteError(w, http.StatusServiceUnavailable, "operation was interrupted; inspect the saved result before retrying")
		return
	}
	httpx.WriteError(w, http.StatusConflict, err.Error())
}
