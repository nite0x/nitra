package assistant

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/agy"
	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/cursor"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/opencode"
	"github.com/nite0x/nitra/internal/pi"
	"github.com/nite0x/nitra/internal/session"
)

const assistantMCPServerName = "nitra_assistant"

func (s *Service) executeTurn(ctx context.Context, run *activeRun, profile Profile, fresh bool, text string) {
	defer s.release()
	defer close(run.finished)

	grantToken, revokeGrant := s.issueGrant(ctx, run.itemID)
	defer revokeGrant()

	var (
		replyText  string
		nativeID   string
		finalTools []ToolActivity
		runErr     error
	)

	workDir, err := s.SyncWorkspaceFiles(ctx, fresh)
	if err != nil {
		runErr = fmt.Errorf("无法准备工作目录：%w", err)
	} else if profile.Provider != model.ProviderPi && len(s.MCPCommand) == 0 {
		runErr = errors.New("Bot MCP 启动命令不可用，请手动委派")
	} else {
		switch profile.Provider {
		case model.ProviderAgy, model.ProviderCursor, model.ProviderOpenCode:
			replyText, nativeID, finalTools, runErr = s.runACPTurn(ctx, run, profile, workDir, grantToken, fresh, text)
		case model.ProviderPi:
			replyText, nativeID, finalTools, runErr = s.runPiTurn(ctx, run, profile, workDir, fresh, text)
		default:
			replyText, nativeID, finalTools, runErr = s.runCodexTurn(ctx, run, profile, workDir, grantToken, fresh, text)
		}
	}

	s.mu.Lock()
	memUpdates := append([]MemoryUpdateRef{}, s.state.MemoryUpdates...)
	s.mu.Unlock()

	status := "completed"
	errMsg := ""
	if runErr != nil {
		if errors.Is(runErr, context.Canceled) {
			status = "stopped"
		} else {
			status = "failed"
			errMsg = runErr.Error()
		}
	}

	payload := TimelinePayload{
		Provider:      profile.Provider,
		Model:         profile.Model,
		Status:        status,
		Error:         errMsg,
		Tools:         finalTools,
		MemoryUpdates: memUpdates,
	}
	_ = s.UpdateTimeline(context.Background(), run.itemID, strings.TrimSpace(replyText), payload)

	if nativeID != "" {
		run.segment.NativeSessionID = nativeID
	}
	if status == "completed" {
		run.segment.TurnCount++
		if run.segment.TurnCount >= maxSegmentTurns {
			run.segment.Status = "rolled"
		}
	}
	run.segment.UpdatedAt = nowUnixMilli()
	_ = s.saveSegment(context.Background(), run.segment)
	if run.segment.Status == "rolled" {
		_ = s.setActiveSegment(s.scoped(context.Background()), "")
	}

	// Refresh workspace AGENTS.md asynchronously after memory updates.
	if len(memUpdates) > 0 {
		_, _ = s.SyncWorkspaceFiles(context.Background(), false)
	}

	p, _ := s.GetProfile(context.Background())

	s.mu.Lock()
	if s.run == run {
		s.run = nil
	}
	s.state.Provider = p.Provider
	s.state.Model = p.Model
	s.state.Busy = false
	s.state.Status = status
	s.state.Error = errMsg
	s.state.StreamText = strings.TrimSpace(replyText)
	s.state.Tools = finalTools
	s.state.MemoryUpdates = memUpdates
	s.state.UnreadCount = p.UnreadCount
	s.state.MemoryCount = p.MemoryCount
	s.state.LatestItemID = max(s.state.LatestItemID, run.itemID)
	s.state.Revision++
	if s.changed != nil {
		close(s.changed)
		s.changed = nil
	}
	s.mu.Unlock()
	if s.parent != nil {
		s.dispatchChanged(run.itemID)
	}
}

func (s *Service) runCodexTurn(ctx context.Context, run *activeRun, profile Profile, workDir, grantToken string, fresh bool, text string) (string, string, []ToolActivity, error) {
	// The transport inherits this context. Limit startup without cancelling the live connection.
	openCtx, openCancel := context.WithCancel(ctx)
	defer openCancel()
	openTimer := time.AfterFunc(20*time.Second, openCancel)
	client, err := s.openCodex(openCtx)
	openTimer.Stop()
	if err != nil {
		return "", "", nil, fmt.Errorf("无法连接 Codex：%w", err)
	}
	defer client.Close()

	params, err := s.codexThreadParams(ctx, client, profile, workDir, grantToken, fresh)
	if err != nil {
		return "", "", nil, err
	}

	nativeID := run.segment.NativeSessionID
	if nativeID != "" {
		resumeParams := map[string]any{"threadId": nativeID}
		for k, v := range params {
			resumeParams[k] = v
		}
		var resumed struct {
			Thread struct {
				ID string `json:"id"`
			} `json:"thread"`
		}
		callCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		resumeErr := client.Call(callCtx, "thread/resume", resumeParams, &resumed)
		cancel()
		if resumeErr != nil {
			nativeID = ""
		} else if resumed.Thread.ID != "" {
			nativeID = resumed.Thread.ID
		}
	}
	if nativeID == "" {
		if !fresh {
			params["developerInstructions"] = s.BuildSystemPrompt(ctx, true)
		}
		var started struct {
			Thread struct {
				ID string `json:"id"`
			} `json:"thread"`
		}
		callCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		err := client.Call(callCtx, "thread/start", params, &started)
		cancel()
		if err != nil || started.Thread.ID == "" {
			if err == nil {
				err = errors.New("Codex 未返回线程标识")
			}
			return "", "", nil, fmt.Errorf("启动 Codex 助手线程失败：%w", err)
		}
		nativeID = started.Thread.ID
	}

	var turnStart struct {
		Turn struct {
			ID string `json:"id"`
		} `json:"turn"`
	}
	turnParams := map[string]any{
		"threadId": nativeID,
		"input":    []map[string]any{{"type": "text", "text": text}},
	}
	if profile.Model != "" {
		turnParams["model"] = profile.Model
	}
	if profile.ReasoningEffort != "" {
		turnParams["effort"] = profile.ReasoningEffort
	}
	startCtx, startCancel := context.WithTimeout(ctx, 15*time.Second)
	err = client.Call(startCtx, "turn/start", turnParams, &turnStart)
	startCancel()
	if err != nil {
		return "", nativeID, nil, fmt.Errorf("发送助手消息失败：%w", err)
	}
	turnID := turnStart.Turn.ID

	s.mu.Lock()
	run.stopFn = func() {
		stopCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = client.Call(stopCtx, "turn/interrupt", map[string]any{"threadId": nativeID, "turnId": turnID}, nil)
	}
	s.mu.Unlock()

	var (
		replyText strings.Builder
		tools     []ToolActivity
	)

	type pendingApproval struct {
		id   json.RawMessage
		card *session.ChatApproval
	}
	var pending []pendingApproval
	var replies chan any
	showNext := func() {
		replies = nil
		s.notifyState(func(st *LiveState) {
			st.Approval = nil
			if len(pending) > 0 {
				replies = make(chan any, 1)
				st.Approval = pending[0].card
			}
			run.approvalReply = replies
		})
	}
	defer func() {
		if len(pending) > 0 {
			pending = nil
			showNext()
		}
	}()
	events := client.Events()
	for {
		select {
		case <-ctx.Done():
			return replyText.String(), nativeID, tools, ctx.Err()
		case result := <-replies:
			if err := client.Reply(pending[0].id, result); err != nil {
				return replyText.String(), nativeID, tools, err
			}
			pending = pending[1:]
			showNext()
		case ev, ok := <-events:
			if !ok {
				if replyText.Len() > 0 {
					return replyText.String(), nativeID, tools, nil
				}
				return "", nativeID, tools, errors.New("Codex 连接意外中断")
			}
			if len(ev.ID) > 0 {
				// Only the built-in MCP tool can prompt. Never grant shell or file access.
				var scope struct {
					ThreadID string `json:"threadId"`
					TurnID   string `json:"turnId"`
				}
				_ = json.Unmarshal(ev.Params, &scope)
				if card := session.MCPToolApproval(ev, assistantMCPServerName); card != nil && (scope.ThreadID == "" || scope.ThreadID == nativeID) && (scope.TurnID == "" || scope.TurnID == turnID) {
					pending = append(pending, pendingApproval{ev.ID, card})
					if len(pending) == 1 {
						showNext()
					}
					continue
				}
				result := map[string]any{"decision": "cancel"}
				if ev.Method == "mcpServer/elicitation/request" {
					result = map[string]any{"action": "decline", "content": nil}
				}
				if err := client.Reply(ev.ID, result); err != nil {
					return replyText.String(), nativeID, tools, err
				}
				continue
			}
			var p struct {
				ThreadID  string          `json:"threadId"`
				TurnID    string          `json:"turnId"`
				RequestID json.RawMessage `json:"requestId"`
				ItemID    string          `json:"itemId"`
				Delta     string          `json:"delta"`
				Item      struct {
					ID        string          `json:"id"`
					Type      string          `json:"type"`
					Text      string          `json:"text"`
					Tool      string          `json:"tool"`
					Server    string          `json:"server"`
					Status    string          `json:"status"`
					Arguments json.RawMessage `json:"arguments"`
					Result    json.RawMessage `json:"result"`
					Error     json.RawMessage `json:"error"`
				} `json:"item"`
				Turn struct {
					ID     string `json:"id"`
					Status string `json:"status"`
					Error  *struct {
						Message string `json:"message"`
					} `json:"error"`
				} `json:"turn"`
			}
			if json.Unmarshal(ev.Params, &p) != nil {
				continue
			}
			if p.ThreadID != "" && p.ThreadID != nativeID {
				continue
			}
			if p.TurnID != "" && turnID != "" && p.TurnID != turnID {
				continue
			}
			switch ev.Method {
			case "serverRequest/resolved":
				for i, request := range pending {
					if string(request.id) == string(p.RequestID) {
						pending = append(pending[:i], pending[i+1:]...)
						if i == 0 {
							showNext()
						}
						break
					}
				}
			case "item/agentMessage/delta":
				if p.Delta != "" {
					replyText.WriteString(p.Delta)
					cur := replyText.String()
					s.notifyState(func(st *LiveState) { st.StreamText = cur })
				}
			case "item/started", "item/completed":
				if p.Item.Type == "agentMessage" && ev.Method == "item/completed" && p.Item.Text != "" {
					replyText.Reset()
					replyText.WriteString(p.Item.Text)
					cur := replyText.String()
					s.notifyState(func(st *LiveState) { st.StreamText = cur })
				} else if p.Item.Type == "mcpToolCall" {
					status := "running"
					if ev.Method == "item/completed" {
						status = "completed"
						if p.Item.Status == "failed" {
							status = "failed"
						}
					}
					name := p.Item.Tool
					if name == "" {
						name = p.Item.Server
					}
					output := p.Item.Result
					if status == "failed" && len(p.Item.Error) > 0 {
						output = p.Item.Error
					}
					updateTool(&tools, p.Item.ID, name, status, p.Item.Arguments, output)
					snap := append([]ToolActivity{}, tools...)
					s.notifyState(func(st *LiveState) { st.Tools = snap })
				}
			case "turn/completed":
				if p.Turn.ID != "" && turnID != "" && p.Turn.ID != turnID {
					continue
				}
				if p.Turn.Status == "failed" {
					msg := "Codex 回复失败"
					if p.Turn.Error != nil && p.Turn.Error.Message != "" {
						msg = p.Turn.Error.Message
					}
					return replyText.String(), nativeID, tools, errors.New(msg)
				}
				if p.Turn.Status == "interrupted" {
					return replyText.String(), nativeID, tools, context.Canceled
				}
				return replyText.String(), nativeID, tools, nil
			}
		}
	}
}

func (s *Service) codexThreadParams(ctx context.Context, client codex.LiveClient, profile Profile, workDir, grantToken string, fresh bool) (map[string]any, error) {
	fs := map[string]string{
		":minimal": "read",
		workDir:    "write",
	}
	if path := codex.Command(ctx, "app-server", "daemon", "version").Path; filepath.IsAbs(path) {
		fs[path] = "read"
		if canonical, err := filepath.EvalSymlinks(path); err == nil {
			fs[canonical] = "read"
		}
	}
	settingsBytes, _ := json.Marshal(fs)
	profileName := fmt.Sprintf("yolu-assistant-%x", sha256.Sum256(settingsBytes))

	var effective struct {
		Config struct {
			MCPServers map[string]json.RawMessage `json:"mcp_servers"`
			Plugins    map[string]json.RawMessage `json:"plugins"`
		} `json:"config"`
	}
	checkCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	_ = client.Call(checkCtx, "config/read", map[string]any{"cwd": workDir}, &effective)
	cancel()

	servers := map[string]any{}
	for name := range effective.Config.MCPServers {
		servers[name] = map[string]bool{"enabled": false}
	}
	mcpArgs := append(append([]string{}, s.MCPCommand[1:]...), "--assistant")
	servers[assistantMCPServerName] = map[string]any{
		"command":             s.MCPCommand[0],
		"args":                mcpArgs,
		"env":                 map[string]string{GrantEnv: grantToken},
		"enabled":             true,
		"required":            true,
		"startup_timeout_sec": 5,
	}

	cfg := map[string]any{
		"permissions": map[string]any{
			profileName: map[string]any{
				"filesystem": fs,
				"network":    map[string]bool{"enabled": false},
			},
		},
		"default_permissions":      profileName,
		"web_search":               "disabled",
		"thread_unload_delay_secs": 0,
		"mcp_servers":              servers,
	}
	for _, feature := range []string{"hooks", "plugins", "apps", "multi_agent", "multi_agent_v2", "enable_fanout", "skill_mcp_dependency_install"} {
		cfg["features."+feature] = false
	}
	if len(effective.Config.Plugins) > 0 {
		plugins := map[string]any{}
		for name := range effective.Config.Plugins {
			plugins[name] = map[string]bool{"enabled": false}
		}
		cfg["plugins"] = plugins
	}
	if profile.ReasoningEffort != "" {
		cfg["model_reasoning_effort"] = profile.ReasoningEffort
	}

	params := map[string]any{
		"cwd":                   workDir,
		"runtimeWorkspaceRoots": []string{workDir},
		"permissions":           profileName,
		"approvalPolicy":        "on-request",
		"approvalsReviewer":     "user",
		"developerInstructions": s.BuildSystemPrompt(ctx, fresh),
		"config":                cfg,
	}
	if profile.Model != "" {
		params["model"] = profile.Model
	}
	return params, nil
}

func (s *Service) runACPTurn(ctx context.Context, run *activeRun, profile Profile, workDir, grantToken string, fresh bool, text string) (string, string, []ToolActivity, error) {
	// The transport inherits this context. Limit startup without cancelling the live connection.
	openCtx, openCancel := context.WithCancel(ctx)
	defer openCancel()
	openTimer := time.AfterFunc(30*time.Second, openCancel)
	var (
		client acp.Client
		err    error
	)
	switch profile.Provider {
	case model.ProviderCursor:
		flags := cursor.ACPFlagsForPermission("ask", nil)
		client, _, err = s.openCursor(openCtx, flags...)
	case model.ProviderOpenCode:
		flags := opencode.ACPFlagsForPermission("ask", nil)
		client, _, err = s.openOpenCode(openCtx, flags...)
	default:
		flags := agy.ACPFlagsForPermission("ask", nil)
		client, _, err = s.openAgy(openCtx, flags...)
	}
	openTimer.Stop()
	if err != nil {
		return "", "", nil, fmt.Errorf("无法连接 %s：%w", model.ProviderName(profile.Provider), err)
	}
	defer client.Close()

	mcpArgs := append(append([]string{}, s.MCPCommand[1:]...), "--assistant")
	mcpServers := []map[string]any{{
		"name":    assistantMCPServerName,
		"command": s.MCPCommand[0],
		"args":    mcpArgs,
		"env": []map[string]string{
			{"name": GrantEnv, "value": grantToken},
		},
	}}

	nativeID := run.segment.NativeSessionID
	setupBudget := 45 * time.Second
	if profile.Provider == model.ProviderAgy {
		setupBudget = 90 * time.Second
	}
	if nativeID != "" {
		loadCtx, loadCancel := context.WithTimeout(ctx, setupBudget)
		_, loadErr := acp.ReplaySession(loadCtx, client, nativeID, map[string]any{
			"sessionId":  nativeID,
			"cwd":        workDir,
			"mcpServers": mcpServers,
		}, func(acp.SessionUpdate) {})
		loadCancel()
		if loadErr != nil {
			nativeID = ""
		}
	}
	isNewNative := false
	if nativeID == "" {
		newCtx, newCancel := context.WithTimeout(ctx, setupBudget)
		var setup acp.SessionSetupResult
		err := client.Call(newCtx, "session/new", map[string]any{
			"cwd":        workDir,
			"mcpServers": mcpServers,
		}, &setup)
		newCancel()
		if err != nil || setup.SessionID == "" {
			if acp.IsAuthRequired(err) {
				return "", "", nil, fmt.Errorf("%s 尚未登录，请先在终端完成登录", model.ProviderName(profile.Provider))
			}
			if err == nil {
				err = errors.New("未返回会话标识")
			}
			return "", "", nil, fmt.Errorf("启动 %s 助手会话失败：%w", model.ProviderName(profile.Provider), err)
		}
		nativeID = setup.SessionID
		isNewNative = true
	}

	if profile.Model != "" {
		mCtx, mCancel := context.WithTimeout(ctx, 10*time.Second)
		if profile.Provider == model.ProviderOpenCode {
			_ = client.Call(mCtx, "session/set_config_option", map[string]any{
				"sessionId": nativeID,
				"configId":  "model",
				"value":     profile.Model,
			}, nil)
		} else {
			_ = client.Call(mCtx, "session/set_model", map[string]any{
				"sessionId": nativeID,
				"modelId":   profile.Model,
			}, nil)
		}
		mCancel()
	}

	s.mu.Lock()
	run.stopFn = func() {
		_ = acp.CancelSession(client, nativeID)
	}
	s.mu.Unlock()

	promptText := text
	if isNewNative {
		// Provide explicit system framing on fresh ACP segments so engines that
		// do not preload AGENTS.md still get persona, tools and memory digest.
		promptText = "<nitra_assistant_system>\n" + s.BuildSystemPrompt(ctx, true) + "\n</nitra_assistant_system>\n\n" + text
	}

	var (
		replyText strings.Builder
		tools     []ToolActivity
	)

	denied := false
	_, err = acp.PromptSession(ctx, client, nativeID, []map[string]any{{"type": "text", "text": promptText}}, func(msg acp.Message) {
		if len(msg.ID) > 0 {
			if msg.Method != "session/request_permission" {
				_ = client.ReplyError(msg.ID, -32601, "Unsupported request in Bot")
				return
			}
			option := botToolOption(nativeID, msg.Params)
			outcome := map[string]string{"outcome": "cancelled"}
			if option != "" {
				outcome = map[string]string{"outcome": "selected", "optionId": option}
			} else {
				denied = true
			}
			_ = client.Reply(msg.ID, map[string]any{"outcome": outcome})
			return
		}
		upd, ok := acp.DecodeSessionUpdate(msg, nativeID)
		if !ok {
			return
		}
		switch upd.KindName() {
		case "agent_message_chunk":
			chunk := decodeACPTextContent(upd.Content)
			if chunk != "" {
				replyText.WriteString(chunk)
				cur := replyText.String()
				s.notifyState(func(st *LiveState) { st.StreamText = cur })
			}
		case "tool_call", "tool_call_update":
			name := upd.Title
			if name == "" {
				name = upd.Name
			}
			if name == "" {
				name = upd.Kind
			}
			status := strings.ToLower(strings.TrimSpace(upd.Status))
			if status == "" || status == "in_progress" || status == "pending" {
				status = "running"
			}
			output := upd.RawOutput
			if len(output) == 0 {
				output = upd.Content
			}
			updateTool(&tools, upd.ToolCallID, name, status, upd.RawInput, output)
			snap := append([]ToolActivity{}, tools...)
			s.notifyState(func(st *LiveState) { st.Tools = snap })
		}
	})
	if err != nil {
		return replyText.String(), nativeID, tools, err
	}
	if strings.TrimSpace(replyText.String()) == "" {
		if ctx.Err() != nil {
			return "", nativeID, tools, ctx.Err()
		}
		if denied {
			return "", nativeID, tools, errors.New("Bot 未获所需工具权限，未能生成回复。请在项目对话中执行需要授权的操作。")
		}
		return "", nativeID, tools, fmt.Errorf("%s 未返回回复，请重试或切换模型。", model.ProviderName(profile.Provider))
	}
	return replyText.String(), nativeID, tools, nil
}

// Allow one call to the turn-scoped Bot server. The delegation service
// separately validates intent, target and execution permissions. Never match titles.
func botToolOption(sessionID string, params json.RawMessage) string {
	var req acp.PermissionRequest
	if json.Unmarshal(params, &req) != nil || req.SessionID != sessionID || req.ToolCall == nil || req.ToolCall.Name != "call_mcp_tool" {
		return ""
	}
	var input struct{ ServerName, ToolName string }
	if json.Unmarshal(req.ToolCall.RawInput, &input) != nil || input.ServerName != assistantMCPServerName {
		return ""
	}
	switch input.ToolName {
	case "list_projects", "get_project", "list_sessions", "get_session_summary", "search_conversations",
		"list_tasks", "get_task", "list_issues", "personal_memory_search", "personal_memory_list",
		"dispatch_task", "agent_list", "agent_status", "agent_result", "agent_delegate", "agent_continue", "agent_plan", "agent_control", "agent_runs", "agent_stop", "agent_link", "agent_links", "project_preference", "personal_memory_upsert":
		for _, option := range req.Options {
			if option.Kind == "allow_once" {
				return option.OptionID
			}
		}
	}
	return ""
}

func (s *Service) runPiTurn(ctx context.Context, run *activeRun, profile Profile, workDir string, fresh bool, text string) (string, string, []ToolActivity, error) {
	// The transport inherits this context. Limit startup without cancelling the live connection.
	openCtx, openCancel := context.WithCancel(ctx)
	defer openCancel()
	openTimer := time.AfterFunc(30*time.Second, openCancel)
	args := []string{"--no-approve"}
	nativeID := run.segment.NativeSessionID
	if nativeID != "" {
		if path, err := pi.FindSessionFile(pi.SessionsDir(), nativeID); err == nil && path != "" {
			args = append(args, "--session", path)
		} else {
			nativeID = ""
		}
	}
	client, err := s.openPi(openCtx, workDir, args...)
	openTimer.Stop()
	if err != nil {
		return "", "", nil, fmt.Errorf("无法连接 Pi：%w", err)
	}
	defer client.Close()

	var state pi.State
	stateCtx, stateCancel := context.WithTimeout(ctx, 15*time.Second)
	err = client.Call(stateCtx, map[string]any{"type": "get_state"}, &state)
	stateCancel()
	if err != nil || state.SessionID == "" {
		if err == nil {
			err = errors.New("未返回会话标识")
		}
		return "", "", nil, fmt.Errorf("启动 Pi 助手会话失败：%w", err)
	}
	isNewNative := nativeID == "" || nativeID != state.SessionID
	nativeID = state.SessionID

	if profile.Model != "" {
		provider, modelID := pi.SplitModelKey(profile.Model)
		cmd := map[string]any{"type": "set_model", "modelId": modelID}
		if provider != "" {
			cmd["provider"] = provider
		}
		mCtx, mCancel := context.WithTimeout(ctx, 10*time.Second)
		_ = client.Call(mCtx, cmd, nil)
		mCancel()
	}
	if profile.ReasoningEffort != "" {
		level := profile.ReasoningEffort
		if level == "none" {
			level = "off"
		}
		eCtx, eCancel := context.WithTimeout(ctx, 10*time.Second)
		_ = client.Call(eCtx, map[string]any{"type": "set_thinking_level", "level": level}, nil)
		eCancel()
	}

	s.mu.Lock()
	run.stopFn = func() {
		stopCtx, stopCancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer stopCancel()
		_ = client.Call(stopCtx, map[string]any{"type": "abort"}, nil)
	}
	s.mu.Unlock()

	promptText := text
	if isNewNative {
		promptText = "<nitra_assistant_system>\n" + s.BuildSystemPrompt(ctx, true) + "\n</nitra_assistant_system>\n\n" + text
	}

	var resp pi.PromptResponse
	pCtx, pCancel := context.WithTimeout(ctx, 30*time.Second)
	err = client.Call(pCtx, map[string]any{"type": "prompt", "message": promptText}, &resp)
	pCancel()
	if err != nil {
		return "", nativeID, nil, err
	}
	if resp.Disposition == "handled" {
		return "", nativeID, nil, nil
	}

	var (
		replyText strings.Builder
		tools     []ToolActivity
		runErr    error
	)

	events := client.Events()
	for {
		select {
		case ev, open := <-events:
			if !open {
				if runErr == nil {
					runErr = errors.New("Pi 进程意外退出")
				}
				return replyText.String(), nativeID, tools, runErr
			}
			switch ev.Type {
			case "message_update":
				var u pi.MessageUpdateEvent
				if json.Unmarshal(ev.Raw, &u) == nil && u.AssistantMessageEvent.Type == "text_delta" {
					replyText.WriteString(u.AssistantMessageEvent.Delta)
					cur := replyText.String()
					s.notifyState(func(st *LiveState) { st.StreamText = cur })
				}
			case "message_end":
				var m pi.MessageEvent
				if json.Unmarshal(ev.Raw, &m) == nil && m.Message.Role == "assistant" && m.Message.StopReason == "error" && m.Message.ErrorMessage != "" {
					runErr = errors.New(m.Message.ErrorMessage)
				}
			case "tool_execution_start":
				var te pi.ToolExecutionEvent
				if json.Unmarshal(ev.Raw, &te) == nil {
					updateTool(&tools, te.ToolCallID, te.ToolName, "running", te.Args, nil)
					snap := append([]ToolActivity{}, tools...)
					s.notifyState(func(st *LiveState) { st.Tools = snap })
				}
			case "tool_execution_end":
				var te pi.ToolExecutionEvent
				if json.Unmarshal(ev.Raw, &te) == nil {
					status := "completed"
					if te.IsError {
						status = "failed"
					}
					output, _ := json.Marshal(te.Result)
					updateTool(&tools, te.ToolCallID, te.ToolName, status, te.Args, output)
					snap := append([]ToolActivity{}, tools...)
					s.notifyState(func(st *LiveState) { st.Tools = snap })
				}
			case "extension_ui_request":
				var req pi.ExtensionUIRequest
				if json.Unmarshal(ev.Raw, &req) == nil && (req.Method == "confirm" || req.Method == "select" || req.Method == "input" || req.Method == "editor") {
					rawID, _ := json.Marshal(req.ID)
					_ = client.Reply(rawID, map[string]any{"cancelled": true})
				}
			case "agent_settled":
				return replyText.String(), nativeID, tools, runErr
			}
		case <-ctx.Done():
			return replyText.String(), nativeID, tools, ctx.Err()
		}
	}
}

func decodeACPTextContent(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var block acp.ContentBlock
	if json.Unmarshal(raw, &block) == nil && block.Text != "" {
		return block.Text
	}
	var blocks []acp.ContentBlock
	if json.Unmarshal(raw, &blocks) == nil {
		var b strings.Builder
		for _, item := range blocks {
			if item.Text != "" {
				b.WriteString(item.Text)
			}
		}
		return b.String()
	}
	var plain string
	if json.Unmarshal(raw, &plain) == nil {
		return plain
	}
	return ""
}

func (s *Service) AnswerApproval(id, decision string, content json.RawMessage) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	card := s.state.Approval
	if s.closed || s.run == nil || s.run.stopping || card == nil || card.ID != id || s.run.approvalReply == nil {
		return errors.New("授权请求已失效")
	}
	result, err := card.MCPReply(decision, content)
	if err != nil {
		return err
	}
	s.run.approvalReply <- result
	s.run.approvalReply = nil
	return nil
}

// Only bounded, redacted display projections enter the live state and history.
func updateTool(tools *[]ToolActivity, id, name, status string, input, output json.RawMessage) {
	name = session.SafeExecutionLog(name)
	var tool *ToolActivity
	for i := range *tools {
		v := &(*tools)[i]
		if id != "" && v.ID == id || id == "" && name == v.Name && v.Status == "running" {
			tool = v
			break
		}
	}
	if tool == nil {
		*tools = append(*tools, ToolActivity{ID: id})
		tool = &(*tools)[len(*tools)-1]
	}
	if name != "" {
		tool.Name = name
	}
	tool.Status = status
	if len(input) > 0 && string(input) != "null" {
		tool.Input = singleLineTrim(session.SafeExecutionLog(string(input)), 1024)
	}
	if len(output) > 0 && string(output) != "null" {
		tool.Summary = singleLineTrim(session.SafeExecutionLog(string(output)), 2048)
	}
}
