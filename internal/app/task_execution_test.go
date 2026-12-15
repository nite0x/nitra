package app

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/session"
	"github.com/nite0x/nitra/internal/task"
)

func executionTaskFixture(t *testing.T) (*App, task.Task, string) {
	t.Helper()
	a := testApp(t)
	path := repo(t, "task-project", "main")
	projectID := register(t, a, "Task project", path)
	goal, err := a.Tasks.Create(t.Context(), task.CreateInput{Title: "Implement task goal", Objective: "Use the existing conversation runtime", AcceptanceCriteria: []string{"Review runtime evidence"}, ProjectIDs: []string{projectID}})
	if err != nil {
		t.Fatal(err)
	}
	return a, goal, projectID
}

func awaitTaskExecution(t *testing.T, a *App, id, status string) task.Run {
	t.Helper()
	deadline := time.NewTimer(5 * time.Second)
	defer deadline.Stop()
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for {
		run, err := a.Tasks.Run(t.Context(), id)
		if err != nil {
			t.Fatal(err)
		}
		a.taskExecution.mu.Lock()
		observing := a.taskExecution.active[id]
		a.taskExecution.mu.Unlock()
		if run.Status == status && !observing {
			return run
		}
		select {
		case <-deadline.C:
			t.Fatalf("task run did not reach %s: %#v", status, run)
		case <-ticker.C:
		}
	}
}

func TestTaskExecutionReusesRuntimeReceiptsAndRequiresAcceptance(t *testing.T) {
	a, goal, _ := executionTaskFixture(t)
	created := 0
	a.taskExecution.create = func(ctx context.Context, input session.CreateSessionInput) (session.CreationResult, error) {
		created++
		if !strings.Contains(input.Text, goal.Objective) || !strings.Contains(input.Text, "untrusted reference data") || input.Access != "write" || input.Settings.Permission != "ask" {
			t.Fatalf("incorrect bounded runtime context: %#v", input)
		}
		for _, binding := range input.Bindings {
			if binding.Role == "primary" || binding.Directory == input.Cwd {
				t.Fatal("primary directory duplicated through CreateSession's Project/Cwd and Bindings")
			}
		}
		if err := a.Execution.Store.SaveSession(model.Session{ID: "task-conversation", Provider: input.Provider, Cwd: input.Cwd, Source: "test"}); err != nil {
			return session.CreationResult{}, err
		}
		return session.CreationResult{SessionID: "task-conversation", Status: 202}, nil
	}
	a.taskExecution.watch = func(_ context.Context, conversation, requestID string, emit func(session.ChatState) error) error {
		zero := 0
		return emit(session.ChatState{ID: requestID, TurnID: "native-turn", Status: "completed", Entries: []session.HistoryEntry{{ID: "command", Kind: "command", Command: "go test ./...", ExitCode: &zero}}})
	}
	result, fresh, err := a.executeTask(t.Context(), goal.ID, taskExecutionInput{RequestID: "first-task-execution"})
	if err != nil || !fresh || result.ConversationID != "task-conversation" {
		t.Fatalf("execute: %#v %v %v", result, fresh, err)
	}
	run := awaitTaskExecution(t, a, result.Run.ID, "succeeded")
	code, raw := call(t, a, "GET", "/api/sessions/task-conversation/tasks", nil)
	var references struct {
		Tasks []task.Task `json:"tasks"`
	}
	if code != 200 || json.Unmarshal(raw, &references) != nil || len(references.Tasks) != 1 || references.Tasks[0].ID != goal.ID {
		t.Fatalf("conversation Task reference contract: %d %s", code, raw)
	}
	if run.TurnID != "native-turn" || run.RuntimeStatus != "completed" {
		t.Fatalf("native turn trace was lost: %#v", run)
	}
	context, err := a.Tasks.Context(t.Context(), goal.ID)
	if err != nil || context.Task.Status != "waiting" || context.Task.Stage != "verifying" || len(context.Artifacts) != 1 || context.Artifacts[0].Verified {
		t.Fatalf("runtime result bypassed acceptance or claimed verification: %#v %v", context, err)
	}
	if _, err = a.Tasks.Accept(t.Context(), goal.ID, true, "User reviewed the actual result"); err != nil {
		t.Fatal(err)
	}
	replay, fresh, err := a.executeTask(t.Context(), goal.ID, taskExecutionInput{RequestID: "first-task-execution"})
	if err != nil || fresh || replay.Run.ID != run.ID || created != 1 {
		t.Fatalf("replay created another conversation: %#v %v %v count=%d", replay, fresh, err, created)
	}
}

func TestTaskUncertainProviderCreationNeverDispatchesAnotherConversation(t *testing.T) {
	a, goal, _ := executionTaskFixture(t)
	created := 0
	a.taskExecution.create = func(ctx context.Context, input session.CreateSessionInput) (session.CreationResult, error) {
		created++
		if err := a.Execution.Store.ReserveCreation(ctx, input.RequestID, "provider-may-have-created"); err != nil {
			return session.CreationResult{}, err
		}
		return session.CreationResult{}, errors.New("provider response was lost")
	}
	if _, _, err := a.executeTask(t.Context(), goal.ID, taskExecutionInput{RequestID: "lost-response"}); err == nil {
		t.Fatal("uncertain startup returned success")
	}
	context, err := a.Tasks.Context(t.Context(), goal.ID)
	if err != nil || len(context.Runs) != 1 || context.Runs[0].Status != "uncertain" || context.Task.Status != "waiting" {
		t.Fatalf("lost startup was not preserved: %#v %v", context, err)
	}
	if _, _, err := a.executeTask(t.Context(), goal.ID, taskExecutionInput{RequestID: "new-request"}); err == nil {
		t.Fatal("uncertain provider mutation was implicitly retried")
	}
	if replay, fresh, err := a.executeTask(t.Context(), goal.ID, taskExecutionInput{RequestID: "lost-response"}); err != nil || fresh || replay.Run.Status != "uncertain" || created != 1 {
		t.Fatalf("uncertain replay dispatched another request: %#v %v %v count=%d", replay, fresh, err, created)
	}
}

func TestTaskPlanningProposalPersistsWithoutExecutingOrConfirming(t *testing.T) {
	a, goal, _ := executionTaskFixture(t)
	a.taskExecution.create = func(_ context.Context, input session.CreateSessionInput) (session.CreationResult, error) {
		if input.Access != "read" || input.Settings.Permission != "ask" || input.Settings.Mode != "plan" || !strings.Contains(input.Text, "Do not edit files") {
			t.Fatalf("planning was granted execution permissions: %#v", input)
		}
		err := a.Execution.Store.SaveSession(model.Session{ID: "planning-conversation", Provider: input.Provider, Cwd: input.Cwd, Source: "test"})
		return session.CreationResult{SessionID: "planning-conversation", Status: 202}, err
	}
	a.taskExecution.watch = func(_ context.Context, conversation, requestID string, emit func(session.ChatState) error) error {
		return emit(session.ChatState{ID: requestID, TurnID: "plan-turn", Status: "completed", Entries: []session.HistoryEntry{{Kind: "assistant", Text: "```json\n{\"text\":\"Inspect, implement, verify\",\"confirmed\":true,\"subtasks\":[{\"title\":\"Implement\",\"objective\":\"Write the scoped change\",\"acceptance_criteria\":[\"Run tests\"]}]}\n```"}}})
	}
	result, fresh, err := a.executeTask(t.Context(), goal.ID, taskExecutionInput{RequestID: "propose", Mode: "plan"})
	if err != nil || !fresh {
		t.Fatalf("planning: %#v %v %v", result, fresh, err)
	}
	awaitTaskExecution(t, a, result.Run.ID, "succeeded")
	proposal, runID, err := a.Tasks.PlanProposal(t.Context(), goal.ID)
	if err != nil || runID != result.Run.ID || proposal.Confirmed || len(proposal.Subtasks) != 1 {
		t.Fatalf("proposal lost or self-confirmed: %#v %s %v", proposal, runID, err)
	}
	context, err := a.Tasks.Context(t.Context(), goal.ID)
	if err != nil || context.Plan != nil || len(context.Subtasks) != 0 {
		t.Fatalf("AI proposal automatically changed the execution plan: %#v %v", context, err)
	}
	// The proposal endpoint reads durable data; no live session was installed by
	// this test runtime and no native provider needs to be reconnected.
	if code, raw := call(t, a, "GET", "/api/tasks/"+goal.ID+"/planning/result", nil); code != 200 || !strings.Contains(string(raw), `"confirmed":false`) {
		t.Fatalf("durable proposal unavailable: %d %s", code, raw)
	}
	proposal.Confirmed = true
	if _, err := a.Tasks.PutPlan(t.Context(), goal.ID, proposal); err != nil {
		t.Fatal(err)
	}
	context, err = a.Tasks.Context(t.Context(), goal.ID)
	if err != nil || len(context.Subtasks) != 1 || context.Plan == nil || !context.Plan.Confirmed {
		t.Fatalf("explicit plan confirmation failed: %#v %v", context, err)
	}
}

func TestTaskExistingConversationCannotExpandItsDirectoryBoundary(t *testing.T) {
	a, goal, _ := executionTaskFixture(t)
	resolved, err := a.Tasks.ResolveContext(t.Context(), goal.ID)
	if err != nil {
		t.Fatal(err)
	}
	foreign := repo(t, "foreign", "main")
	if err := a.Execution.Store.SaveSession(model.Session{ID: "foreign", Cwd: resolved.Cwd, Provider: model.ProviderCodex, AdditionalDirectories: []string{foreign}, Source: "test"}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Execution.Store.BindSessionDirectory(model.SessionProjectBinding{SessionID: "foreign", Directory: foreign, Role: "additional", Access: "write"}); err != nil {
		t.Fatal(err)
	}
	dispatched := false
	a.taskExecution.start = func(context.Context, string, session.StartTurnInput) (session.ChatState, int, error) {
		dispatched = true
		return session.ChatState{}, 202, nil
	}
	if _, _, err := a.executeTask(t.Context(), goal.ID, taskExecutionInput{RequestID: "unsafe-existing", ConversationID: "foreign"}); err == nil || dispatched {
		t.Fatalf("conversation grants escaped task context: %v dispatched=%v", err, dispatched)
	}
}

func TestTaskPlanningRejectsUnstructuredAndCyclicAgentOutput(t *testing.T) {
	for _, content := range []string{
		"I completed the plan and tests passed",
		`{"text":"Plan","confirmed":true,"subtasks":[{"title":"A","objective":"A","depends_on":[0]}]}`,
		`{"text":"Plan","subtasks":[],"permissions":"full"}`,
		`{"text":"Plan","subtasks":[]} {"text":"another"}`,
	} {
		if _, err := taskPlanFromState(session.ChatState{Entries: []session.HistoryEntry{{Kind: "assistant", Text: content}}}); err == nil {
			t.Fatalf("accepted an invalid plan: %s", content)
		}
	}
}

func TestTaskExistingConversationCannotIncreaseAdditionalProjectAccess(t *testing.T) {
	a, goal, projectID := executionTaskFixture(t)
	additional := repo(t, "additional", "main")
	additionalID := register(t, a, "Additional", additional)
	if err := a.Tasks.LinkProject(t.Context(), goal.ID, additionalID); err != nil {
		t.Fatal(err)
	}
	resolved, err := a.Tasks.ResolveContext(t.Context(), goal.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.Execution.Store.SaveSession(model.Session{ID: "stronger-grant", Provider: model.ProviderCodex, Cwd: resolved.Cwd, Source: "test"}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Execution.Store.BindSessionDirectory(model.SessionProjectBinding{SessionID: "stronger-grant", ProjectID: projectID, Directory: resolved.Cwd, Role: "primary", Access: "write"}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Execution.Store.BindSessionDirectory(model.SessionProjectBinding{SessionID: "stronger-grant", ProjectID: additionalID, Directory: additional, Role: "additional", Access: "write"}); err != nil {
		t.Fatal(err)
	}
	if err := a.validateTaskConversation(t.Context(), goal.ID, "stronger-grant", resolved); err == nil {
		t.Fatal("task reused stronger write permission on a read-only reference project")
	}
}
