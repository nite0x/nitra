package session

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
)

func (a *Service) forkBindings(source, target string) ([]model.SessionProjectBinding, error) {
	managed, err := a.Execution.Store.SessionBindingsManaged(source)
	if err != nil || !managed {
		return nil, err
	}
	bindings, err := a.Execution.Store.SessionBindings(source)
	if err != nil {
		return nil, err
	}
	for i := range bindings {
		bindings[i].ID = ""
		bindings[i].SessionID = target
		bindings[i].CreatedAt, bindings[i].UpdatedAt = 0, 0
	}
	return bindings, nil
}

// The caller holds the source session control lock. Reserve the request before
// the provider mutation so a lost acknowledgement never replays a fork.
func (a *Service) forkAgy(w http.ResponseWriter, r *http.Request, record model.Session, request, turn string) {
	providerName := model.ProviderName(record.Provider)
	if strings.TrimSpace(request) == "" || len(request) > 100 || turn != "" {
		httpx.WriteError(w, 400, providerName+" 仅支持分叉完整对话，请提供分叉请求标识")
		return
	}
	key := "fork:" + record.ID + ":" + request
	if id, err := a.createdSessionID(r.Context(), key, ""); err == nil {
		a.WriteCreatedSession(w, id, 200)
		return
	} else if errors.Is(err, errCreationUncertain) {
		httpx.WriteError(w, 409, "上次分叉结果未确认，请先刷新对话列表检查")
		return
	} else if !errors.Is(err, sql.ErrNoRows) {
		httpx.DbError(w, err)
		return
	}
	if a.Execution.Remote != nil || record.Archived || a.ChatBusy(record.ID) {
		httpx.WriteError(w, 409, "请在本机对已结束且未归档的对话进行分叉")
		return
	}
	ctx, end, err := a.beginCreationWithTimeout(r.Context(), 2*time.Minute)
	if err != nil {
		writeConversationError(w, runAdmissionFailure(err))
		return
	}
	defer end()
	c, init, err := a.openACP(ctx, record.Provider, a.acpFlags(record.Provider, "ask", nil)...)
	if err != nil {
		httpx.WriteError(w, 503, err.Error())
		return
	}
	var childID string
	defer func() { acp.CloseSession(c, childID, childID != "" && acp.ClientAlive(c)) }()
	if !init.AgentCapabilities.SessionCapabilities.SupportsFork() {
		httpx.WriteError(w, 400, "当前 "+providerName+" 版本未声明分叉能力")
		return
	}
	if err = a.Execution.Store.ReserveCreation(ctx, key, ""); err != nil {
		httpx.DbError(w, err)
		return
	}
	fork, err := acp.ForkSession(ctx, c, record.ID, record.Cwd)
	if err != nil || fork.SessionID == "" || fork.SessionID == record.ID {
		httpx.WriteError(w, 503, providerName+" 分叉结果未确认，请刷新列表检查")
		return
	}
	childID = fork.SessionID
	bindings, err := a.forkBindings(record.ID, fork.SessionID)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	base := []rune(record.Name)
	if len(base) == 0 {
		base = []rune("对话")
	}
	now := time.Now().Unix()
	child := model.Session{
		ID: childID, Provider: record.Provider, Cwd: record.Cwd, Permission: record.Permission,
		AdditionalDirectories: record.AdditionalDirectories, Name: string(base[:min(155, len(base))]) + " · 分叉",
		TitleSource: "initial", Source: "workbench", CreatedAt: now, UpdatedAt: now,
	}
	if err = a.Execution.Store.SaveCreatedSession(context.WithoutCancel(ctx), key, child, bindings); err != nil {
		httpx.DbError(w, err)
		return
	}
	a.WriteCreatedSession(w, child.ID, 200)
}
