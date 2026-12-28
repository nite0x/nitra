package session

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"

	"github.com/nite0x/nitra/internal/httpx"
)

// All HTTP chat responses (including SSE, approvals and optimistic replies)
// project the same normalized records. Never sanitize the live provider
// buffers in place. Approval replies still need the original native payload.
func (s ChatState) MarshalJSON() ([]byte, error) {
	if s.ID != "" && reportsChecks(s.Status) {
		checks := make(verificationChecks)
		for _, e := range executionEntries(s.Entries) {
			if e.Kind == "command" {
				checks.observe(e, *executionStep(e), s.turn.Cwd)
			}
		}
		s.turn.finishChecks(checks)
	}
	s.Entries = displayEntries(s.Entries, s.turn)
	s.Approvals = slices.Clone(s.Approvals)
	for i, a := range s.Approvals {
		s.Approvals[i] = publicApproval(a)
	}
	s.Error = redactExecutionText(s.Error)
	s.Notice = redactExecutionText(s.Notice)
	s.Retrying = redactExecutionText(s.Retrying)
	s.Blocked = redactExecutionText(s.Blocked)
	s.SessionName = redactExecutionText(s.SessionName)
	if s.ID != "" {
		run := s.turn
		run.ID, run.TurnID = s.ID, s.TurnID
		if run.Status == "" {
			run.Status = s.Status
		}
		for _, e := range s.Entries {
			if e.Step != nil {
				run.StepCount++
			}
		}
		for i := range s.Entries {
			attachTurn(&s.Entries[i], run)
			if s.Entries[i].RunID == run.ID && s.Entries[i].Kind == "command" && len(run.VerificationFailures) > 0 {
				s.Entries[i].TurnVerificationFailures = run.VerificationFailures
				run.VerificationFailures = nil
			}
		}
	}
	type wire ChatState
	return json.Marshal(wire(s))
}

func displayEntries(entries []HistoryEntry, scope RunOverview) []HistoryEntry {
	out := executionEntries(entries)
	out = slices.DeleteFunc(out, func(e HistoryEntry) bool {
		return e.Kind == "reasoning" || e.ActivityType == "heartbeat" || e.ActivityType == "transport"
	})
	for i, e := range out {
		if len(e.FileChanges) > 0 && len(scope.roots) > 0 {
			e.FileChanges = slices.Clone(e.FileChanges)
			for n, file := range e.FileChanges {
				if resolved, ok := scope.resolveChange(e, file); ok && resolved.Path != "" {
					e.FileChanges[n] = resolved
					if resolved.Path != file.Path {
						// Match a complete header line. Never rewrite a path
						// inside the diff itself or prose describing the change.
						if rest, ok := strings.CutPrefix(e.Text, file.Path+"\n"); ok {
							e.Text = resolved.Path + "\n" + rest
						} else {
							e.Text = strings.Replace(e.Text, "\n"+file.Path+"\n", "\n"+resolved.Path+"\n", 1)
						}
					}
				}
			}
			// The relative file paths already include the subdirectory.
			if e.Kind == "change" {
				e.Cwd = ""
			}
		}
		out[i] = safeExecutionEntry(e)
	}
	return out
}

func attachTurn(entry *HistoryEntry, run RunOverview) {
	if entry.TurnID != "" && run.TurnID != entry.TurnID {
		return
	}
	entry.RunID = run.ID
	entry.TurnStatus = run.Status
	entry.TurnVerification = run.Verification
	entry.TurnDurationMs = run.DurationMs
	entry.TurnWaitMs = run.WaitMs
	entry.TurnTokens = run.Tokens
	entry.TurnStepCount = run.StepCount
	if entry.Step == nil || len(run.Children) == 0 {
		return
	}
	var children []RunChild
	for _, child := range run.Children {
		if child.StepID == entry.Step.ID && child.ID != "" && child.ID != run.Session {
			children = append(children, child)
		}
	}
	if len(children) > 0 {
		entry.Children = children
	}
}

func (a *Service) writeSessionHistory(w http.ResponseWriter, r *http.Request, history SessionHistory) {
	scope := RunOverview{Cwd: history.Session.Cwd}
	if slices.ContainsFunc(history.Entries, func(e HistoryEntry) bool { return len(e.FileChanges) > 0 }) {
		roots := ChatRun{configured: map[string]configuredDirectory{}}
		if bindings, err := a.Execution.Store.SessionBindingsContext(r.Context(), history.Session.ID); err == nil {
			for _, b := range bindings {
				roots.configured[b.Directory] = configuredDirectory{id: b.ID}
			}
		}
		scope.roots = roots.runRootsLocked(scope.Cwd)
	}
	history.Entries = displayEntries(history.Entries, scope)
	if err := a.attachTurnHistory(r.Context(), history.Session.ID, history.Entries); err != nil {
		// Provider history is still available if the local display cache is
		// temporarily unavailable. Do not infer a run from a nearby turn.
		httpx.RequestLogger(r.Context()).Warn("Could not load execution summaries", "error", err)
	}
	httpx.WriteJSON(w, http.StatusOK, history)
}

func (a *Service) attachTurnHistory(ctx context.Context, session string, entries []HistoryEntry) error {
	var turns []string
	seen := map[string]bool{}
	for _, entry := range entries {
		if entry.TurnID != "" && !seen[entry.TurnID] {
			seen[entry.TurnID] = true
			turns = append(turns, entry.TurnID)
		}
	}
	receipts, err := a.Execution.Store.TurnReceipts(ctx, session, turns)
	if err != nil {
		return err
	}
	runs := make(map[string]RunOverview, len(receipts))
	for id, raw := range receipts {
		var run RunOverview
		if json.Unmarshal(raw, &run) == nil && run.Session == session && run.TurnID == id {
			run.restoreReceipt()
			runs[id] = run
		}
	}
	if active := a.ChatFor(session); active != nil {
		active.mu.Lock()
		state := active.state
		turn := active.turnMetadataLocked()
		turn.ID, turn.TurnID = state.ID, state.TurnID
		active.mu.Unlock()
		if turn.TurnID != "" && turn.ID != "" {
			if old, ok := runs[turn.TurnID]; ok && old.ID == turn.ID && old.Status == turn.Status {
				turn.StepCount = old.StepCount
				turn.Files = old.Files
				turn.Verification, turn.VerificationFailures = old.Verification, old.VerificationFailures
			} else if seen[turn.TurnID] && reportsChecks(turn.Status) {
				// A history refresh can precede the durable receipt. Use the
				// same finalization barrier as the live review in that window.
				if row, err := a.overview(ctx, active, false, false); err == nil && row.ID == turn.ID && row.TurnID == turn.TurnID {
					turn.StepCount, turn.Files = row.StepCount, row.Files
					turn.Verification, turn.VerificationFailures = row.Verification, row.VerificationFailures
				}
			}
			runs[turn.TurnID] = turn
		}
	}
	for i := range entries {
		entry := &entries[i]
		if run, ok := runs[entry.TurnID]; ok {
			attachTurn(entry, run)
			// Send the frozen list once per turn, not once per command.
			if (len(run.Files) > 0 || len(run.VerificationFailures) > 0) && (entry.Kind == "command" || entry.Kind == "change" || entry.Kind == "assistant" && strings.TrimSpace(entry.Text) != "") {
				entry.TurnFiles = run.Files
				entry.TurnVerificationFailures = run.VerificationFailures
				run.VerificationFailures = nil
				run.Files = nil
				runs[entry.TurnID] = run
			}
		}
		entry.Children = slices.DeleteFunc(slices.Clone(entry.Children), func(child RunChild) bool { return child.ID == session || child.ID == "" })
	}
	return nil
}

func (r *ChatRun) turnMetadataLocked() RunOverview {
	turn := RunOverview{Status: r.resultStatusLocked(), Session: r.session, Cwd: r.cwd, DurationMs: r.monitor.durationMs, WaitMs: r.monitor.waitingMs, Tokens: r.monitor.tokens}
	if len(r.configured) > 0 || r.cwd != "" {
		// Preserve event evidence even when a later edit reverted a file.
		turn.roots = r.runRootsLocked(r.cwd)
		for i := range turn.roots {
			turn.roots[i].snapshots = false
			turn.roots[i].before = fileSnapshot{}
			turn.roots[i].after = fileSnapshot{}
		}
	}
	for _, child := range r.children {
		turn.Children = append(turn.Children, child)
	}
	slices.SortFunc(turn.Children, func(a, b RunChild) int { return strings.Compare(a.ID, b.ID) })
	return turn
}

func displayHistoryPush(state HistoryPush) HistoryPush {
	state.Message = redactExecutionText(state.Message)
	state.Entries = displayEntries(state.Entries, RunOverview{})
	state.Confirmations = slices.Clone(state.Confirmations)
	for i := range state.Confirmations {
		c := &state.Confirmations[i]
		c.Title = redactExecutionText(c.Title)
		c.Details = redactExecutionText(c.Details)
		c.Questions = publicQuestions(c.Questions)
	}
	return state
}
