package app

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/session"
	"github.com/nite0x/nitra/internal/task"
)

func (a *App) taskPlanResultHandler(w http.ResponseWriter, r *http.Request) {
	proposal, runID, proposalErr := a.Tasks.PlanProposal(r.Context(), r.PathValue("id"))
	if proposalErr == nil {
		run, err := a.Tasks.Run(r.Context(), runID)
		if err != nil {
			writeTaskExecutionError(w, err)
			return
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"plan": proposal, "run_id": runID, "conversation_id": run.ConversationID})
		return
	}
	if !errors.Is(proposalErr, sql.ErrNoRows) {
		writeTaskExecutionError(w, proposalErr)
		return
	}
	context, err := a.Tasks.Context(r.Context(), r.PathValue("id"))
	if err != nil {
		writeTaskExecutionError(w, err)
		return
	}
	for _, run := range context.Runs {
		if run.Purpose != "plan" || run.Status != "succeeded" || run.ConversationID == "" {
			continue
		}
		state, ok := a.Sessions.TaskTurnSnapshot(run.ConversationID, taskRuntimeRequest(run))
		if !ok {
			httpx.WriteError(w, http.StatusConflict, "The live planning result has expired. Open the saved conversation and copy its proposed JSON plan into the plan editor.")
			return
		}
		plan, err := taskPlanFromState(state)
		if err != nil {
			writeTaskExecutionError(w, err)
			return
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"plan": plan, "run_id": run.ID, "conversation_id": run.ConversationID})
		return
	}
	httpx.WriteError(w, http.StatusConflict, "Complete a planning run before importing a proposal")
}

func taskPlanFromState(state session.ChatState) (task.PlanInput, error) {
	var content string
	for _, entry := range state.Entries {
		if entry.Kind == "assistant" && strings.TrimSpace(entry.Text) != "" {
			content = strings.TrimSpace(entry.Text)
		}
	}
	if strings.HasPrefix(content, "```") {
		if start := strings.IndexByte(content, '\n'); start >= 0 {
			content = strings.TrimSpace(content[start+1:])
			content = strings.TrimSpace(strings.TrimSuffix(content, "```"))
		}
	}
	if len(content) > 100000 {
		return task.PlanInput{}, &task.Error{Status: 400, Message: "planning result exceeds the plan limit"}
	}
	var plan task.PlanInput
	decoder := json.NewDecoder(strings.NewReader(content))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&plan); err != nil {
		return task.PlanInput{}, &task.Error{Status: 400, Message: "Agent output is not a valid structured plan. Review the conversation and edit the proposal manually."}
	}
	if err := decoder.Decode(&struct{}{}); err != io.EOF || strings.TrimSpace(plan.Text) == "" || len(plan.Subtasks) > 30 {
		return task.PlanInput{}, &task.Error{Status: 400, Message: "invalid planning proposal"}
	}
	if err := task.ValidatePlanProposal(plan); err != nil {
		return task.PlanInput{}, err
	}
	plan.Confirmed = false // Agent output never supplies user confirmation.
	return plan, nil
}
