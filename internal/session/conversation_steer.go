package session

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
)

type SteerTurnInput struct {
	// Run center forwards only to the exact live, unblocked turn in its preview.
	RequireLive bool     `json:"require_live,omitempty"`
	Text        string   `json:"text"`
	Images      []string `json:"images"`
	RequestID   string   `json:"request_id"`
	RunID       string   `json:"run_id,omitempty"`
	TurnID      string   `json:"turn_id"`
}

var errSteerPending = errors.New("supplement delivery pending")

func (a *Service) ChatSteerHandler(w http.ResponseWriter, r *http.Request) {
	var input SteerTurnInput
	if !httpx.DecodeLimit(w, r, &input, chatRequestLimit) {
		return
	}
	state, err := a.SteerTurn(r.Context(), r.PathValue("session"), input)
	if errors.Is(err, errSteerPending) {
		httpx.WriteJSON(w, 200, map[string]any{"chat": state, "accepted": "", "pending": true})
		return
	}
	if err != nil {
		writeConversationError(w, err)
		return
	}
	httpx.WriteJSON(w, 200, map[string]any{"chat": state, "accepted": input.RequestID})
}

// SteerTurn durably reserves the input before sending to the identified turn.
// Any ambiguous result leaves the receipt pending across restarts.
func (a *Service) SteerTurn(ctx context.Context, session string, input SteerTurnInput) (ChatState, error) {
	releaseControl := a.lockSessionControl(session)
	defer func() {
		if releaseControl != nil {
			releaseControl()
		}
	}()
	input.Text = strings.TrimSpace(input.Text)
	if input.RequestID == "" || len(input.RequestID) > 100 || input.TurnID == "" || len(input.TurnID) > 200 || (input.Text == "" && len(input.Images) == 0) || len(input.Text) > 64000 {
		return ChatState{}, conversationFailure(400, "", "请输入补充消息并提供当前轮次及发送标识")
	}
	if err := validateChatImages(input.Images); err != nil {
		return ChatState{}, conversationFailure(400, "", err.Error())
	}
	record, err := a.resolveSession(ctx, session)
	if err != nil {
		return ChatState{}, err
	}
	if a.Execution.ReadOnlySessions {
		return ChatState{}, conversationFailure(403, "", "对话只读")
	}
	if record.Provider == model.ProviderCursor {
		return ChatState{}, conversationFailure(400, "", model.ProviderName(record.Provider)+" 对话暂不支持运行中补充引导，请等待本轮完成或停止后发送")
	}
	raw, _ := json.Marshal(input)
	fingerprint := fmt.Sprintf("%x", sha256.Sum256(raw))
	previous, status, err := a.Execution.Store.InputReceipt(ctx, record.ID, input.RequestID)
	run := a.ChatFor(record.ID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return ChatState{}, conversationStorageFailure(err)
	}
	if err == nil {
		if previous != fingerprint {
			return ChatState{}, conversationFailure(409, "input_mismatch", "发送标识已用于其他补充消息")
		}
		if status != "accepted" {
			return ChatState{}, conversationFailure(409, "input_uncertain", "补充消息的投递结果未确认，请查看历史后再操作，不会自动重复投递")
		}
		state := ChatState{Status: "idle", Entries: []HistoryEntry{}, Approvals: []ChatApproval{}}
		if run != nil {
			state = run.snapshot()
		}
		return state, nil
	}
	if run == nil {
		return ChatState{}, conversationFailure(409, "", "本轮已结束，请作为下一条消息发送")
	}
	state := run.snapshot()
	if input.RunID != "" && state.ID != input.RunID {
		return ChatState{}, conversationFailure(409, "", "当前运行已变化，请重新确认")
	}
	if input.RequireLive {
		run.mu.Lock()
		valid := input.RunID != "" && a.canSteerLiveLocked(run, run.state)
		run.mu.Unlock()
		if !valid {
			return ChatState{}, conversationFailure(409, "", "当前运行无法接收补充消息，请重新确认")
		}
	}
	if !state.Busy || state.TurnID != input.TurnID || (state.Status != "running" && state.Status != "waiting") {
		return ChatState{}, conversationFailure(409, "", "当前轮次已变化，请刷新状态后发送")
	}
	if model.IsPiProvider(record.Provider) {
		if err := a.steerPi(ctx, run, input, fingerprint); err != nil {
			return ChatState{}, err
		}
		return run.snapshot(), nil
	}
	if record.Provider == model.ProviderAgy || record.Provider == model.ProviderOpenCode {
		done, err := a.submitAgySteer(ctx, run, input, fingerprint)
		if err != nil {
			return ChatState{}, err
		}
		releaseControl()
		releaseControl = nil
		timer := time.NewTimer(15 * time.Second)
		defer timer.Stop()
		select {
		case err := <-done:
			return run.snapshot(), err
		case <-ctx.Done():
			return ChatState{}, uncertainAgySteer()
		case <-timer.C:
			return run.snapshot(), errSteerPending
		}
	}
	run.mu.Lock()
	client, _ := run.connection.(codex.LiveClient)
	run.mu.Unlock()
	if client == nil {
		return ChatState{}, conversationFailure(409, "", "对话仍在连接，请稍后发送")
	}
	if err := a.Execution.Store.ReserveInput(ctx, record.ID, input.RequestID, fingerprint); err != nil {
		return ChatState{}, conversationStorageFailure(err)
	}
	if err := steerCodex(ctx, client, record.ID, input.TurnID, input.RequestID, input.Text, input.Images); err != nil {
		return ChatState{}, conversationFailure(409, "input_uncertain", "补充消息未确认，请检查历史后再操作；草稿已保留")
	}
	if err := a.Execution.Store.AcceptInput(context.WithoutCancel(ctx), record.ID, input.RequestID); err != nil {
		return ChatState{}, conversationStorageFailure(err)
	}
	run.change(func(s *ChatState) { s.AcceptedInputs = append(s.AcceptedInputs, input.RequestID) })
	return run.snapshot(), nil
}

// This stricter policy is shared by the board and the forwarding endpoint.
// A draft must never answer an approval or implicitly start another turn.
func (a *Service) canSteerLiveLocked(run *ChatRun, state ChatState) bool {
	return a.Execution != nil && !a.Execution.ReadOnlySessions && state.Busy && state.Status == "running" &&
		state.ID != "" && state.TurnID != "" && !state.External && state.Blocked == "" &&
		!run.stopRequested && !run.handoff && len(state.Approvals) == 0 &&
		pendingQuestion(state.Entries) == nil && a.providerCapabilities(run.provider).Steer
}
