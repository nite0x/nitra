package session

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/nite0x/nitra/internal/apitypes"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
)

type CreateSessionInput = apitypes.CreateSessionInput

const agyCreationTimeoutCode = "agy_creation_timeout"

var (
	errAgyCreationTimeout = errors.New("agy 创建对话超时，首条消息尚未发送。请先刷新对话列表，确认后再新建对话。")
	errCreationUncertain  = errors.New("上次创建结果未确认，为避免重复创建请先刷新对话列表检查")
	errCreationMismatch   = errors.New("创建标识已用于其他消息或工作目录")
)

func creationFingerprint(in CreateSessionInput) string {
	raw, _ := json.Marshal(in)
	return fmt.Sprintf("%x", sha256.Sum256(raw))
}

func (a *Service) createdSessionID(ctx context.Context, key, fingerprint string) (string, error) {
	id, previous, err := a.Execution.Store.CreationReceipt(ctx, key)
	if err != nil {
		return "", err
	}
	if fingerprint != "" && previous != "" && previous != fingerprint {
		return "", errCreationMismatch
	}
	if id == "" {
		code, err := a.Execution.Store.CreationFailureCode(ctx, key)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return "", err
		}
		if code == agyCreationTimeoutCode {
			return "", errAgyCreationTimeout
		}
		return "", errCreationUncertain
	}
	return id, nil
}

// A lost creation response must be recovered without replaying the POST.
func (a *Service) CreationReceiptHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	key := r.PathValue("request")
	release := a.lockControlKey("create:" + key)
	defer release()
	id, err := a.createdSessionID(r.Context(), key, "")
	switch {
	case err == nil:
		a.WriteCreatedSession(w, id, http.StatusOK)
	case errors.Is(err, errAgyCreationTimeout):
		httpx.WriteErrorCode(w, 503, agyCreationTimeoutCode, err.Error())
	case errors.Is(err, sql.ErrNoRows), errors.Is(err, errCreationUncertain):
		httpx.WriteErrorCode(w, 409, "creation_uncertain", errCreationUncertain.Error())
	default:
		httpx.DbError(w, err)
	}
}

func (a *Service) NewSessionHandler(w http.ResponseWriter, r *http.Request) {
	var input CreateSessionInput
	if !httpx.DecodeLimit(w, r, &input, chatRequestLimit) {
		return
	}
	if httpx.IsBrowser(r) {
		if input.Cwd != "" && input.Project == "" || input.NitraAssistant || input.Purpose != "" || input.CloudEnvironment != "" || input.Settings.Permission == "full" {
			httpx.WriteError(w, 403, "请使用已登记的项目或无项目模式，并保留受管权限")
			return
		}
		for _, binding := range input.Bindings {
			if binding.ProjectID == "" {
				httpx.WriteError(w, 403, "请使用已登记的项目")
				return
			}
		}
		if input.Settings.Permission == "" {
			input.Settings.Permission = "ask"
		}
	}
	logger := httpx.RequestLogger(r.Context()).With("creation_request_id", input.RequestID, "provider", model.NormalizeProvider(input.Provider))
	result, err := a.CreateSession(r.Context(), input)
	if err != nil {
		var failure *conversationError
		if errors.As(err, &failure) {
			logger.Warn("Conversation creation failed", "code", failure.code, "status", failure.status)
		}
		writeConversationError(w, err)
		return
	}
	logger.Info("Conversation creation accepted", "session_id", result.SessionID, "status", result.Status)
	a.WriteCreatedSession(w, result.SessionID, result.Status)
}

func (a *Service) WriteCreatedSession(w http.ResponseWriter, session string, status int) {
	s, err := a.Execution.Store.Session(session)
	if err != nil {
		httpx.WriteError(w, 409, "已创建的对话记录不可用，请刷新后检查")
		return
	}
	s.Available = true
	chat := ChatState{Status: "idle", Entries: []HistoryEntry{}, Approvals: []ChatApproval{}}
	if run := a.ChatFor(session); run != nil {
		chat = run.snapshot()
	}
	httpx.WriteJSON(w, status, map[string]any{"session": s, "chat": chat})
}
