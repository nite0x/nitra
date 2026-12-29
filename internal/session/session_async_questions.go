package session

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/apitypes"
	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/store"
)

// Async questions are agent messages, not outstanding JSON-RPC requests.
// Their answers are ordinary user input delivered with turn/steer or turn/start.
type asyncUserInputQuestion struct {
	Title   string   `json:"title"`
	Options []string `json:"options"`
}

func asyncChatQuestions(questions []asyncUserInputQuestion) []ChatQuestion {
	result := make([]ChatQuestion, 0, len(questions))
	for i, q := range questions {
		question := ChatQuestion{ID: strconv.Itoa(i), Header: fmt.Sprintf("问题 %d", i+1), Question: q.Title, IsOther: true}
		for _, label := range q.Options {
			question.Options = append(question.Options, struct {
				Label       string `json:"label"`
				Description string `json:"description"`
			}{Label: label})
		}
		result = append(result, question)
	}
	return result
}

func (a *Service) decorateAsyncQuestions(ctx context.Context, session string, entries []HistoryEntry) error {
	var statuses map[store.AsyncQuestionKey]string
	for i := range entries {
		e := &entries[i]
		if e.Delivery != "async" || len(e.Questions) == 0 {
			continue
		}
		if statuses == nil {
			var err error
			statuses, err = a.Execution.Store.AsyncAnswerStatuses(ctx, session)
			if err != nil {
				return err
			}
		}
		e.QuestionStatus = statuses[store.AsyncQuestionKey{Item: e.ID, Turn: e.TurnID}]
	}

	return nil
}

// A later user message answers/supersedes older async questions, including
// answers typed in native Codex. Turn completion alone does not clear them.
func (a *Service) pendingAsyncQuestion(ctx context.Context, session, item, turn string) (HistoryEntry, error) {
	check := func(entries []HistoryEntry) (HistoryEntry, bool, error) {
		for i := len(entries) - 1; i >= 0; i-- {
			e := entries[i]
			if e.Kind == "user" {
				return HistoryEntry{}, true, fmt.Errorf("此问询已有后续消息，请刷新后继续")
			}
			if e.ID == item && e.TurnID == turn && e.Delivery == "async" && len(e.Questions) > 0 {
				return e, true, nil
			}
		}
		return HistoryEntry{}, false, nil
	}
	if run := a.ChatFor(session); run != nil {
		snapshot := run.snapshot()
		if snapshot.Busy {
			if entry, found, err := check(snapshot.Entries); found {
				return entry, err
			}
		}
	}
	c, err := a.openSessions(ctx)
	if err != nil {
		return HistoryEntry{}, err
	}
	defer c.Close()
	s, err := codex.ReadSession(c, session)
	if err != nil {
		return HistoryEntry{}, err
	}
	cursor, seen := "", map[string]bool{}
	for {
		page, err := readSessionHistory(c, s, cursor)
		if err != nil {
			return HistoryEntry{}, err
		}
		if entry, found, err := check(page.Entries); found {
			return entry, err
		}
		if page.NextCursor == nil || *page.NextCursor == "" || seen[*page.NextCursor] {
			return HistoryEntry{}, fmt.Errorf("问询不可用，请刷新对话历史")
		}
		cursor, seen[*page.NextCursor] = *page.NextCursor, true
	}
}

// The provider retains questions even after an unsuccessful turn. Only a
// running owner or a completed turn can still receive an answer. Native
// history can have no local receipt, so distinguish absence from failure.
func (a *Service) canAnswerAsyncQuestion(ctx context.Context, session string, current ChatState, question HistoryEntry) bool {
	if current.Busy {
		return current.TurnID == question.TurnID && (current.Status == "running" || current.Status == "waiting")
	}
	if current.Status == "unknown" || question.TurnStatus != "" && question.TurnStatus != "completed" {
		return false
	}
	if current.ID != "" && current.TurnID == question.TurnID {
		return current.Status == "completed"
	}
	receipts, err := a.Execution.Store.TurnReceipts(ctx, session, []string{question.TurnID})
	if err != nil {
		return false
	}
	raw, ok := receipts[question.TurnID]
	if !ok {
		return true
	}
	var saved RunOverview
	return current.ID == "" && json.Unmarshal(raw, &saved) == nil && saved.Status == "completed" &&
		a.currentAsyncRun(ctx, session, saved.ID, question.TurnID, question.ID)
}

func (a *Service) AsyncQuestionHandler(w http.ResponseWriter, r *http.Request) {
	if a.Execution.ReadOnlySessions {
		httpx.WriteError(w, http.StatusMethodNotAllowed, "当前环境为只读模式。")
		return
	}
	releaseControl := a.lockSessionControl(r.PathValue("session"))
	defer releaseControl()
	var input apitypes.RunQuestionRequest
	if !httpx.Decode(w, r, &input) {
		return
	}
	if input.ItemID == "" || len(input.ItemID) > 200 || input.TurnID == "" || len(input.TurnID) > 200 || (input.Decision != "accept" && input.Decision != "decline") {
		httpx.WriteError(w, 400, "问询或回答无效")
		return
	}
	record, ok := a.requestSession(w, r)
	if !ok {
		return
	}
	// The conversation and Run center can submit the same answer. The
	// optional live-run precondition must not change its durable fingerprint.
	expectedRun := input.RunID
	input.RunID = ""
	raw, _ := json.Marshal(input)
	fingerprint := fmt.Sprintf("%x", sha256.Sum256(raw))
	requestID := fmt.Sprintf("async-%x", sha256.Sum256([]byte(record.ID+"\x00"+input.TurnID+"\x00"+input.ItemID)))
	state := func() ChatState {
		if run := a.ChatFor(record.ID); run != nil {
			return run.snapshot()
		}
		return ChatState{Status: "idle", Entries: []HistoryEntry{}, Approvals: []ChatApproval{}}
	}
	if expectedRun != "" {
		current := state()
		matches := current.ID == expectedRun && current.TurnID == input.TurnID
		if current.ID == "" {
			matches = a.currentAsyncRun(r.Context(), record.ID, expectedRun, input.TurnID, input.ItemID)
		}
		if !matches {
			httpx.WriteErrorCode(w, 409, "stale_run", "页面运行已变化，请重新打开对话后重试")
			return
		}
	}
	key := store.AsyncQuestionKey{Item: input.ItemID, Turn: input.TurnID}
	previous, status, err := a.Execution.Store.AsyncAnswer(r.Context(), record.ID, key)
	if err == nil {
		if previous != fingerprint {
			httpx.WriteError(w, 409, "此问询已提交其他回答，请刷新历史")
		} else if status == "pending" {
			httpx.WriteError(w, 409, "回答的投递结果未确认，请查看历史后再操作，不会重复投递")
		} else {
			httpx.WriteJSON(w, 200, state())
		}
		return
	}
	if !errors.Is(err, sql.ErrNoRows) {
		httpx.DbError(w, err)
		return
	}
	question, err := a.pendingAsyncQuestion(r.Context(), record.ID, input.ItemID, input.TurnID)
	if err != nil {
		httpx.WriteError(w, 409, err.Error())
		return
	}
	if _, err := questionReply(question.Questions, TurnApprovalInput{Decision: input.Decision, Answers: input.Answers}); err != nil {
		httpx.WriteError(w, 400, err.Error())
		return
	}
	parts := []string{"回答之前的问询："}
	for _, q := range question.Questions {
		parts = append(parts, q.Question+"\n"+strings.TrimSpace(strings.Join(input.Answers[q.ID], "\n")))
	}
	text := strings.Join(parts, "\n\n")
	if len(text) > 64000 {
		httpx.WriteError(w, 400, "回答内容过长，请缩短后提交")
		return
	}
	current := state()
	if record.Archived || !a.canAnswerAsyncQuestion(r.Context(), record.ID, current, question) {
		httpx.WriteError(w, 409, "当前暂不能提交回答，请稍后重试")
		return
	}
	if !current.Busy {
		if external, ok := a.externalActivity(r.Context(), record.ID); ok && (external.Status == "running" || external.Status == "waiting" || external.Status == "unknown" && current.ID == "") {
			httpx.WriteError(w, 409, "请在正在运行此对话的 Codex 窗口回答，或等待本轮结束")
			return
		}
		if err := a.chatTerminalConflict(record.ID); err != nil {
			httpx.WriteError(w, 409, err.Error())
			return
		}
	}
	var plan model.LaunchPlan
	if !current.Busy && input.Decision != "decline" {
		plan, err = a.savedSessionPlan(execution.WithClient(r.Context(), a.Execution.Remote), record)
		if err != nil {
			httpx.WriteError(w, 409, err.Error())
			return
		}
		release, err := a.reserveDirectories(plan)
		if err != nil {
			writeConversationError(w, err)
			return
		}
		defer release()
	}
	status = "pending"
	if input.Decision == "decline" {
		status = "skipped"
	}
	if err := a.Execution.Store.SaveAsyncAnswer(r.Context(), record.ID, key, requestID, fingerprint, status); err != nil {
		httpx.DbError(w, err)
		return
	}
	a.asyncAnswersChanged(record.ID)
	if status == "skipped" {
		httpx.WriteJSON(w, 200, current)
		return
	}
	if current.Busy {
		run := a.ChatFor(record.ID)
		if run == nil {
			httpx.WriteError(w, 409, "回答未确认，请检查历史后再操作；已保留你的选择")
			return
		}
		run.mu.Lock()
		valid := run.state.Busy && !run.stopRequested && run.state.ID == current.ID && run.state.TurnID == current.TurnID
		client, _ := run.connection.(codex.LiveClient)
		run.mu.Unlock()
		if !valid || client == nil || steerCodex(r.Context(), client, record.ID, current.TurnID, requestID, text, nil) != nil {
			httpx.WriteError(w, 409, "回答未确认，请检查历史后再操作；已保留你的选择")
			return
		}
		if err := a.Execution.Store.AcceptAsyncAnswer(context.WithoutCancel(r.Context()), record.ID, requestID); err != nil {
			httpx.DbError(w, err)
			return
		}
		a.asyncAnswersChanged(record.ID)
	} else {
		ctx, cancel := context.WithCancel(context.Background())
		run := &ChatRun{session: record.ID, cwd: plan.Cwd, directoryRoots: uniqueDirectories(append([]string{plan.Cwd}, plan.AdditionalDirectories...)), managedBindings: plan.ManagedBindings, cancel: cancel, finished: make(chan struct{}), asyncRequest: requestID, started: make(chan struct{}), state: ChatState{ID: requestID, Status: "starting", Busy: true, Entries: []HistoryEntry{}, Approvals: []ChatApproval{}}}
		if httpx.IsBrowser(r) {
			run.settings.Permission = "ask"
		}
		if err := a.publishRun(run); err != nil {
			cancel()
			writeRunAdmissionError(w, err)
			return
		}
		go a.driveCodexTurn(ctx, run, plan, nil, turnPrompt{text: text})
		select {
		case <-run.started:
		case <-run.finished:
			// Completion may race with the start acknowledgement. The durable
			// receipt, rather than select ordering, determines delivery success.
			if _, delivered, err := a.Execution.Store.AsyncAnswer(r.Context(), record.ID, key); err != nil || delivered != "accepted" {
				httpx.WriteError(w, 409, "回答未确认："+run.snapshot().Error)
				return
			}
		case <-time.After(30 * time.Second):
			httpx.WriteError(w, 409, "回答仍在连接，请稍后刷新状态确认；不会重复投递")
			return
		case <-r.Context().Done():
			return
		}
	}
	httpx.WriteJSON(w, 200, state())
}

func (a *Service) asyncAnswersChanged(session string) {
	if run := a.ChatFor(session); run != nil {
		run.mu.Lock()
		run.publishChangeLocked()
		run.mu.Unlock()
	}
}
