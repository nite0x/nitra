package session

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/pi"
)

const piMaxOutputBytes = 64 * 1024

func (a *Service) piSessionsDir() string {
	if a.piSessionDir != "" {
		return a.piSessionDir
	}
	return pi.SessionsDir()
}

func (a *Service) piOptionsCatalog(ctx context.Context, refresh bool) (pi.OptionCatalog, error) {
	fallback := pi.OptionCatalog{Models: []model.ChatModel{}}
	if a.Execution.Remote != nil {
		return fallback, fmt.Errorf("暂不支持在远端 WSL 环境运行 Pi 对话")
	}
	a.piCatalogMu.Lock()
	defer a.piCatalogMu.Unlock()
	cached := a.piCatalog
	if cached != nil && !refresh {
		return *cached, nil
	}
	catalog, err := pi.DiscoverCatalog(ctx, a.openPi)
	if err != nil {
		if cached != nil {
			return *cached, err
		}
		return fallback, err
	}
	a.piCatalog = &catalog
	return catalog, nil
}

func (a *Service) piChatOptions(ctx context.Context) map[string]any {
	defaults, _ := a.conversationPreferencesForProvider(ctx, model.ProviderPi)
	catalog, _ := a.piOptionsCatalog(ctx, false)
	return map[string]any{
		"provider":     model.ProviderPi,
		"models":       catalog.Models,
		"modes":        []string{},
		"composer":     map[string]any{"commands": catalog.Commands, "modes": []string{}},
		"defaults":     defaults,
		"capabilities": a.providerCapabilities(model.ProviderPi),
	}
}

func (a *Service) PiDiagnosticsHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if a.Execution.Remote != nil {
		var report pi.Diagnostics
		if err := a.Execution.Remote.Call(ctx, execution.Request{Op: "pi-diagnostics"}, &report); err != nil {
			httpx.WriteError(w, 503, "无法在远端环境执行 Pi 检测："+err.Error())
			return
		}
		httpx.WriteJSON(w, 200, report)
		return
	}
	httpx.WriteJSON(w, 200, pi.Diagnose(ctx, a.openPi))
}

func (a *Service) scanPiCatalog(ctx context.Context, scope sessionScope, archived bool) (map[string]model.Session, error) {
	found := map[string]model.Session{}
	if archived || a.Execution.Remote != nil {
		return found, nil
	}
	list, err := pi.ListSessions(a.piSessionsDir())
	if err != nil {
		return found, err
	}
	observed := time.Now().UnixNano()
	for _, item := range list {
		if item.ID == "" || !scope.includes(item.ID, item.Cwd) {
			continue
		}
		rec := model.Session{
			ID:        item.ID,
			Provider:  model.ProviderPi,
			Name:      item.Name,
			Cwd:       item.Cwd,
			CreatedAt: item.CreatedAt,
			UpdatedAt: item.UpdatedAt,
			Source:    model.ProviderPi,
			Available: true,
		}
		found[rec.ID] = rec
		if err := a.Execution.Store.SaveSession(rec, observed); err != nil {
			return found, err
		}
	}
	return found, nil
}

func (a *Service) readPiSessionHistory(ctx context.Context, record model.Session, fullText bool) (SessionHistory, error) {
	history := SessionHistory{
		Session: codex.Session{
			Provider:  model.ProviderPi,
			ID:        record.ID,
			Name:      record.Name,
			Cwd:       record.Cwd,
			CreatedAt: record.CreatedAt,
			UpdatedAt: record.UpdatedAt,
		},
		Entries: []HistoryEntry{},
	}
	if a.Execution.Remote != nil {
		return history, fmt.Errorf("暂不支持在远端 WSL 环境读取 Pi 对话历史")
	}
	if !fullText {
		if run := a.ChatFor(record.ID); run != nil {
			run.mu.Lock()
			busy := run.state.Busy && model.IsPiProvider(run.provider)
			if busy && run.state.TurnID != "" {
				entries := make([]HistoryEntry, 0, len(run.acpPrior)+len(run.state.Entries))
				entries = append(entries, run.acpPrior...)
				entries = append(entries, run.state.Entries...)
				ctxState := run.state.Context
				run.mu.Unlock()
				history.Entries = entries
				if ctxState != nil {
					history.Session.Model = ctxState.Model
					history.Session.Effort = ctxState.Effort
				}
				for _, entry := range entries {
					if entry.Kind == "user" {
						history.HasUserMessage = true
						break
					}
				}
				return history, nil
			}
			run.mu.Unlock()
		}
	}
	path, err := pi.FindSessionFile(a.piSessionsDir(), record.ID)
	if err != nil {
		return history, fmt.Errorf("未找到 Pi 会话记录文件：%w", err)
	}
	parsed, err := pi.ReadSessionFile(path)
	if err != nil {
		return history, err
	}
	history.Session.Model = parsed.Summary.Model
	history.Session.Effort = parsed.Summary.ThinkingLevel
	if parsed.Summary.Name != "" && record.TitleSource != "manual" {
		history.Session.Name = parsed.Summary.Name
	}
	history.Entries = piEntriesFromSession(parsed, fullText)
	for _, entry := range history.Entries {
		if entry.Kind == "user" {
			history.HasUserMessage = true
			break
		}
	}
	return history, nil
}

func piEntriesFromSession(parsed *pi.ParsedSession, fullText bool) []HistoryEntry {
	r := newPiLiveReducer()
	r.fullText = fullText
	return r.loadHistory(parsed)
}

// Keep the replayed sequence counters, but publish only new entries in live updates.
func (r *piLiveReducer) loadHistory(parsed *pi.ParsedSession) []HistoryEntry {
	for _, entry := range parsed.Entries {
		switch entry.Type {
		case "message":
			if entry.Message == nil {
				continue
			}
			r.applyPersistedMessage(*entry.Message, entry.ID)
		case "compaction":
			if strings.TrimSpace(entry.Summary) != "" {
				r.appendNotice("compaction-"+entry.ID, "上下文已压缩："+strings.TrimSpace(entry.Summary))
			}
		case "branch_summary":
			if strings.TrimSpace(entry.Summary) != "" {
				r.appendNotice("branch-"+entry.ID, "分支摘要："+strings.TrimSpace(entry.Summary))
			}
		}
	}
	entries := r.list
	r.list = nil
	clear(r.byID)
	clear(r.blockIDs)
	for i := range entries {
		if entries[i].Status == "inProgress" {
			if entries[i].Kind == "assistant" || entries[i].Kind == "reasoning" {
				entries[i].Status = "completed"
			} else {
				entries[i].Status = "interrupted"
			}
		}
	}
	return entries
}

type piLiveReducer struct {
	turnSeq      int
	assistantSeq int
	toolSeq      int
	list         []HistoryEntry
	byID         map[string]int
	blockIDs     map[int]string // contentIndex -> entry ID for active streaming assistant message
	fullText     bool
}

func newPiLiveReducer() *piLiveReducer {
	return &piLiveReducer{
		byID:     map[string]int{},
		blockIDs: map[int]string{},
	}
}

func (r *piLiveReducer) currentTurn() string {
	if r.turnSeq <= 0 {
		r.turnSeq = 1
	}
	return fmt.Sprintf("pi-turn-%d", r.turnSeq)
}

func (r *piLiveReducer) startTurn(text string, images []string) {
	r.turnSeq++
	// Tool call IDs are scoped to a turn and can be reused on replay.
	clear(r.byID)
	r.toolSeq = 0
	r.blockIDs = map[int]string{}
	id := fmt.Sprintf("pi-user-%d", r.turnSeq)
	entry := HistoryEntry{
		ID:     id,
		TurnID: r.currentTurn(),
		Kind:   "user",
		Text:   text,
		Images: append([]string(nil), images...),
		Status: "completed",
	}
	r.byID[id] = len(r.list)
	r.list = append(r.list, entry)
}

func (r *piLiveReducer) appendNotice(id, text string) {
	if strings.TrimSpace(text) == "" {
		return
	}
	entry := HistoryEntry{
		ID:     id,
		TurnID: r.currentTurn(),
		Kind:   "assistant",
		Text:   text,
		Status: "completed",
	}
	r.byID[id] = len(r.list)
	r.list = append(r.list, entry)
}

func (r *piLiveReducer) entries() []HistoryEntry {
	out := make([]HistoryEntry, len(r.list))
	copy(out, r.list)
	return out
}

func (r *piLiveReducer) boundOutput(s string) string {
	if r.fullText || len(s) <= piMaxOutputBytes {
		return s
	}
	return s[:piMaxOutputBytes] + "\n…（输出已截断）"
}

func (r *piLiveReducer) upsertBlock(contentIndex int, kind string) *HistoryEntry {
	if id, ok := r.blockIDs[contentIndex]; ok {
		if idx, exists := r.byID[id]; exists {
			return &r.list[idx]
		}
	}
	r.assistantSeq++
	id := fmt.Sprintf("pi-%s-%d", kind, r.assistantSeq)
	r.blockIDs[contentIndex] = id
	entry := HistoryEntry{
		ID:     id,
		TurnID: r.currentTurn(),
		Kind:   kind,
		Status: "inProgress",
	}
	r.byID[id] = len(r.list)
	r.list = append(r.list, entry)
	return &r.list[len(r.list)-1]
}

func (r *piLiveReducer) upsertTool(toolCallID, toolName string, args json.RawMessage) *HistoryEntry {
	key := "tool:" + toolCallID
	if toolCallID == "" {
		r.toolSeq++
		toolCallID = fmt.Sprintf("pi-tool-%d", r.toolSeq)
		key = "tool:" + toolCallID
	}
	if idx, ok := r.byID[key]; ok {
		entry := &r.list[idx]
		if terminalStep(entry.Status) {
			return entry
		}
		if toolName != "" && entry.Tool == "" {
			r.decorateTool(entry, toolName, args)
		} else if len(args) > 0 {
			r.decorateTool(entry, toolName, args)
		}
		return entry
	}
	entry := HistoryEntry{
		ID:     key,
		TurnID: r.currentTurn(),
		Kind:   "tool",
		Tool:   toolName,
		Status: "inProgress",
	}
	r.decorateTool(&entry, toolName, args)
	r.byID[key] = len(r.list)
	r.list = append(r.list, entry)
	return &r.list[len(r.list)-1]
}

func (r *piLiveReducer) decorateTool(entry *HistoryEntry, toolName string, args json.RawMessage) {
	if toolName != "" {
		entry.Tool = toolName
	}
	name := strings.ToLower(entry.Tool)
	var parsed map[string]any
	if len(args) > 0 {
		_ = json.Unmarshal(args, &parsed)
	}
	strArg := func(keys ...string) string {
		for _, k := range keys {
			if v, ok := parsed[k].(string); ok && strings.TrimSpace(v) != "" {
				return strings.TrimSpace(v)
			}
		}
		return ""
	}
	switch name {
	case "bash":
		if cwd := strArg("cwd", "workdir", "working_directory"); cwd != "" {
			entry.Cwd = cwd
		}
		entry.Kind = "command"
		entry.ActivityType = "command"
		var command struct {
			Argv []string `json:"argv"`
		}
		if json.Unmarshal(args, &command) == nil && len(command.Argv) > 0 {
			entry.argv = command.Argv
		}
		if cmd := strArg("command", "cmd"); cmd != "" {
			entry.Command = cmd
		}
	case "read":
		entry.ActivityType = "read"
		if p := strArg("path", "file_path", "filePath"); p != "" {
			entry.Command = p
			entry.CommandActions = []HistoryCommandAction{{Type: "read", Path: p}}
		}
	case "ls", "find":
		entry.ActivityType = "list"
		if p := strArg("path", "pattern"); p != "" {
			entry.Command = p
			entry.CommandActions = []HistoryCommandAction{{Type: "list_files", Path: p}}
		}
	case "grep":
		entry.ActivityType = "search"
		if q := strArg("pattern", "query"); q != "" {
			entry.Command = q
			entry.CommandActions = []HistoryCommandAction{{Type: "search", Path: strArg("path")}}
		}
	case "edit", "write":
		entry.ActivityType = "edit"
		if p := strArg("path", "file_path", "filePath"); p != "" {
			entry.Command = p
			entry.FileChanges = []HistoryFileChange{{Path: p}}
		}
	default:
		if entry.Command == "" && len(args) > 0 && string(args) != "{}" && string(args) != "null" {
			s := strings.TrimSpace(string(args))
			if len(s) > 240 {
				s = s[:240] + "…"
			}
			entry.Command = s
		}
	}
}

func (r *piLiveReducer) applyPersistedMessage(msg pi.AgentMessage, entryID string) {
	switch msg.Role {
	case "user":
		text, images := pi.ExtractContentText(msg.Content)
		r.startTurn(text, images)
	case "assistant":
		var blocks []pi.ContentBlock
		if json.Unmarshal(msg.Content, &blocks) == nil {
			for i, b := range blocks {
				switch b.Type {
				case "thinking":
					if strings.TrimSpace(b.Thinking) != "" {
						e := r.upsertBlock(i, "reasoning")
						e.Text = b.Thinking
						e.Status = "completed"
					}
				case "text":
					if b.Text != "" {
						e := r.upsertBlock(i, "assistant")
						e.Text = b.Text
						e.Status = "completed"
					}
				case "toolCall":
					// A requested edit is not evidence it ran. The result
					// message below owns the terminal state.
					r.upsertTool(b.ID, b.Name, b.Arguments)
				}
			}
			r.blockIDs = map[int]string{}
		}
	case "toolResult":
		e := r.upsertTool(msg.ToolCallID, msg.ToolName, nil)
		if terminalStep(e.Status) {
			return
		}
		text, _ := pi.ExtractContentText(msg.Content)
		if text != "" {
			out := r.boundOutput(text)
			e.Output = &out
		}
		if msg.IsError {
			e.Status = "failed"
		} else {
			e.Status = "completed"
		}
	case "bashExecution":
		id := "pi-bash-" + entryID
		status := "completed"
		if msg.Cancelled {
			status = "interrupted"
		} else if msg.ExitCode != nil && *msg.ExitCode != 0 {
			status = "failed"
		}
		out := r.boundOutput(msg.Output)
		entry := HistoryEntry{
			ID:           id,
			TurnID:       r.currentTurn(),
			Kind:         "command",
			ActivityType: "command",
			Tool:         "bash",
			Command:      msg.Command,
			Output:       &out,
			ExitCode:     msg.ExitCode,
			Status:       status,
		}
		r.byID[id] = len(r.list)
		r.list = append(r.list, entry)
	}
}

func (r *piLiveReducer) applyLiveEvent(ev pi.Event) (changedTitle string, toolEntry *HistoryEntry, assistantErr string) {
	switch ev.Type {
	case "message_start":
		var m pi.MessageEvent
		if json.Unmarshal(ev.Raw, &m) == nil && m.Message.Role == "assistant" {
			r.blockIDs = map[int]string{}
		}
	case "message_update":
		var u pi.MessageUpdateEvent
		if json.Unmarshal(ev.Raw, &u) != nil {
			return "", nil, ""
		}
		ae := u.AssistantMessageEvent
		switch ae.Type {
		case "text_delta", "thinking_delta", "text_end", "thinking_end":
			// Replay skips empty blocks. Allocate an ID only once a block has content.
			kind := "assistant"
			if strings.HasPrefix(ae.Type, "thinking_") {
				kind = "reasoning"
			}
			delta := strings.HasSuffix(ae.Type, "_delta")
			text := ae.Content
			if delta {
				text = ae.Delta
			}
			if _, started := r.blockIDs[ae.ContentIndex]; !started {
				if text == "" || (kind == "reasoning" && strings.TrimSpace(text) == "") {
					break
				}
			}
			e := r.upsertBlock(ae.ContentIndex, kind)
			if delta {
				e.Text += text
			} else {
				if text != "" {
					e.Text = text
				}
				e.Status = "completed"
			}
		case "toolcall_start":
			if ae.ID != "" {
				e := r.upsertTool(ae.ID, ae.ToolName, nil)
				return "", e, ""
			}
		case "toolcall_end":
			if ae.ToolCall != nil {
				e := r.upsertTool(ae.ToolCall.ID, ae.ToolCall.Name, ae.ToolCall.Arguments)
				return "", e, ""
			}
		}
	case "message_end":
		var m pi.MessageEvent
		if json.Unmarshal(ev.Raw, &m) != nil {
			return "", nil, ""
		}
		if m.Message.Role == "assistant" {
			var blocks []pi.ContentBlock
			if json.Unmarshal(m.Message.Content, &blocks) == nil {
				for i, b := range blocks {
					switch b.Type {
					case "text":
						if b.Text != "" {
							e := r.upsertBlock(i, "assistant")
							e.Text = b.Text
							e.Status = "completed"
						}
					case "thinking":
						if strings.TrimSpace(b.Thinking) != "" {
							e := r.upsertBlock(i, "reasoning")
							e.Text = b.Thinking
							e.Status = "completed"
						}
					case "toolCall":
						r.upsertTool(b.ID, b.Name, b.Arguments)
					}
				}
			}
			for _, id := range r.blockIDs {
				if idx, ok := r.byID[id]; ok && r.list[idx].Status == "inProgress" {
					r.list[idx].Status = "completed"
				}
			}
			r.blockIDs = map[int]string{}
			if m.Message.StopReason == "error" && m.Message.ErrorMessage != "" {
				assistantErr = m.Message.ErrorMessage
			}
		}
	case "tool_execution_start":
		var te pi.ToolExecutionEvent
		if json.Unmarshal(ev.Raw, &te) == nil {
			e := r.upsertTool(te.ToolCallID, te.ToolName, te.Args)
			if terminalStep(e.Status) {
				return "", nil, ""
			}
			e.Status = "inProgress"
			if e.StartedAtMs == nil {
				now := time.Now().UnixMilli()
				e.StartedAtMs = &now
			}
			return "", e, ""
		}
	case "tool_execution_update":
		var te pi.ToolExecutionEvent
		if json.Unmarshal(ev.Raw, &te) == nil {
			e := r.upsertTool(te.ToolCallID, te.ToolName, te.Args)
			if terminalStep(e.Status) {
				return "", nil, ""
			}
			if text := pi.ExtractToolResultText(te.PartialResult); text != "" {
				out := r.boundOutput(text)
				e.Output = &out
			}
			return "", e, ""
		}
	case "tool_execution_end":
		var te pi.ToolExecutionEvent
		if json.Unmarshal(ev.Raw, &te) == nil {
			e := r.upsertTool(te.ToolCallID, te.ToolName, te.Args)
			if terminalStep(e.Status) {
				return "", nil, ""
			}
			if text := pi.ExtractToolResultText(te.Result); text != "" {
				out := r.boundOutput(text)
				e.Output = &out
			}
			if te.DurationMs != nil {
				d := *te.DurationMs
				e.DurationMs = &d
			}
			now := time.Now().UnixMilli()
			e.CompletedAtMs = &now
			if te.IsError {
				e.Status = "failed"
			} else {
				e.Status = "completed"
			}
			return "", e, ""
		}
	case "session_info_changed":
		var info pi.SessionInfoChangedEvent
		if json.Unmarshal(ev.Raw, &info) == nil && strings.TrimSpace(info.Name) != "" {
			return strings.TrimSpace(info.Name), nil, ""
		}
	}
	return "", nil, assistantErr
}

func makePiExtensionApproval(req pi.ExtensionUIRequest) (ChatApproval, bool) {
	rawID, _ := json.Marshal(req.ID)
	rawReq, _ := json.Marshal(req)
	title := strings.TrimSpace(req.Title)
	if title == "" {
		title = "Pi 扩展请求确认"
	}
	switch req.Method {
	case "confirm":
		return ChatApproval{
			ID:        model.NewID(),
			Kind:      "pi_extension_ui",
			Title:     title,
			Details:   req.Message,
			CanAccept: true,
			Choices: []ChatApprovalChoice{
				{ID: "confirm", Label: "确认", Accepts: true},
				{ID: "cancel", Label: "取消", Accepts: false},
			},
			rpcID:  rawID,
			method: "pi/confirm",
			params: rawReq,
		}, true
	case "select":
		choices := make([]ChatApprovalChoice, 0, len(req.Options)+1)
		for _, opt := range req.Options {
			choices = append(choices, ChatApprovalChoice{ID: opt, Label: opt, Accepts: true})
		}
		choices = append(choices, ChatApprovalChoice{ID: "__cancel__", Label: "取消", Accepts: false})
		return ChatApproval{
			ID:        model.NewID(),
			Kind:      "pi_extension_ui",
			Title:     title,
			Details:   req.Message,
			CanAccept: false,
			Choices:   choices,
			rpcID:     rawID,
			method:    "pi/select",
			params:    rawReq,
		}, true
	case "input", "editor":
		field := map[string]any{"type": "string", "title": title}
		if req.Placeholder != "" {
			field["description"] = req.Placeholder
		}
		if req.Prefill != "" {
			field["default"] = req.Prefill
		}
		synthetic, _ := json.Marshal(map[string]any{
			"mode":       "form",
			"serverName": "Pi",
			"message":    req.Message,
			"requestedSchema": map[string]any{
				"type":                 "object",
				"properties":           map[string]any{"value": field},
				"required":             []string{"value"},
				"additionalProperties": false,
			},
		})
		approval := ChatApproval{
			ID:        model.NewID(),
			Kind:      "elicitation",
			Title:     title,
			CanAccept: true,
			rpcID:     rawID,
			method:    "pi/" + req.Method,
			params:    synthetic,
		}
		makeElicitation(&approval)
		return approval, true
	default:
		return ChatApproval{}, false
	}
}

func piApprovalReply(pending *ChatApproval, choice ChatApprovalChoice, content json.RawMessage) (any, error) {
	switch pending.method {
	case "pi/confirm":
		if choice.Accepts {
			return map[string]any{"confirmed": true}, nil
		}
		return map[string]any{"confirmed": false}, nil
	case "pi/select":
		if !choice.Accepts || choice.ID == "__cancel__" {
			return map[string]any{"cancelled": true}, nil
		}
		return map[string]any{"value": choice.ID}, nil
	case "pi/input", "pi/editor":
		if !choice.Accepts {
			return map[string]any{"cancelled": true}, nil
		}
		var values map[string]any
		if err := json.Unmarshal(content, &values); err != nil {
			return nil, fmt.Errorf("请填写有效内容")
		}
		val, _ := values["value"].(string)
		return map[string]any{"value": val}, nil
	default:
		return map[string]any{"cancelled": true}, nil
	}
}
