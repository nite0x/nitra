package session

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/pi"
	"github.com/nite0x/nitra/internal/platform"
)

type piTurnInit struct {
	client      pi.RPCClient
	state       pi.State
	sessionFile string
}

func piPromptImages(images []string) []pi.ImageContent {
	out := make([]pi.ImageContent, 0, len(images))
	for _, image := range images {
		if strings.HasPrefix(image, "data:") {
			parts := strings.SplitN(strings.TrimPrefix(image, "data:"), ";base64,", 2)
			if len(parts) == 2 {
				out = append(out, pi.ImageContent{
					Type:     "image",
					MimeType: parts[0],
					Data:     parts[1],
				})
			}
		}
	}
	return out
}

func (a *Service) piSessionArgs(permission, sessionRef string) []string {
	args := append([]string{}, pi.RPCFlagsForPermission(permission)...)
	if a.piSessionDir != "" {
		args = append(args, "--session-dir", a.piSessionDir)
	}
	if sessionRef != "" {
		args = append(args, "--session", sessionRef)
	}
	return args
}

func (a *Service) startPiSession(startup context.Context, key, fingerprint string, input CreateSessionInput, execCtx executionContext) (*ChatRun, int, error) {
	if a.Execution.Remote != nil {
		return nil, 501, fmt.Errorf("暂不支持在远端 WSL 环境启动 Pi 对话")
	}
	plan := execCtx.plan
	ctx, cancel := context.WithCancel(context.WithoutCancel(startup))
	stopStartupCancel := context.AfterFunc(startup, cancel)
	defer stopStartupCancel()

	plan.AdditionalDirectories = nil
	args := a.piSessionArgs(input.Settings.Permission, "")
	client, err := a.openPi(ctx, plan.Cwd, args...)
	if err != nil {
		cancel()
		return nil, 503, err
	}
	keep := false
	defer func() {
		if !keep {
			client.Close()
			cancel()
		}
	}()

	var state pi.State
	if err := client.Call(startup, map[string]any{"type": "get_state"}, &state); err != nil || state.SessionID == "" {
		msg := "Pi 创建对话失败"
		if err != nil {
			msg += "：" + err.Error()
		} else {
			msg += "：未返回会话标识"
		}
		return nil, 503, errors.New(msg)
	}

	if err := a.Execution.Store.ReserveCreation(ctx, key, fingerprint); err != nil {
		return nil, 500, err
	}

	name := initialSessionTitle(input.Text)
	if name != "" {
		nameCtx, nameCancel := context.WithTimeout(startup, 5*time.Second)
		_ = client.Call(nameCtx, map[string]any{"type": "set_session_name", "name": name}, nil)
		nameCancel()
	}

	releaseSession := a.lockControlKey("session:" + state.SessionID)
	defer releaseSession()

	now := time.Now().Unix()
	rec := model.Session{
		ID:          state.SessionID,
		Provider:    model.ProviderPi,
		Name:        name,
		TitleSource: "initial",
		Permission:  input.Settings.Permission,
		Cwd:         plan.Cwd,
		CreatedAt:   now,
		UpdatedAt:   now,
		Source:      "workbench",
	}
	if err := a.Execution.Store.SaveCreatedSession(ctx, key, rec, execCtx.bindings); err != nil {
		return nil, 500, err
	}

	run := &ChatRun{
		provider:   model.ProviderPi,
		session:    rec.ID,
		cwd:        rec.Cwd,
		connection: client,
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
	if !stopStartupCancel() {
		cancel()
	}
	keep = true
	go a.drivePiTurn(ctx, run, plan, &piTurnInit{client: client, state: state, sessionFile: state.SessionFile}, turnPrompt{text: input.Text, images: input.Images})
	return run, 202, nil
}

func (a *Service) drivePiTurn(ctx context.Context, run *ChatRun, plan model.LaunchPlan, initial *piTurnInit, prompt turnPrompt) {
	defer traceRun(ctx, run)()
	defer a.beginRunRecording(run)()
	defer run.finishLocalTurn()

	if a.Execution.Remote != nil {
		run.fail("暂不支持在远端 WSL 环境运行 Pi 对话")
		return
	}
	if !platform.AbsoluteWorkspacePath(plan.Cwd) {
		run.fail("对话工作目录不可用")
		return
	}
	fileCtx := execution.WithClient(ctx, a.Execution.Remote)
	if info, err := execution.Stat(fileCtx, plan.Cwd, true); err != nil || !info.IsDir() {
		run.fail("对话原工作目录不可用")
		return
	}

	var client pi.RPCClient
	var state pi.State
	var prior []HistoryEntry
	reducer := newPiLiveReducer()
	if initial != nil && initial.client != nil {
		client = initial.client
		state = initial.state
	} else {
		sessionRef := run.session
		if path, err := pi.FindSessionFile(a.piSessionsDir(), run.session); err == nil && path != "" {
			sessionRef = path
			if parsed, err := pi.ReadSessionFile(path); err == nil {
				prior = reducer.loadHistory(parsed)
			}
		}
		var err error
		args := a.piSessionArgs(run.settings.Permission, sessionRef)
		client, err = a.openPi(ctx, plan.Cwd, args...)
		if err != nil {
			run.fail(err.Error())
			return
		}
		run.mu.Lock()
		run.connection = client
		run.mu.Unlock()
		stateCtx, stateCancel := context.WithTimeout(ctx, 15*time.Second)
		err = client.Call(stateCtx, map[string]any{"type": "get_state"}, &state)
		stateCancel()
		if err != nil {
			client.Close()
			run.fail("无法恢复 Pi 对话：" + err.Error())
			return
		}
	}
	defer client.Close()

	if err := applyPiTurnSettings(ctx, client, &state, run.settings); err != nil {
		run.fail(err.Error())
		return
	}
	chatCtx := buildPiChatContext(plan, state, run.settings)

	reducer.startTurn(prompt.text, prompt.images)
	stopping := false
	run.change(func(s *ChatState) {
		if s.Status == "stopping" {
			stopping = true
			return
		}
		run.acpPrior = prior
		s.Context = &chatCtx
		s.TurnID = reducer.currentTurn()
		s.Status = "running"
		s.Entries = reducer.entries()
	})
	if stopping || ctx.Err() != nil {
		run.fail("页面对话已停止，请刷新历史检查进展")
		return
	}

	if err := a.reserveTurnReceipt(ctx, run.session, prompt); err != nil {
		run.fail("无法保存发送回执，请刷新后重试")
		return
	}

	cmd := map[string]any{
		"type":    "prompt",
		"message": prompt.text,
	}
	if imgs := piPromptImages(prompt.images); len(imgs) > 0 {
		cmd["images"] = imgs
	}

	var resp pi.PromptResponse
	a.capturePlanDirectories(ctx, run, plan)
	defer a.directoryFinalizer(run)()
	promptCtx, promptCancel := context.WithTimeout(ctx, 30*time.Second)
	promptErr := client.Call(promptCtx, cmd, &resp)
	promptCancel()

	var aborted, providerCanceled bool
	if promptErr == nil && resp.Disposition != "handled" {
		observeBackground := a.backgroundObserver(ctx, run, plan)
		observeRepo := a.repoObserver(ctx, run.session, plan)
		events := client.Events()
	loop:
		for {
			select {
			case ev, open := <-events:
				if !open {
					run.mu.Lock()
					stopping = run.stopRequested
					run.mu.Unlock()
					if !stopping && promptErr == nil {
						promptErr = errors.New("Pi 进程意外退出")
					}
					break loop
				}
				switch ev.Type {
				case "extension_ui_request":
					var req pi.ExtensionUIRequest
					if json.Unmarshal(ev.Raw, &req) == nil {
						if approval, blocking := makePiExtensionApproval(req); blocking {
							run.change(func(s *ChatState) {
								s.Approvals = append(s.Approvals, approval)
								if !run.stopRequested {
									s.Status = "waiting"
								}
							})
						}
					}
				case "auto_retry_start":
					var retry pi.AutoRetryEvent
					if json.Unmarshal(ev.Raw, &retry) == nil {
						run.change(func(s *ChatState) {
							s.Retrying = fmt.Sprintf("正在重试（%d/%d）%s", retry.Attempt, retry.MaxAttempts, retry.ErrorMessage)
						})
					}
				case "auto_retry_end":
					var retry pi.AutoRetryEvent
					if json.Unmarshal(ev.Raw, &retry) == nil {
						run.change(func(s *ChatState) {
							s.Retrying = ""
						})
						switch {
						case retry.Success:
							// The failed attempt already emitted message_end.
							promptErr = nil
						case retry.FinalError != "":
							promptErr = errors.New(retry.FinalError)
						case promptErr == nil:
							promptErr = errors.New("Pi 自动重试失败")
						}
					}
				case "agent_settled":
					var settled pi.AgentSettledEvent
					if json.Unmarshal(ev.Raw, &settled) == nil {
						aborted = settled.Aborted
						providerCanceled = settled.Aborted
					}
					break loop
				default:
					var changedTitle string
					var toolEntry *HistoryEntry
					var assistantErr string
					run.change(func(s *ChatState) {
						changedTitle, toolEntry, assistantErr = reducer.applyLiveEvent(ev)
						s.Retrying = ""
						s.Entries = reducer.entries()
					})
					if assistantErr != "" && promptErr == nil {
						promptErr = errors.New(assistantErr)
					}
					if toolEntry != nil {
						observeRepo(*toolEntry)
						if observeBackground != nil {
							observeBackground(*toolEntry)
						}
					}
					if changedTitle != "" {
						if updated, err := a.Execution.Store.ObserveSessionTitle(run.session, changedTitle); err == nil && updated {
							run.change(func(s *ChatState) { s.SessionName = changedTitle })
						}
					}
				}
			case <-ctx.Done():
				aborted = true
				break loop
			}
		}
	}

	now := time.Now().Unix()
	var receiptErr error
	if promptErr == nil && prompt.receipt != "" {
		receiptErr = a.Execution.Store.ConfirmInputAndTouchSession(context.WithoutCancel(ctx), run.session, prompt.receipt, now)
	} else {
		_ = a.Execution.Store.TouchSession(ctx, run.session, now)
	}

	run.change(func(s *ChatState) {
		if receiptErr != nil {
			s.Notice = "消息已被接收，本机回执保存失败，请刷新核对历史。"
		}
		s.Busy = false
		s.Approvals = []ChatApproval{}
		s.Retrying = ""
		for i := range s.Entries {
			if s.Entries[i].Status == "inProgress" {
				if promptErr != nil || aborted || run.stopRequested {
					s.Entries[i].Status = "interrupted"
				} else {
					s.Entries[i].Status = "completed"
				}
			}
		}
		switch {
		case run.stopRequested || aborted:
			run.monitor.providerCanceled = providerCanceled
			s.Status = "interrupted"
			s.Error = ""
		case promptErr != nil:
			s.Status = "failed"
			s.Error = promptErr.Error()
		default:
			s.Status = "completed"
			s.Error = ""
		}
	})
}

func applyPiTurnSettings(ctx context.Context, client pi.RPCClient, state *pi.State, settings TurnSettings) error {
	callCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	currentModel := ""
	if state.Model != nil {
		currentModel = pi.ModelKey(state.Model.Provider, state.Model.ID)
	}
	if settings.Model != "" && settings.Model != currentModel {
		provider, modelID := pi.SplitModelKey(settings.Model)
		cmd := map[string]any{"type": "set_model", "modelId": modelID}
		if provider != "" {
			cmd["provider"] = provider
		}
		var updated pi.Model
		if err := client.Call(callCtx, cmd, &updated); err != nil {
			return fmt.Errorf("切换 Pi 模型失败：%w", err)
		}
		state.Model = &updated
	}
	if settings.Effort != "" && settings.Effort != state.ThinkingLevel {
		level := settings.Effort
		if level == "none" {
			level = "off"
		}
		if err := client.Call(callCtx, map[string]any{"type": "set_thinking_level", "level": level}, nil); err != nil {
			return fmt.Errorf("设置 Pi 思考强度失败：%w", err)
		}
		state.ThinkingLevel = level
	}
	return nil
}

func buildPiChatContext(plan model.LaunchPlan, state pi.State, settings TurnSettings) ChatContext {
	modelKey := ""
	if state.Model != nil {
		modelKey = pi.ModelKey(state.Model.Provider, state.Model.ID)
	}
	if settings.Model != "" {
		modelKey = settings.Model
	}
	effort := state.ThinkingLevel
	if settings.Effort != "" {
		effort = settings.Effort
	}
	ctx := ChatContext{
		Model:                 modelKey,
		Effort:                effort,
		Cwd:                   plan.Cwd,
		AdditionalDirectories: plan.AdditionalDirectories,
	}
	switch settings.Permission {
	case "ask":
		ctx.Sandbox = map[string]any{"type": "readOnly"}
	case "auto":
		ctx.Sandbox = map[string]any{"type": "workspaceWrite"}
	case "full":
		ctx.ApprovalPolicy = "never"
		ctx.Sandbox = map[string]any{"type": "dangerFullAccess"}
	}
	return ctx
}

func (run *ChatRun) interruptPi(ctx context.Context) error {
	run.mu.Lock()
	client, _ := run.connection.(pi.RPCClient)
	approvals := append([]ChatApproval(nil), run.state.Approvals...)
	run.mu.Unlock()
	if client == nil {
		run.cancel()
		return nil
	}
	for _, pending := range approvals {
		if len(pending.rpcID) > 0 {
			_ = client.Reply(pending.rpcID, map[string]any{"cancelled": true})
		}
	}
	_ = client.Call(ctx, map[string]any{"type": "clear_queue"}, nil)
	err := client.Call(ctx, map[string]any{"type": "abort"}, nil)
	go func() {
		timer := time.NewTimer(2 * time.Second)
		defer timer.Stop()
		select {
		case <-run.finished:
		case <-timer.C:
			run.cancel()
		}
	}()
	return err
}

func (a *Service) steerPi(ctx context.Context, run *ChatRun, input SteerTurnInput, fingerprint string) error {
	run.mu.Lock()
	client, _ := run.connection.(pi.RPCClient)
	run.mu.Unlock()
	if client == nil {
		return conversationFailure(409, "", "Pi 对话仍在连接，请稍后发送")
	}
	if err := a.Execution.Store.ReserveInput(ctx, run.session, input.RequestID, fingerprint); err != nil {
		return conversationStorageFailure(err)
	}
	cmd := map[string]any{
		"type":    "steer",
		"message": input.Text,
	}
	if imgs := piPromptImages(input.Images); len(imgs) > 0 {
		cmd["images"] = imgs
	}
	callCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	err := client.Call(callCtx, cmd, nil)
	cancel()
	if err != nil {
		return conversationFailure(409, "input_uncertain", "补充消息未确认，请检查历史后再操作；草稿已保留")
	}
	if err := a.Execution.Store.AcceptInput(context.WithoutCancel(ctx), run.session, input.RequestID); err != nil {
		return conversationStorageFailure(err)
	}
	run.change(func(s *ChatState) { s.AcceptedInputs = append(s.AcceptedInputs, input.RequestID) })
	return nil
}

func (a *Service) forkPi(w http.ResponseWriter, r *http.Request, record model.Session, request, turn string) {
	if strings.TrimSpace(request) == "" || len(request) > 100 || turn != "" {
		httpx.WriteError(w, 400, "Pi 仅支持分叉完整对话，请提供分叉请求标识")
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
	ctx, end, err := a.beginCreationWithTimeout(r.Context(), 45*time.Second)
	if err != nil {
		writeConversationError(w, runAdmissionFailure(err))
		return
	}
	defer end()

	sessionRef := record.ID
	if path, err := pi.FindSessionFile(a.piSessionsDir(), record.ID); err == nil && path != "" {
		sessionRef = path
	}
	client, err := a.openPi(ctx, record.Cwd, a.piSessionArgs("auto", sessionRef)...)
	if err != nil {
		httpx.WriteError(w, 503, err.Error())
		return
	}
	defer client.Close()

	if err := a.Execution.Store.ReserveCreation(ctx, key, ""); err != nil {
		httpx.DbError(w, err)
		return
	}
	var cloneRes struct {
		Cancelled bool `json:"cancelled"`
	}
	if err := client.Call(ctx, map[string]any{"type": "clone"}, &cloneRes); err != nil || cloneRes.Cancelled {
		httpx.WriteError(w, 503, "Pi 分叉结果未确认，请刷新列表检查")
		return
	}
	var state pi.State
	if err := client.Call(ctx, map[string]any{"type": "get_state"}, &state); err != nil || state.SessionID == "" || state.SessionID == record.ID {
		httpx.WriteError(w, 503, "Pi 分叉结果未确认，请刷新列表检查")
		return
	}

	base := []rune(record.Name)
	if len(base) == 0 {
		base = []rune("对话")
	}
	forkName := string(base[:min(155, len(base))]) + " · 分叉"
	_ = client.Call(ctx, map[string]any{"type": "set_session_name", "name": forkName}, nil)

	bindings, err := a.forkBindings(record.ID, state.SessionID)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	now := time.Now().Unix()
	child := model.Session{
		ID:                    state.SessionID,
		Provider:              model.ProviderPi,
		Cwd:                   record.Cwd,
		Permission:            record.Permission,
		AdditionalDirectories: record.AdditionalDirectories,
		Name:                  forkName,
		TitleSource:           "initial",
		Source:                "workbench",
		CreatedAt:             now,
		UpdatedAt:             now,
	}
	if err := a.Execution.Store.SaveCreatedSession(context.WithoutCancel(ctx), key, child, bindings); err != nil {
		httpx.DbError(w, err)
		return
	}
	a.WriteCreatedSession(w, child.ID, 200)
}
