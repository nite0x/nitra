package session

import (
	"context"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/model"
)

type RunChild struct {
	Summary      string `json:"summary,omitempty"`
	LatestStepID string `json:"latest_step_id,omitempty"`
	StartedAtMs  int64  `json:"started_at_ms,omitempty"`
	Duration     int64  `json:"duration,omitempty"`
	StepID       string `json:"step_id,omitempty"`
	ID           string `json:"id"`
	Path         string `json:"path,omitempty"`
	Model        string `json:"model,omitempty"`
	Status       string `json:"status"`
}

func (run *ChatRun) observeChildren(item codexHistoryItem) {
	if item.Type != "collabAgentToolCall" && item.Type != "subAgentActivity" ||
		item.SenderID != "" && item.SenderID != run.session ||
		item.ParentID != "" && item.ParentID != run.session {
		return
	}
	if run.children == nil {
		run.children = make(map[string]RunChild)
	}
	add := func(id, status, message string) {
		if id == "" || id == run.session {
			return
		}
		child, known := run.children[id]
		if !known {
			// Activity notifications include peers and ancestors. They can
			// update a known child but cannot establish parentage alone.
			if item.Type == "subAgentActivity" && (item.ParentID == "" || item.ParentID != run.session) {
				return
			}
			if item.Type == "collabAgentToolCall" && item.Tool != "" && item.Tool != "spawnAgent" && item.Tool != "spawn_agent" {
				return
			}
		}
		child.ID = id
		if item.Type == "collabAgentToolCall" && item.ID != "" {
			child.LatestStepID = run.state.TurnID + "|" + item.ID
			if child.StepID == "" && (item.Tool == "spawnAgent" || item.Tool == "spawn_agent" || item.Tool == "") {
				child.StepID = child.LatestStepID
			}
		}
		// A delayed activity notification cannot overwrite an explicit error.
		// Follow-up calls can deliberately start another pass on the same child.
		restart := item.Tool == "followupTask" || item.Tool == "resumeAgent"
		if status != "" && (!terminalStep(child.Status) || restart || terminalStep(status) && (item.Type == "collabAgentToolCall" || child.Status == "interrupted")) {
			if child.Status != status {
				child.Summary = ""
			}
			if restart && !terminalStep(status) {
				child.Duration, child.StartedAtMs = 0, 0
			}
			child.Status = status
			// Only a final public prose excerpt is suitable for cards. Avoid
			// copying prompts, live messages, tool output or command lines.
			if status == "completed" && message != "" {
				child.Summary = cardExcerpt(redactExecutionText(message))
			}
		}
		if child.Status == "" {
			child.Status = "unknown"
		}
		if item.AgentPath != "" {
			child.Path = redactExecutionText(item.AgentPath)
		}
		if item.AgentKind == "started" && item.Type == "subAgentActivity" && item.StartedAtMs != nil && *item.StartedAtMs > 0 {
			child.StartedAtMs = *item.StartedAtMs
		}
		if item.DurationMs != nil && *item.DurationMs > 0 && item.Type == "subAgentActivity" {
			child.Duration = *item.DurationMs
		}
		if item.AgentModel != "" {
			child.Model = redactExecutionText(item.AgentModel)
		}
		run.children[id] = child
	}
	if item.Type == "subAgentActivity" {
		status := item.AgentKind
		if status == "started" || status == "interacted" {
			status = "running"
		}
		add(item.AgentThreadID, status, "")
		return
	}
	for _, id := range item.ReceiverIDs {
		add(id, "", "")
	}
	for id, st := range item.AgentStates {
		// A status map can include peers. Only an explicit receiver or
		// known child establishes parentage when receiver IDs are present.
		if _, known := run.children[id]; !known && len(item.ReceiverIDs) > 0 {
			continue
		}
		add(id, st.Status, st.Message)
	}
}

type RunStep struct {
	Program       string `json:"program,omitempty"`
	ExitCode      *int   `json:"exit_code,omitempty"`
	ActionCount   int    `json:"action_count,omitempty"`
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
	ReviewPolicy         string   `json:"review_policy,omitempty"`
	Unread               bool     `json:"unread,omitempty"`
	UnreadAt             int64    `json:"unread_at,omitempty"`
	ReadAt               int64    `json:"read_at,omitempty"`
	ReviewedAt           int64    `json:"reviewed_at,omitempty"`
	PinnedAt             int64    `json:"pinned_at,omitempty"`
	DismissedAt          int64    `json:"dismissed_at,omitempty"`
	VisibleUntil         int64    `json:"visible_until,omitempty"`
	Ignored              []string `json:"ignored,omitempty"`
	Verification         string   `json:"verification,omitempty"`
	VerificationFailures []string `json:"verification_failures,omitempty"`

	DispatchRequest    string `json:"-"`
	roots              []runRoot
	StepCount          int    `json:"step_count,omitempty"`
	WaitMs             int64  `json:"wait_ms,omitempty"`
	DurationMs         int64  `json:"duration_ms,omitempty"`
	Tokens             int64  `json:"tokens,omitempty"`
	Superseded         bool   `json:"superseded,omitempty"`
	ChangeScopeUnknown bool   `json:"change_scope_unknown,omitempty"`
	ApprovalNote       string `json:"approval_note,omitempty"`
	BackgroundID       string `json:"background_id,omitempty"`
	admitted           int64
	cardText           string
	HasLog             bool                `json:"has_log,omitempty"`
	Revision           uint64              `json:"revision,omitempty"`
	TurnID             string              `json:"turn_id,omitempty"`
	Project            string              `json:"project,omitempty"`
	ProjectID          string              `json:"project_id,omitempty"`
	Branch             string              `json:"branch,omitempty"`
	CloudEnvironment   string              `json:"cloud_environment,omitempty"`
	Ended              int64               `json:"ended,omitempty"`
	Updated            int64               `json:"updated,omitempty"`
	WaitingSince       int64               `json:"waiting_since,omitempty"`
	RequestKind        string              `json:"request_kind,omitempty"`
	RequestID          string              `json:"request_id,omitempty"`
	Review             string              `json:"review,omitempty"`
	CanSteer           bool                `json:"can_steer,omitempty"`
	CanStop            bool                `json:"can_stop,omitempty"`
	CanRetry           bool                `json:"can_retry,omitempty"`
	ReadOnly           bool                `json:"read_only,omitempty"`
	Historical         bool                `json:"historical,omitempty"`
	Error              string              `json:"error,omitempty"`
	Summary            string              `json:"summary,omitempty"`
	Plan               string              `json:"plan,omitempty"`
	Entries            []HistoryEntry      `json:"entries,omitempty"`
	Approvals          []ChatApproval      `json:"approvals,omitempty"`
	ID                 string              `json:"id"`
	Session            string              `json:"session"`
	Cwd                string              `json:"cwd"`
	Provider           string              `json:"provider"`
	Title              string              `json:"title"`
	Status             string              `json:"status"`
	Started            int64               `json:"started"`
	Pulse              []int64             `json:"pulse,omitempty"`
	Attention          []string            `json:"attention,omitempty"`
	Steps              []RunStep           `json:"steps,omitempty"`
	Children           []RunChild          `json:"children,omitempty"`
	Files              []HistoryFileChange `json:"files,omitempty"`
	Commands           int                 `json:"commands"`
	Failures           int                 `json:"failures"`
	Output             string              `json:"output,omitempty"`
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

// Providers also report user-requested stops as interruptions. Keep raw
// ChatState intact while exposing the same outcome on the board and history.
func (r *ChatRun) resultStatusLocked() string {
	status := r.state.Status
	if status == "interrupted" && r.stopRequested {
		return "stopped"
	}
	if status == "cancelled" || status == "interrupted" && r.monitor.providerCanceled {
		return "canceled"
	}
	return status
}

func (a *Service) overview(ctx context.Context, r *ChatRun, log, detail bool) (RunOverview, error) {
	r.mu.Lock()
	// The final event wakes subscribers before the directory scan returns.
	// Wait for net changes before offering review, including in a second tab.
	if done := r.monitor.finalizing; done != nil && !r.state.Busy && r.state.Status == "completed" {
		r.mu.Unlock()
		select {
		case <-ctx.Done():
			return RunOverview{}, ctx.Err()
		case <-done:
		}
		r.mu.Lock()
	}
	state := r.snapshotLocked()
	row := RunOverview{
		ReviewPolicy: r.reviewPolicy, ID: state.ID, TurnID: state.TurnID, Revision: state.Revision,
		DurationMs: r.monitor.durationMs, WaitMs: r.monitor.waitingMs, Tokens: r.monitor.tokens,
		Session: r.session, Cwd: r.cwd, Provider: model.NormalizeProvider(r.provider),
		Title: state.SessionName, Status: state.turn.Status, Started: r.admittedAt,
		Pulse: append([]int64(nil), r.activityTimes...), Updated: r.monitor.updated,
		Ended: r.monitor.ended, Branch: r.monitor.branch, BackgroundID: state.BackgroundID,
	}
	if row.Cwd == "" && state.Context != nil {
		row.Cwd = state.Context.Cwd
	}
	row.roots = r.runRootsLocked(row.Cwd)
	row.Children = state.turn.Children
	row.ReadOnly = a.Execution != nil && a.Execution.ReadOnlySessions
	row.CanRetry = !row.ReadOnly && !strings.HasPrefix(row.ID, "task-") && r.canRetryLocked()
	row.CanSteer = a.canSteerLiveLocked(r, state)
	row.CanStop = !row.ReadOnly && state.Busy && !r.stopRequested && !r.handoff && (row.Provider != model.ProviderCodexCloud || state.TurnID != "")
	if state.Busy && !r.stopRequested {
		for _, approval := range state.Approvals {
			row.Attention = append(row.Attention, redactExecutionText(approval.Title))
			if row.RequestID != "" {
				continue
			}
			row.RequestID = approval.ID
			row.RequestKind = "approval"
			row.ApprovalNote = approvalPurpose(publicApproval(approval))
			if len(approval.Questions) > 0 || approval.method == "cursor/ask_question" || approval.method == "pi/input" || approval.method == "pi/editor" || approval.method == "pi/select" || (approval.Elicitation != nil && len(approval.Elicitation.Fields) > 0) {
				row.RequestKind = "question"
			}
			row.WaitingSince = r.monitor.waiting[approval.ID]
		}
		if detail && len(state.Approvals) > 0 {
			row.Approvals = []ChatApproval{publicApproval(state.Approvals[0])}
		}
	}
	r.mu.Unlock()
	if err := a.decorateAsyncQuestions(ctx, row.Session, state.Entries); err != nil {
		return row, err
	}
	if detail {
		row.Error = redactExecutionText(state.Error)
		row.Entries = runEntries(state.Entries, state.turn)
		for _, approval := range row.Approvals {
			if approval.method == "cursor/create_plan" {
				row.Plan = approval.Details
			}
		}
	}
	row.collectSteps(state.Entries, log, detail)
	row.roots = nil
	row.HasLog = row.Commands > 0
	if row.Status == "completed" || state.Busy && row.Status != "stopping" && !terminalStep(row.Status) {
		if q := pendingQuestion(state.Entries); q != nil {
			row.Attention = append(row.Attention, redactExecutionText(q.Questions[0].Header))
			if row.RequestID == "" {
				row.RequestKind = "question"
				row.RequestID = q.ID
				r.mu.Lock()
				row.WaitingSince = r.monitor.waiting[q.ID]
				r.mu.Unlock()
			}
		}
	}
	if row.Status == "unknown" {
		row.Error = "连接中断，状态待确认"
	}
	if !state.Busy && state.Status == "completed" {
		if row.ReviewPolicy == "manual" && row.RequestID == "" {
			row.Review = "pending"
		}
		row.cardText = cardExcerpt(redactExecutionText(lastResult(state.Entries)))
	} else if row.Status == "failed" || row.Status == "errored" {
		row.cardText = cardExcerpt(redactExecutionText(state.Error))
	}
	return row, nil
}

// Explicitly project the fields used by records, review and async answers.
// Native entries may also contain private reasoning, tool arguments, media
// and original user prompts. Never serialize the raw stream for Run center.
func runEntries(entries []HistoryEntry, scope RunOverview) []HistoryEntry {
	var out []HistoryEntry
	for _, e := range displayEntries(entries, scope) {
		part := HistoryEntry{Step: e.Step, ID: e.ID, TurnID: e.TurnID, Kind: e.Kind, Status: e.Status, StartedAtMs: e.StartedAtMs, CompletedAtMs: e.CompletedAtMs, DurationMs: e.DurationMs}
		switch e.Kind {
		case "command":
			part.Command, part.Output, part.Cwd, part.ExitCode = e.Command, e.Output, e.Cwd, e.ExitCode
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
