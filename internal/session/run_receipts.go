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
	recording                                     chan struct{}
	finalizing                                    <-chan struct{}
	events                                        *runChanges
	providerCanceled                              bool
	admitted                                      int64
	branch                                        string
	waiting                                       map[string]int64
	ended, updated                                int64
	durationMs, waitingMs, waitingStartMs, tokens int64
}

func (r *ChatRun) observeTimingLocked(now int64) {
	m := &r.monitor
	if m.events != nil {
		m.events.notify()
	}
	if m.ended == 0 {
		m.updated = now
		nowMs := time.Now().UnixMilli()
		// Overlapping requests share a single wait interval. Only blocking
		// requests stop progress. An async question can outlive execution.
		if r.state.Busy && len(r.state.Approvals) > 0 && !r.stopRequested {
			if m.waitingStartMs == 0 {
				m.waitingStartMs = nowMs
			}
		} else if m.waitingStartMs != 0 {
			m.waitingMs += max(int64(0), nowMs-m.waitingStartMs)
			m.waitingStartMs = 0
		}
		if !r.state.Busy && r.state.Status != "" {
			m.ended = now
			if m.admitted > 0 && m.durationMs == 0 {
				m.durationMs = max(int64(0), nowMs-m.admitted/int64(time.Millisecond))
			}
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
	if !r.handoff && a.Execution != nil && a.Execution.Store != nil && r.reviewPolicy != "manual" {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		previous, err := a.Execution.Store.LatestReviewPolicy(ctx, r.session)
		if err != nil {
			return err
		}
		if previous == "manual" {
			r.reviewPolicy = previous
		}
	}
	if r.reviewPolicy == "" {
		r.reviewPolicy = "auto"
	}
	r.monitor.admitted = time.Now().UnixNano()
	if err := a.chatRuntime.publishRun(r); err != nil {
		return err
	}
	a.recordRun(r, true)
	a.runEvents.notify()
	return nil
}

const (
	runPreviewBytes   = 128 << 10
	runPreviewEntries = 100
)

// Keep only a bounded public result preview. The provider owns the original
// conversation. Never persist user input, images, approval payloads, command
// arguments, output, retry settings or permission data here.
func resultPreview(entries []HistoryEntry) []byte {
	var preview []HistoryEntry
	remaining := runPreviewBytes
	for i := len(entries) - 1; i >= 0 && remaining > 0 && len(preview) < runPreviewEntries; i-- {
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

// Pending questions are separate from the bounded preview. Store only
// references, so resolving one after a restart cannot bypass an earlier one.
type savedQuestion struct {
	ID    string `json:"id"`
	Since int64  `json:"since,omitempty"`
}

type savedRun struct {
	RunOverview
	Questions []savedQuestion `json:"pending_questions,omitempty"`
}

func (r *ChatRun) openQuestions(turn string) []savedQuestion {
	r.mu.Lock()
	defer r.mu.Unlock()
	var questions []savedQuestion
	for i := len(r.state.Entries) - 1; i >= 0; i-- {
		e := r.state.Entries[i]
		if e.Kind == "user" {
			break
		}
		if e.TurnID == turn && e.ID != "" && e.Delivery == "async" && len(e.Questions) > 0 {
			questions = append(questions, savedQuestion{ID: e.ID, Since: r.monitor.waiting[e.ID]})
		}
	}
	return questions
}

// Cached snapshots are evidence, never provider handles. Older versions
// can contain stale controller flags or absolute file paths.
func (row *RunOverview) restoreReceipt() {
	row.CanStop, row.CanRetry, row.HasLog = false, false, false
	row.Approvals, row.Entries, row.Output, row.Plan = nil, nil, "", ""
	row.ApprovalNote = ""
	if !terminalStep(row.Status) {
		row.Status, row.Error = "unknown", "连接中断，状态待确认"
	}
	if row.Status != "completed" || row.RequestKind != "question" || row.RequestID == "" {
		row.RequestID, row.RequestKind, row.WaitingSince, row.Attention = "", "", 0, nil
	}
	for i, title := range row.Attention {
		row.Attention[i] = redactExecutionText(title)
	}
	for i, child := range row.Children {
		row.Children[i].Path = redactExecutionText(child.Path)
		row.Children[i].Model = redactExecutionText(child.Model)
		row.Children[i].Summary = cardExcerpt(redactExecutionText(child.Summary))
	}
	for i, step := range row.Steps {
		row.Steps[i].Label = redactExecutionText(step.Label)
		if step.Kind == "command" {
			// Legacy receipts stored an executable, never the actual command.
			row.Steps[i].Label = ""
			if step.Action == "" {
				row.Steps[i].Action = "command"
			}
		}
	}
	if len(row.Files) > 0 {
		if row.Cwd != "" {
			row.roots = []runRoot{{dir: executionPath(row.Cwd)}}
		}
		files := row.Files[:0]
		seen := map[[2]string]bool{}
		for _, file := range row.Files {
			f, ok := row.resolveChange(HistoryEntry{}, file)
			if !ok || f.Path == "" {
				row.ChangeScopeUnknown = true
				continue
			}
			f.BindingID = file.BindingID
			key := [2]string{f.BindingID, f.Path}
			if !seen[key] {
				files = append(files, f)
				seen[key] = true
			}
		}
		row.Files = files
		row.roots = nil
	}
}

// A terminal provider event can reach the UI before the receipt's first
// unread generation is committed. Arm this barrier before any driver events.
// It is released before optional predictions and again (idempotently) on
// driver cleanup, even if the store write fails.
func (a *Service) beginRunRecording(r *ChatRun) func() {
	r.mu.Lock()
	r.monitor.recording = make(chan struct{})
	r.mu.Unlock()
	return func() { a.finishRun(r) }
}

func (r *ChatRun) finishRecording() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.monitor.recording != nil {
		close(r.monitor.recording)
		r.monitor.recording = nil
	}
}

func (a *Service) recordRun(r *ChatRun, starting bool) {
	if !starting {
		defer r.finishRecording()
	}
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
	if !starting {
		if row.Status == "failed" || row.Status == "errored" {
			row.Error = row.cardText
		} else {
			row.Summary = row.cardText
		}
	}
	row.Title = redactExecutionText(row.Title)
	row.Branch = redactExecutionText(row.Branch)
	row.ReadOnly, row.CanRetry, row.CanStop, row.CanSteer, row.HasLog = false, false, false, false, false
	// Search terms and test selectors are transient command arguments.
	for i, step := range row.Steps {
		if step.Kind == "command" {
			row.Steps[i].Label = ""
		}
	}
	saved := savedRun{RunOverview: row}
	if row.Status == "completed" && row.RequestKind == "question" {
		saved.Questions = r.openQuestions(row.TurnID)
	}
	receipt.Snapshot, err = json.Marshal(saved)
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
	Summary   bool
}

// RunSnapshots merges live data with saved per-turn receipts. Never attach an
// old receipt, approval or tail to the next run in the same conversation.
func (a *Service) RunSnapshots(ctx context.Context, q RunQuery) ([]RunOverview, error) {
	receipts, err := a.Execution.Store.RunReceipts(ctx, q.Agent, q.ID, q.History, q.Summary)
	if err != nil {
		return nil, err
	}
	var out []RunOverview
	live := map[string]*ChatRun{}
	for _, r := range a.runList() {
		// Terminal handoffs have no provider turn or durable acceptance.
		if r.handoff && !q.Summary {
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
		selected := !q.Summary && q.Agent == receipt.Session && q.ID == receipt.ID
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
			// Only admission placeholders lack both a read time and an
			// unread bit. Refresh this identity after any in-flight write,
			// including one completed during the directory scan above.
			if terminalStep(row.Status) && !receipt.Unread && receipt.ReadAt == 0 {
				r.mu.Lock()
				pending := r.monitor.recording
				r.mu.Unlock()
				if pending != nil {
					select {
					case <-pending:
					case <-ctx.Done():
						return nil, ctx.Err()
					}
				}
				latest, err := a.Execution.Store.RunReceipts(ctx, row.Session, row.ID, true, true)
				if err != nil {
					return nil, err
				}
				if len(latest) != 1 || latest[0].Admitted != receipt.Admitted || latest[0].Identity != receipt.Identity {
					continue
				}
				latest[0].DispatchRequest = receipt.DispatchRequest
				receipt = latest[0]
			}
		} else {
			var saved savedRun
			if err = json.Unmarshal(receipt.Snapshot, &saved); err != nil {
				return nil, err
			}
			row = saved.RunOverview
			row.restoreReceipt()
			row.CanSteer = false
			row.cardText, row.Summary = cardExcerpt(redactExecutionText(row.Summary)), ""
			if row.Status == "failed" || row.Status == "errored" {
				row.cardText = cardExcerpt(redactExecutionText(row.Error))
			}
			row.Error = redactExecutionText(row.Error)
			if row.ID != receipt.ID || row.Session != receipt.Session {
				continue
			}
			if selected && len(receipt.Preview) > 0 {
				if err = json.Unmarshal(receipt.Preview, &row.Entries); err != nil {
					return nil, err
				}
				row.Entries = runEntries(row.Entries, RunOverview{})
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
					for _, q := range saved.Questions {
						status := statuses[store.AsyncQuestionKey{Turn: row.TurnID, Item: q.ID}]
						if q.ID != "" && status != "accepted" && status != "skipped" {
							row.RequestID, row.RequestKind, row.WaitingSince = q.ID, "question", q.Since
							break
						}
					}
				}
				if selected && r == nil && row.Provider == model.ProviderCodex && !receipt.Reviewed && !row.ReadOnly && !a.Execution.ReadOnlySessions && row.RequestID != "" && row.TurnID != "" {
					a.restoreSelectedQuestion(ctx, &row, statuses[store.AsyncQuestionKey{Turn: row.TurnID, Item: row.RequestID}])
				}
			}
		}
		if row.Provider == model.ProviderCodexCloud && receipt.Identity == "" {
			continue
		}
		row.admitted = receipt.Admitted
		row.DispatchRequest = receipt.DispatchRequest
		receipt.Historical = receipt.Historical || r != nil && r.monitor.admitted > receipt.Admitted
		row.applyLifecycle(receipt)
		row.Historical = !row.visible(time.Now().Unix())
		if row.Historical && !q.History {
			continue
		}
		if row.Historical {
			row.CanSteer, row.CanStop, row.CanRetry, row.ReadOnly = false, false, false, true
			row.RequestID, row.RequestKind, row.WaitingSince, row.Attention, row.Approvals = "", "", 0, nil, nil
			row.ApprovalNote = ""
		}
		if q.Summary {
			if row.Status == "failed" || row.Status == "errored" {
				row.Error = row.cardText
			} else {
				row.Summary = row.cardText
			}
			row.Entries, row.Approvals, row.Output, row.Plan = nil, nil, "", ""
		} else if q.Cards && !selected && !row.Historical {
			if row.Review == "pending" {
				row.Summary = row.cardText
			} else if row.Status == "failed" || row.Status == "errored" {
				row.Error = row.cardText
			}
		}

		if row.Title == "" || !row.Historical && receipt.Name != "" {
			row.Title = receipt.Name
		}
		if row.Title == "" {
			row.Title = row.Session
		}
		row.ProjectID, row.Project, row.CloudEnvironment = receipt.ProjectID, receipt.Project, receipt.Cloud
		row.ReadOnly = row.ReadOnly || a.Execution.ReadOnlySessions
		row.Title = redactExecutionText(row.Title)
		row.Branch = redactExecutionText(row.Branch)
		row.Project = redactExecutionText(row.Project)
		if q.Agent != row.Session || q.ID != row.ID {
			for i := range row.Files {
				row.Files[i].Patch = ""
			}
		}
		if row.StepCount == 0 {
			row.StepCount = len(row.Steps)
		}
		out = append(out, row)
	}
	return out, nil
}

// An earlier pending question can fall outside the saved tail. Recover only
// its public fields, keeping the newest entries that still fit the preview.
func (a *Service) restoreSelectedQuestion(ctx context.Context, row *RunOverview, status string) {
	if slices.ContainsFunc(row.Entries, func(e HistoryEntry) bool {
		return e.TurnID == row.TurnID && e.ID == row.RequestID && e.Delivery == "async" && len(e.Questions) > 0
	}) {
		return
	}
	q, err := a.pendingAsyncQuestion(ctx, row.Session, row.RequestID, row.TurnID)
	if err != nil || q.TurnStatus != "" && q.TurnStatus != "completed" {
		return
	}
	entry := HistoryEntry{ID: q.ID, TurnID: q.TurnID, Kind: "assistant", Delivery: "async", QuestionStatus: status, Questions: publicQuestions(q.Questions)}
	data, err := json.Marshal(entry)
	if err != nil || len(data)+2 > runPreviewBytes {
		return
	}
	remaining := runPreviewBytes - len(data) - 2
	first := len(row.Entries)
	for first > 0 && len(row.Entries)-first < runPreviewEntries-1 {
		data, err := json.Marshal(row.Entries[first-1])
		if err != nil || len(data)+1 > remaining {
			break
		}
		remaining -= len(data) + 1
		first--
	}
	row.Entries = append([]HistoryEntry{entry}, row.Entries[first:]...)
}

func (a *Service) currentAsyncRun(ctx context.Context, session, id, turn, item string) bool {
	rows, err := a.RunSnapshots(ctx, RunQuery{Agent: session, ID: id, Summary: true})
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
	rows, err := a.RunSnapshots(r.Context(), RunQuery{Agent: input.Session, ID: input.ID, Summary: true})
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	for _, row := range rows {
		if input.Kind != "" && input.Kind != "agent" || input.TurnID != "" && row.TurnID != input.TurnID || row.Session != input.Session || row.ID != input.ID || row.Review != "pending" || row.ReadOnly || row.Status != "completed" || row.RequestID != "" {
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
