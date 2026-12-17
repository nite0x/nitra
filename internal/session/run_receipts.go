package session

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/apitypes"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/store"
)

type runMonitor struct {
	events           *runChanges
	providerCanceled bool
	admitted         int64
	branch           string
	waiting          map[string]int64
	ended, updated   int64
}

func (r *ChatRun) observeTimingLocked(now int64) {
	m := &r.monitor
	if m.events != nil {
		m.events.notify()
	}
	if m.ended == 0 {
		m.updated = now
		if !r.state.Busy && r.state.Status != "" {
			m.ended = now
		}
	}
	track := func(id string) {
		if m.waiting == nil {
			m.waiting = map[string]int64{}
		}
		if m.waiting[id] == 0 {
			m.waiting[id] = now
		}
	}
	for _, approval := range r.state.Approvals {
		track(approval.ID)
	}
	if n := len(r.state.Entries); n > 0 {
		e := r.state.Entries[n-1]
		if e.Delivery == "async" && len(e.Questions) > 0 {
			track(e.ID)
		}
	}
}

// Read the branch once at admission, in the correct execution environment.
// Do not run Git during list refreshes or treat recorded bindings as current.
func (a *Service) publishRun(r *ChatRun) error {
	if !r.handoff && a.Execution != nil && r.cwd != "" && r.provider != model.ProviderCodexCloud {
		ctx, cancel := context.WithTimeout(execution.WithClient(context.Background(), a.Execution.Remote), time.Second)
		branch, err := execution.Git(ctx, r.cwd, "symbolic-ref", "--short", "HEAD")
		cancel()
		if err == nil {
			r.monitor.branch = strings.TrimSpace(branch)
		}
	}
	r.monitor.admitted = time.Now().UnixNano()
	if err := a.chatRuntime.publishRun(r); err != nil {
		return err
	}
	a.recordRun(r, true)
	a.runEvents.notify()
	return nil
}

// Keep only a bounded public result preview. The provider owns the original
// conversation. Never persist user input, images, approval payloads, command
// arguments, output, retry settings or permission data here.
func resultPreview(entries []HistoryEntry) []byte {
	var preview []HistoryEntry
	remaining := 128 << 10
	for i := len(entries) - 1; i >= 0 && remaining > 0 && len(preview) < 100; i-- {
		e := entries[i]
		if e.Kind != "assistant" && e.Kind != "change" && e.ActivityType != "plan" && e.Tool != "计划" {
			continue
		}
		part := HistoryEntry{ID: e.ID, TurnID: e.TurnID, Kind: e.Kind, Status: e.Status, ActivityType: e.ActivityType, Tool: e.Tool, FileChanges: e.FileChanges, Delivery: e.Delivery, Questions: e.Questions}
		part.Text = e.Text[:min(len(e.Text), remaining)]
		data, err := json.Marshal(part)
		if err != nil || len(data) > remaining+4096 {
			continue
		}
		remaining -= len(data)
		preview = append(preview, part)
	}
	slices.Reverse(preview)
	data, _ := json.Marshal(preview)
	return data
}

func (a *Service) recordRun(r *ChatRun, starting bool) {
	if a.Execution == nil || a.Execution.Store == nil || r.monitor.admitted == 0 || r.handoff {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	row, err := a.overview(ctx, r, false, !starting)
	if err != nil || row.ID == "" {
		return
	}
	receipt := store.RunReceipt{ID: row.ID, Session: r.session, Admitted: r.monitor.admitted}
	if starting {
		// If the host disappears mid-turn, never restore a phantom live controller.
		row.Status = "unknown"
	} else {
		receipt.Preview = resultPreview(row.Entries)
		if row.Title == "" {
			if s, e := a.Execution.Store.SessionContext(ctx, row.Session); e == nil {
				row.Title = s.Name
			}
		}
	}
	row.Approvals, row.Entries, row.Summary, row.Plan, row.Error = nil, nil, "", "", ""
	// The result already lives in the selected preview. Keep a bounded
	// excerpt so card refreshes never need to fetch the full transcript.
	if !starting && row.Review == "pending" {
		row.Summary = row.cardText
	}
	row.ReadOnly, row.CanRetry, row.CanStop, row.HasLog = false, false, false, false
	// Search terms and test selectors are transient command arguments.
	for i, step := range row.Steps {
		if step.Kind == "command" {
			row.Steps[i].Label = ""
		}
	}
	receipt.Snapshot, err = json.Marshal(row)
	if err == nil {
		err = a.Execution.Store.SaveRunReceipt(ctx, receipt)
	}
	if err != nil {
		httpx.RequestLogger(ctx).Warn("Could not save run receipt", "error", err)
	}
}

type RunQuery struct {
	Agent, ID string
	History   bool
	Cards     bool
}

// RunSnapshots merges live data with saved per-turn receipts. Never attach an
// old receipt, approval or tail to the next run in the same conversation.
func (a *Service) RunSnapshots(ctx context.Context, q RunQuery) ([]RunOverview, error) {
	receipts, err := a.Execution.Store.RunReceipts(ctx, q.Agent, q.ID, q.History)
	if err != nil {
		return nil, err
	}
	var out []RunOverview
	live := map[string]*ChatRun{}
	for _, r := range a.runList() {
		// Terminal handoffs have no provider turn or durable acceptance.
		if r.handoff {
			record, err := a.Execution.Store.SessionContext(ctx, r.session)
			if err != nil {
				return nil, err
			}
			if !record.Archived {
				row, err := a.overview(ctx, r, false, false)
				if err != nil {
					return nil, err
				}
				row.Title = record.Name
				out = append(out, row)
			}
		}
		live[r.session] = r
	}
	var identity string
	var checked bool
	for _, receipt := range receipts {
		if receipt.Identity != "" {
			if !checked {
				checked = true
				auth, cancel := context.WithTimeout(ctx, 2*time.Second)
				if client, e := a.cloudClient(auth); e == nil {
					identity = client.Identity()
				}
				cancel()
			}
			if receipt.Identity != identity {
				continue
			}
		}
		selected := q.Agent == receipt.Session && q.ID == receipt.ID
		var row RunOverview
		r := live[receipt.Session]
		if r != nil && r.monitor.admitted == receipt.Admitted {
			row, err = a.overview(ctx, r, selected, selected)
			if err != nil {
				return nil, err
			}
			if row.ID != receipt.ID {
				continue
			}
		} else {
			if err = json.Unmarshal(receipt.Snapshot, &row); err != nil {
				return nil, err
			}
			row.cardText, row.Summary = row.Summary, ""
			// Pre-action receipts only stored the executable. There is no
			// underlying command to recover, so show the generic action.
			for i, step := range row.Steps {
				if step.Kind == "command" && step.Action == "" {
					row.Steps[i].Action, row.Steps[i].Label = "command", ""
				}
			}
			if row.ID != receipt.ID || row.Session != receipt.Session {
				continue
			}
			if selected && len(receipt.Preview) > 0 {
				if err = json.Unmarshal(receipt.Preview, &row.Entries); err != nil {
					return nil, err
				}
				row.Summary = lastResult(row.Entries)
				for _, e := range row.Entries {
					if e.ActivityType == "plan" || e.Tool == "计划" {
						row.Plan = e.Text
					}
				}
			}
			if row.RequestKind == "question" && !receipt.Historical {
				statuses, err := a.Execution.Store.AsyncAnswerStatuses(ctx, row.Session)
				if err != nil {
					return nil, err
				}
				for i := range row.Entries {
					e := &row.Entries[i]
					if e.Delivery == "async" {
						e.QuestionStatus = statuses[store.AsyncQuestionKey{Turn: e.TurnID, Item: e.ID}]
					}
				}
				if status := statuses[store.AsyncQuestionKey{Turn: row.TurnID, Item: row.RequestID}]; status == "accepted" || status == "skipped" {
					row.RequestID, row.RequestKind, row.WaitingSince, row.Attention = "", "", 0, nil
				}
			}
		}
		if row.Provider == model.ProviderCodexCloud && receipt.Identity == "" {
			continue
		}
		row.admitted = receipt.Admitted
		interrupted := row.Status == "interrupted" || row.Status == "canceled" || row.Status == "stopped"
		row.Historical = interrupted || receipt.Historical || receipt.Reviewed || r != nil && r.monitor.admitted > receipt.Admitted
		if row.Historical && !q.History {
			continue
		}
		if row.Historical {
			row.CanStop, row.CanRetry, row.ReadOnly = false, false, true
			row.RequestID, row.RequestKind, row.WaitingSince, row.Attention, row.Approvals = "", "", 0, nil, nil
			row.Review = ""
		}
		if q.Cards && !selected && !row.Historical {
			if row.Review == "pending" {
				row.Summary = row.cardText
			} else if row.Status == "failed" || row.Status == "errored" {
				row.Error = row.cardText
			}
		}
		if receipt.Reviewed {
			row.Review = "accepted"
		}
		if row.Title == "" || !row.Historical && receipt.Name != "" {
			row.Title = receipt.Name
		}
		if row.Title == "" {
			row.Title = row.Session
		}
		row.ProjectID, row.Project, row.CloudEnvironment = receipt.ProjectID, receipt.Project, receipt.Cloud
		row.ReadOnly = row.ReadOnly || a.Execution.ReadOnlySessions
		out = append(out, row)
	}
	return out, nil
}

func (a *Service) currentAsyncRun(ctx context.Context, session, id, turn, item string) bool {
	rows, err := a.RunSnapshots(ctx, RunQuery{Agent: session, ID: id})
	if err != nil {
		return false
	}
	for _, row := range rows {
		if row.Session == session && row.ID == id && !row.ReadOnly && row.TurnID == turn && row.RequestID == item && row.RequestKind == "question" {
			return true
		}
	}
	return false
}

// Accept only the inspected turn. This has no Git, provider or Task effects.
func (a *Service) ReviewRunHandler(w http.ResponseWriter, r *http.Request) {
	if a.Execution.ReadOnlySessions {
		httpx.WriteError(w, 405, "对话内容仅供查看，请在终端中对话")
		return
	}
	var input apitypes.RunReviewRequest
	if !httpx.Decode(w, r, &input) {
		return
	}
	if input.Session == "" || input.ID == "" {
		httpx.WriteError(w, 400, "缺少运行标识")
		return
	}
	release := a.lockSessionControl(input.Session)
	defer release()
	rows, err := a.RunSnapshots(r.Context(), RunQuery{Agent: input.Session, ID: input.ID})
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	for _, row := range rows {
		if row.Session != input.Session || row.ID != input.ID || row.Review != "pending" || row.ReadOnly || row.Status != "completed" || row.RequestID != "" {
			continue
		}
		if current := a.ChatFor(row.Session); current != nil && current.snapshot().ID != row.ID {
			break
		}
		ok, err := a.Execution.Store.ReviewRun(r.Context(), store.RunReceipt{Session: row.Session, ID: row.ID, Admitted: row.admitted})
		if err != nil {
			httpx.DbError(w, err)
			return
		}
		if !ok {
			break
		}
		a.runEvents.notify()
		httpx.WriteJSON(w, 200, map[string]string{"review": "accepted"})
		return
	}
	httpx.WriteErrorCode(w, 409, "stale_run", "页面运行已变化，请重新打开对话后重试")
}
