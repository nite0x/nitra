package session

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/model"
)

type RunChild struct {
	StepID string `json:"step_id,omitempty"`
	ID     string `json:"id"`
	Path   string `json:"path,omitempty"`
	Model  string `json:"model,omitempty"`
	Status string `json:"status"`
}

func (run *ChatRun) observeChildren(item codexHistoryItem) {
	if run.children == nil {
		run.children = make(map[string]RunChild)
	}
	add := func(id, status string) {
		if id == "" || id == run.session {
			return
		}
		child := run.children[id]
		child.ID = id
		if item.Type == "collabAgentToolCall" && item.ID != "" {
			child.StepID = run.state.TurnID + "|" + item.ID
		}
		if status != "" {
			child.Status = status
		}
		if child.Status == "" {
			child.Status = "unknown"
		}
		if item.AgentPath != "" {
			child.Path = item.AgentPath
		}
		if item.AgentModel != "" {
			child.Model = item.AgentModel
		}
		run.children[id] = child
	}
	if item.Type == "subAgentActivity" {
		status := item.AgentKind
		if status == "started" || status == "interacted" {
			status = "running"
		}
		add(item.AgentThreadID, status)
		return
	}
	for _, id := range item.ReceiverIDs {
		add(id, "")
	}
	for id, st := range item.AgentStates {
		add(id, st.Status)
	}
}

type RunStep struct {
	Action        string `json:"action,omitempty"`
	StartedAtMs   *int64 `json:"started_at_ms,omitempty"`
	CompletedAtMs *int64 `json:"completed_at_ms,omitempty"`
	ID            string `json:"id"`
	Kind          string `json:"kind"`
	Label         string `json:"label"`
	Status        string `json:"status"`
	Duration      *int64 `json:"duration,omitempty"`
}

type RunOverview struct {
	BackgroundID     string `json:"background_id,omitempty"`
	admitted         int64
	cardText         string
	HasLog           bool                `json:"has_log,omitempty"`
	Revision         uint64              `json:"revision,omitempty"`
	TurnID           string              `json:"turn_id,omitempty"`
	Project          string              `json:"project,omitempty"`
	ProjectID        string              `json:"project_id,omitempty"`
	Branch           string              `json:"branch,omitempty"`
	CloudEnvironment string              `json:"cloud_environment,omitempty"`
	Ended            int64               `json:"ended,omitempty"`
	Updated          int64               `json:"updated,omitempty"`
	WaitingSince     int64               `json:"waiting_since,omitempty"`
	RequestKind      string              `json:"request_kind,omitempty"`
	RequestID        string              `json:"request_id,omitempty"`
	Review           string              `json:"review,omitempty"`
	CanStop          bool                `json:"can_stop,omitempty"`
	CanRetry         bool                `json:"can_retry,omitempty"`
	ReadOnly         bool                `json:"read_only,omitempty"`
	Historical       bool                `json:"historical,omitempty"`
	Error            string              `json:"error,omitempty"`
	Summary          string              `json:"summary,omitempty"`
	Plan             string              `json:"plan,omitempty"`
	Entries          []HistoryEntry      `json:"entries,omitempty"`
	Approvals        []ChatApproval      `json:"approvals,omitempty"`
	ID               string              `json:"id"`
	Session          string              `json:"session"`
	Cwd              string              `json:"cwd"`
	Provider         string              `json:"provider"`
	Title            string              `json:"title"`
	Status           string              `json:"status"`
	Started          int64               `json:"started"`
	Pulse            []int64             `json:"pulse,omitempty"`
	Attention        []string            `json:"attention,omitempty"`
	Steps            []RunStep           `json:"steps,omitempty"`
	Children         []RunChild          `json:"children,omitempty"`
	Files            []HistoryFileChange `json:"files,omitempty"`
	Commands         int                 `json:"commands"`
	Failures         int                 `json:"failures"`
	Output           string              `json:"output,omitempty"`
}

// Local in-memory view used by the original /api/runs client.
func (a *Service) RunOverviews(ctx context.Context, tail string) []RunOverview {
	var out []RunOverview
	for _, r := range a.runList() {
		row, err := a.overview(ctx, r, tail == r.session && tail != "", false)
		if err == nil && row.Provider != model.ProviderCodexCloud {
			out = append(out, row)
		}
	}
	return out
}

func (a *Service) runList() []*ChatRun {
	a.chatMu.Lock()
	defer a.chatMu.Unlock()
	a.pruneCompletedLocked(time.Now())
	runs := make([]*ChatRun, 0, len(a.chats))
	for _, r := range a.chats {
		runs = append(runs, r)
	}
	return runs
}

func (a *Service) overview(ctx context.Context, r *ChatRun, log, detail bool) (RunOverview, error) {
	r.mu.Lock()
	state := r.snapshotLocked()
	row := RunOverview{
		ID: state.ID, TurnID: state.TurnID, Revision: state.Revision,
		Session: r.session, Cwd: r.cwd, Provider: model.NormalizeProvider(r.provider),
		Title: state.SessionName, Status: state.Status, Started: r.admittedAt,
		Pulse: append([]int64(nil), r.activityTimes...), Updated: r.monitor.updated,
		Ended: r.monitor.ended, Branch: r.monitor.branch, BackgroundID: state.BackgroundID,
	}
	// Providers also report user-requested stops as interruptions. Keep
	// the provider state untouched for the conversation and retry logic.
	if row.Status == "interrupted" && r.stopRequested {
		row.Status = "stopped"
	} else if row.Status == "cancelled" || row.Status == "interrupted" && r.monitor.providerCanceled {
		row.Status = "canceled"
	}
	if row.Cwd == "" && state.Context != nil {
		row.Cwd = state.Context.Cwd
	}
	for _, child := range r.children {
		row.Children = append(row.Children, child)
	}
	row.ReadOnly = a.Execution != nil && a.Execution.ReadOnlySessions
	row.CanRetry = !row.ReadOnly && !strings.HasPrefix(row.ID, "task-") && r.canRetryLocked()
	row.CanStop = !row.ReadOnly && state.Busy && !r.stopRequested && !r.handoff && (row.Provider != model.ProviderCodexCloud || state.TurnID != "")
	if state.Busy && !r.stopRequested {
		for _, approval := range state.Approvals {
			row.Attention = append(row.Attention, approval.Title)
			if row.RequestID != "" {
				continue
			}
			row.RequestID = approval.ID
			row.RequestKind = "approval"
			if len(approval.Questions) > 0 || approval.method == "cursor/ask_question" || approval.method == "pi/input" || approval.method == "pi/editor" || approval.method == "pi/select" || (approval.Elicitation != nil && len(approval.Elicitation.Fields) > 0) {
				row.RequestKind = "question"
			}
			row.WaitingSince = r.monitor.waiting[approval.ID]
		}
		if detail && len(state.Approvals) > 0 {
			row.Approvals = state.Approvals[:1]
		}
	}
	r.mu.Unlock()
	sort.Slice(row.Children, func(i, j int) bool { return row.Children[i].ID < row.Children[j].ID })
	if err := a.decorateAsyncQuestions(ctx, row.Session, state.Entries); err != nil {
		return row, err
	}
	if detail {
		row.Error = state.Error
		row.Entries = runEntries(state.Entries)
		for _, approval := range row.Approvals {
			if approval.method == "cursor/create_plan" {
				row.Plan = approval.Details
			}
		}
	}
	row.collectSteps(state.Entries, log, detail)
	row.HasLog = row.Commands > 0
	if row.Status != "stopping" && row.Status != "interrupted" && row.Status != "stopped" && row.Status != "canceled" && row.Status != "failed" {
		if q := pendingQuestion(state.Entries); q != nil {
			row.Attention = append(row.Attention, q.Questions[0].Header)
			if row.RequestID == "" {
				row.RequestKind = "question"
				row.RequestID = q.ID
				r.mu.Lock()
				row.WaitingSince = r.monitor.waiting[q.ID]
				r.mu.Unlock()
			}
		}
	}
	if !state.Busy && state.Status == "completed" && row.RequestID == "" && (len(row.Files) > 0 || lastResult(state.Entries) != "") {
		row.Review = "pending"
		row.cardText = cardExcerpt(lastResult(state.Entries))
	} else if row.Status == "failed" || row.Status == "errored" {
		row.cardText = cardExcerpt(state.Error)
	}
	return row, nil
}

// Explicitly project the fields used by records, review and async answers.
// Native entries may also contain private reasoning, tool arguments, media
// and original user prompts. Never serialize the raw stream for Run center.
func runEntries(entries []HistoryEntry) []HistoryEntry {
	var out []HistoryEntry
	for _, e := range entries {
		part := HistoryEntry{ID: e.ID, TurnID: e.TurnID, Kind: e.Kind, Status: e.Status, StartedAtMs: e.StartedAtMs, CompletedAtMs: e.CompletedAtMs, DurationMs: e.DurationMs}
		switch e.Kind {
		case "command":
			part.Command, part.Output, part.Cwd, part.ExitCode = displayCommand(e.Command), e.Output, e.Cwd, e.ExitCode
		case "activity":
			part.Tool = e.Tool
			if e.ActivityType == "plan" || e.Tool == "计划" {
				part.Text = e.Text
				part.ActivityType = "plan"
			}
		case "assistant":
			part.Text = e.Text
			if e.Delivery == "async" {
				part.Delivery, part.Questions, part.QuestionStatus = e.Delivery, e.Questions, e.QuestionStatus
			}
		case "change":
			part.Text, part.FileChanges = e.Text, e.FileChanges
		case "tool":
			// Pi stores raw argument excerpts in Command for generic tools.
			part.Kind = "activity"
			part.Tool = e.Tool
			if len(e.FileChanges) > 0 {
				part.Kind = "change"
				part.FileChanges = e.FileChanges
			}
		default:
			continue
		}
		out = append(out, part)
	}
	return out
}

func pendingQuestion(entries []HistoryEntry) *HistoryEntry {
	for i := len(entries) - 1; i >= 0; i-- {
		e := &entries[i]
		if e.Kind == "user" {
			break
		}
		if e.Delivery == "async" && len(e.Questions) > 0 && e.QuestionStatus != "accepted" && e.QuestionStatus != "skipped" {
			return e
		}
	}
	return nil
}

func lastResult(entries []HistoryEntry) string {
	for i := len(entries) - 1; i >= 0; i-- {
		e := entries[i]
		if e.Kind == "assistant" && e.Delivery != "async" && strings.TrimSpace(e.Text) != "" {
			return e.Text
		}
	}
	return ""
}

func (row *RunOverview) collectSteps(entries []HistoryEntry, log, detail bool) {
	if detail {
		row.Summary = lastResult(entries)
	}
	files := map[string]HistoryFileChange{}
	for _, e := range entries {
		step := RunStep{ID: e.TurnID + "|" + e.ID, Kind: e.Kind, Status: e.Status, Duration: e.DurationMs, StartedAtMs: e.StartedAtMs, CompletedAtMs: e.CompletedAtMs}
		switch e.Kind {
		case "command":
			row.Commands++
			if step.Status == "" && (e.ExitCode != nil || e.CompletedAtMs != nil) {
				step.Status = "completed"
			}
			if e.ExitCode != nil && *e.ExitCode != 0 || e.Status == "failed" {
				row.Failures++
				step.Status = "failed"
			}
			step.Action, step.Label = runAction(e)
			if log && e.Output != nil {
				text := *e.Output
				text = text[max(0, len(text)-(32<<10)):]
				text = row.Output + "\n" + text
				row.Output = text[max(0, len(text)-(32<<10)):]
			}
		case "tool":
			step.Kind = "activity"
			step.Action, step.Label = runAction(e)
			if len(e.FileChanges) == 0 {
				break
			}
			step.Kind = "change"
			fallthrough
		case "change":
			step.Action, step.Label = changeAction(e)
			for _, f := range e.FileChanges {
				// Empty status is used by older completed history entries. A
				// proposed patch can arrive before the user grants permission.
				if (e.Status != "" && e.Status != "completed" && e.Status != "succeeded") || f.Path == "" {
					continue
				}
				sum := files[f.Path]
				sum.Path = f.Path
				sum.Additions += f.Additions
				sum.Deletions += f.Deletions
				files[f.Path] = sum
			}
		case "activity":
			step.Action, step.Label = runAction(e)
			if detail && (e.ActivityType == "plan" || e.Tool == "计划") {
				row.Plan = e.Text
			}
		default:
			continue
		}
		row.Steps = append(row.Steps, step)
	}
	if len(row.Steps) > 100 {
		row.Steps = row.Steps[len(row.Steps)-100:]
	}
	for _, file := range files {
		row.Files = append(row.Files, file)
	}
	sort.Slice(row.Files, func(i, j int) bool { return row.Files[i].Path < row.Files[j].Path })
}
