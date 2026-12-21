package app

import (
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"net/url"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/session"
	"github.com/nite0x/nitra/internal/store"
)

func dispatchSummary(text string) string {
	clean := []rune(session.SafeExecutionLog(strings.TrimSpace(text)))
	if len(clean) > 2400 {
		return string(clean[:2400]) + "…"
	}
	return string(clean)
}

func projectDispatch(d *assistant.DispatchState, state session.ChatState) {
	d.TurnID = state.TurnID
	d.Summary = ""
	if state.Busy {
		d.Status = "running"
		if state.Status == "starting" {
			d.Status = "starting"
		}
		if len(state.Approvals) > 0 {
			req := state.Approvals[0]
			d.Status = "approval"
			d.Summary = dispatchSummary(req.Title)
			if req.Details != "" && !req.Redacted && len(req.Questions) == 0 && req.Elicitation == nil {
				d.Summary = dispatchSummary(req.Title + " " + strings.SplitN(req.Details, "\n", 2)[0])
			}
			if len(req.Questions) > 0 || req.Elicitation != nil {
				d.Status = "question"
				if len(req.Questions) > 0 && !req.Questions[0].IsSecret {
					d.Summary = dispatchSummary(req.Questions[0].Question)
				}
			}
		} else {
			// Async questions may arrive while the provider continues working.
			for i := len(state.Entries) - 1; i >= 0; i-- {
				e := state.Entries[i]
				if e.Kind == "user" {
					break
				}
				if e.Delivery == "async" && len(e.Questions) > 0 && e.QuestionStatus != "accepted" && e.QuestionStatus != "skipped" {
					d.Status = "question"
					if !e.Questions[0].IsSecret {
						d.Summary = dispatchSummary(e.Questions[0].Question)
					}
					break
				}
			}
		}
		return
	}
	switch state.Status {
	case "completed":
		d.Status = "completed"
	case "failed", "conflict", "errored":
		d.Status = "failed"
	case "stopped", "interrupted", "cancelled", "canceled":
		d.Status = "stopped"
	default:
		d.Status = "unknown"
	}
	d.Summary = dispatchSummary(state.Error)
	if d.Summary == "" {
		for i := len(state.Entries) - 1; i >= 0; i-- {
			e := state.Entries[i]
			if e.Kind == "assistant" && e.Delivery != "async" && strings.TrimSpace(e.Text) != "" && (state.TurnID == "" || e.TurnID == "" || e.TurnID == state.TurnID) {
				d.Summary = dispatchSummary(e.Text)
				break
			}
		}
	}
}

func (s *delegationService) save(r assistant.DispatchRound, done bool) {
	if r.State.SessionID != "" {
		r.State.OpenURL = "#/sessions/" + url.PathEscape(r.State.SessionID) + "?environment=" + url.QueryEscape(r.State.EnvironmentID)
	}
	for attempt := 0; attempt < 3; attempt++ {
		if s.ctx.Err() != nil {
			return
		}
		if err := s.bot.SaveDispatch(s.ctx, r, done); err == nil {
			if r.State.GroupID != "" {
				s.groupEvent(r, done)
			}
			return
		} else if attempt == 2 {
			log.Printf("saving Bot dispatch %s: %v", r.Request, err)
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func (s *delegationService) follow(r assistant.DispatchRound) {
	finished := false
	err := s.observe(s.ctx, r, func(state session.ChatState) error {
		if finished || state.ID != r.Request {
			return errors.New("dispatch run changed")
		}
		previous := r.State
		r.State.RunID = r.Request
		if r.State.StartedAt == 0 {
			r.State.StartedAt = time.Now().UnixMilli()
		}
		projectDispatch(&r.State, state)
		finished = !state.Busy
		if finished {
			s.finishDispatch(s.ctx, &r.State, state)
		}
		if r.State != previous || finished {
			s.save(r, finished)
		}
		return nil
	})
	if !finished && s.ctx.Err() == nil {
		target, _ := s.target(r.State.EnvironmentID)
		var receipts *store.Store
		if target != nil {
			receipts = target.Execution.Store
		}
		s.recoverResult(r, err, receipts)
	}
}

var savedWSLID = regexp.MustCompile(`^wsl-[0-9a-f]{16}$`)

// Never replay a provider call, even if the process died before it received
// a session ID. Reattach only to the exact admission or its durable receipt.
func (s *delegationService) reconcile(r assistant.DispatchRound, cause error) {
	if s.ctx.Err() != nil {
		return
	}
	var target *App
	var st *store.Store
	var err error
	if cause == nil {
		// Startup precedes hub initialization. Inspect only the existing host-side
		// store, without opening a remote connection or creating a new database.
		if r.State.EnvironmentID == "local" {
			st = s.bot.Store
		} else if savedWSLID.MatchString(r.State.EnvironmentID) {
			st, err = store.OpenReadOnly(filepath.Join(s.bot.DataDir, "environments", r.State.EnvironmentID))
			if err == nil {
				defer st.Close()
			}
		}
	} else if target, err = s.target(r.State.EnvironmentID); err == nil {
		st = target.Execution.Store
	}
	if st != nil {
		if r.State.Round == 1 && !r.State.Linked {
			r.State.SessionID, _, err = st.CreationReceipt(s.ctx, r.Request)
			if err == nil && r.State.SessionID == "" {
				if code, e := st.CreationFailureCode(s.ctx, r.Request); e == nil {
					err = sql.ErrNoRows
					if cause == nil {
						cause = errors.New(code)
					}
				}
			}
		} else {
			_, _, err = st.InputReceipt(s.ctx, r.State.SessionID, "turn-start:"+r.Request)
		}
		if errors.Is(err, sql.ErrNoRows) {
			r.State.Status = "failed"
			r.State.Summary = "未启动，请核对目标后重试"
			if cause != nil {
				r.State.Summary = dispatchSummary(cause.Error())
			}
			s.save(r, true)
			return
		}
		if target != nil && r.State.SessionID != "" {
			if _, ok := target.Sessions.TaskTurnSnapshot(r.State.SessionID, r.Request); ok {
				s.follow(r)
				return
			}
		}
	}
	s.recoverResult(r, cause, st)
}

func (s *delegationService) recoverResult(r assistant.DispatchRound, cause error, st *store.Store) {
	d := &r.State
	d.Status, d.Summary = "unknown", "状态待确认，请查看原对话"
	if cause != nil {
		d.Summary = dispatchSummary(cause.Error())
	}
	if st != nil && d.SessionID != "" {
		rows, err := st.RunReceipts(s.ctx, d.SessionID, r.Request, true, true)
		if err == nil && len(rows) == 1 {
			var saved session.RunOverview
			if json.Unmarshal(rows[0].Snapshot, &saved) == nil && saved.ID == r.Request {
				d.RunID = r.Request
				projectDispatch(d, session.ChatState{Status: saved.Status, TurnID: saved.TurnID, Error: saved.Error})
				if d.Summary == "" {
					d.Summary = dispatchSummary(saved.Summary)
				}
			}
		}
	}
	s.save(r, true)
}
