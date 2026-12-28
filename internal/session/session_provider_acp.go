package session

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
)

func (a *Service) startACPSession(startup context.Context, provider, key, fingerprint string, input CreateSessionInput, execution executionContext) (*ChatRun, int, error) {
	if a.Execution.Remote != nil {
		return nil, 501, fmt.Errorf("暂不支持在远端 WSL 环境启动 %s 对话", model.ProviderName(provider))
	}
	plan := execution.plan
	ctx, cancel := context.WithCancel(context.WithoutCancel(startup))
	stopStartupCancellation := context.AfterFunc(startup, cancel)
	defer stopStartupCancellation()
	// ACP has no isolated directory grant. Preserve approved associations as
	// reference metadata and start only in the selected execution directory.
	plan.AdditionalDirectories = nil
	flags := a.acpFlags(provider, input.Settings.Permission, plan.AdditionalDirectories)
	connCtx, connCancel := context.WithCancel(context.Background())
	stopConnStartup := context.AfterFunc(startup, connCancel)
	defer stopConnStartup()
	c, _, err := a.openACP(connCtx, provider, flags...)
	if err != nil {
		connCancel()
		cancel()
		if provider == model.ProviderAgy && (acpTimedOut(err) || errors.Is(startup.Err(), context.DeadlineExceeded)) {
			return nil, 503, errAgyCreationTimeout
		}
		return nil, 503, err
	}
	keep := false
	c = acp.InspectPrompts(c, &a.PromptInspector, "")
	defer func() {
		if !keep {
			c.Close()
			connCancel()
			cancel()
		}
	}()
	if err := a.Execution.Store.ReserveCreation(ctx, key, fingerprint); err != nil {
		return nil, 500, err
	}
	params := map[string]any{
		"cwd":        plan.Cwd,
		"mcpServers": []any{},
	}
	if len(plan.AdditionalDirectories) > 0 {
		params["additionalDirectories"] = plan.AdditionalDirectories
	}
	var setup acp.SessionSetupResult
	// Antigravity boots its backend and fetches cloud account/model information
	// during session/new, not initialize. Use the bounded creation startup context
	// so a cold boot is not killed by a shorter per-call timeout. The connection
	// keeps its separate lifetime after startup transfers to the first turn.
	if err := c.Call(startup, "session/new", params, &setup); err != nil || setup.SessionID == "" {
		msg := model.ProviderName(provider) + " 创建结果未确认，请刷新对话列表检查后再操作"
		if acp.IsAuthRequired(err) {
			msg = acpLoginAdvice(provider)
		} else if acpTimedOut(err) || errors.Is(startup.Err(), context.DeadlineExceeded) {
			if provider == model.ProviderAgy {
				// session/new may have created an empty upstream session. session/prompt
				// has not run, so retain the reservation and record only that known outcome.
				if saveErr := a.Execution.Store.SaveCreationFailure(context.WithoutCancel(startup), key, agyCreationTimeoutCode); saveErr != nil {
					httpx.RequestLogger(startup).Warn("Could not record agy creation timeout", "error", saveErr)
				}
				return nil, 503, errAgyCreationTimeout
			}
			msg = model.ProviderName(provider) + " 创建会话超时，初始化未在启动时限内完成；创建结果未确认，请刷新对话列表检查后再操作"
		} else if err != nil {
			msg = model.ProviderName(provider) + " 创建对话失败：" + err.Error()
		}
		return nil, 503, errors.New(msg)
	}
	releaseSession := a.lockControlKey("session:" + setup.SessionID)
	defer releaseSession()

	now := time.Now().Unix()
	name := initialSessionTitle(input.Text)
	rec := model.Session{
		ID:          setup.SessionID,
		Provider:    provider,
		Name:        name,
		TitleSource: "initial",
		Permission:  input.Settings.Permission,
		Cwd:         plan.Cwd,
		CreatedAt:   now,
		UpdatedAt:   now,
		Source:      "workbench",
	}
	if err := a.Execution.Store.SaveCreatedSession(ctx, key, rec, execution.bindings); err != nil {
		return nil, 500, err
	}
	run := &ChatRun{
		provider:   provider,
		session:    rec.ID,
		cwd:        rec.Cwd,
		connection: c,
		cancel:     cancel,
		finished:   make(chan struct{}),
		settings:   input.Settings,
		state:      ChatState{ID: input.RequestID, Status: "starting", Busy: true, Entries: []HistoryEntry{}, Approvals: []ChatApproval{}},
	}
	run.state.Notice = a.unsupportedInstructionsNotice(ctx)
	if input.Purpose == "" {
		run.rememberPrompt(plan, input.Text, input.Images)
	}
	run.reviewPolicy = requestedReviewPolicy(ctx, input.ReviewPolicy)
	if err := a.publishRun(run); err != nil {
		return nil, 503, err
	}
	if !stopStartupCancellation() || !stopConnStartup() {
		connCancel()
		cancel()
	}
	keep = true
	go a.driveACPTurn(ctx, run, plan, &acpTurnInit{setup: setup, connCancel: connCancel}, turnPrompt{text: input.Text, images: input.Images})
	return run, 202, nil
}
