package session

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/model"
)

// Opt-in local UI fixture: exercises the production HTTP/SSE path with an
// in-memory Codex stand-in. It never submits a model request or uses user data.
type browserLive struct {
	*fakeLiveClient
	decision chan string
	stop     chan struct{}
	once     sync.Once
}

func (c *browserLive) Close() { c.once.Do(func() { close(c.stop) }) }
func (c *browserLive) Reply(id json.RawMessage, result any) error {
	raw, _ := json.Marshal(result)
	c.decision <- string(raw)
	return nil
}
func (c *browserLive) Call(ctx context.Context, method string, params any, out any) error {
	if method == "thread/prediction/request" {
		c.event("thread/prediction/updated", map[string]any{"sourceTurnId": params.(map[string]any)["sourceTurnId"], "result": map[string]any{"type": "completed", "text": "请继续检查边界情况，并运行相关测试。"}})
		return nil
	}
	if method == "thread/start" {
		c.session = "browser-" + model.NewID()
	}
	if method == "thread/read" || method == "thread/resume" {
		c.session = params.(map[string]any)["threadId"].(string)
	}
	if method == "turn/steer" {
		p := params.(map[string]any)
		text, _ := p["input"].([]any)[0].(map[string]any)["text"].(string)
		c.event("item/completed", map[string]any{"turnId": "turn", "item": map[string]any{"type": "userMessage", "id": p["clientUserMessageId"], "content": chatTurnInput(text, nil)}})
		if out != nil {
			raw, _ := json.Marshal(map[string]any{"turnId": "turn"})
			return json.Unmarshal(raw, out)
		}
		return nil
	}
	if method == "model/list" || method == "collaborationMode/list" {
		return (&controlsLive{fakeLiveClient: c.fakeLiveClient}).Call(ctx, method, params, out)
	}
	err := c.fakeLiveClient.Call(ctx, method, params, out)
	if method == "turn/interrupt" {
		c.Close()
	}
	if method == "turn/start" {
		p := params.(map[string]any)
		// Image-only requests have no text item; keep the UI stand-in usable.
		input, _ := p["input"].([]any)[0].(map[string]any)["text"].(string)
		go func() {
			c.event("item/started", map[string]any{"turnId": "turn", "item": map[string]any{"type": "userMessage", "id": "new-user", "content": []any{map[string]any{"type": "text", "text": input}}}})
			c.event("item/started", map[string]any{"turnId": "turn", "item": map[string]any{"type": "agentMessage", "id": "new-reply", "text": ""}})
			for _, text := range []string{"已收到补充说明。", "我会先检查当前项目，", "然后运行相关测试。"} {
				select {
				case <-time.After(200 * time.Millisecond):
				case <-c.stop:
					return
				}
				c.event("item/agentMessage/delta", map[string]any{"turnId": "turn", "itemId": "new-reply", "delta": text})
			}
			if strings.Contains(input, "停止") {
				select {
				case <-time.After(20 * time.Second):
				case <-c.stop:
					return
				}
			}
			if strings.Contains(input, "问询") {
				c.request("item/tool/requestUserInput", "browser-question", map[string]any{"questions": []any{
					map[string]any{"id": "title", "header": "标题", "question": "对话标题你希望怎么处理？", "isOther": true, "options": []any{
						map[string]any{"label": "首轮完成后自动生成简短主题（推荐）", "description": "保留手动改名"},
						map[string]any{"label": "创建时可填写标题", "description": "未填写则暂用首条消息"},
					}},
					map[string]any{"id": "scope", "header": "适用范围", "question": "应用到哪些对话？", "isOther": true, "options": []any{
						map[string]any{"label": "仅新建对话", "description": "保留已有对话标题"},
						map[string]any{"label": "所有对话", "description": "统一使用新规则"},
					}},
				}})
				select {
				case decision := <-c.decision:
					c.event("item/completed", map[string]any{"turnId": "turn", "item": map[string]any{"id": "new-reply", "type": "agentMessage", "text": "已收到问询回答：\n\n" + decision}})
					c.event("turn/completed", map[string]any{"turn": map[string]any{"id": "turn", "status": "completed"}})
				case <-c.stop:
				}
				return
			}
			if strings.Contains(input, "MCP") {
				for index, request := range []map[string]any{
					{"serverName": "apix", "mode": "form", "message": `Allow the apix MCP server to run tool "list_mcp_servers"?`, "requestedSchema": map[string]any{"type": "object", "properties": map[string]any{}}, "_meta": map[string]any{"codex_approval_kind": "mcp_tool_call", "persist": []string{"session", "always"}}},
					{"serverName": "fixture", "mode": "form", "message": "请选择测试环境和检查项目", "requestedSchema": map[string]any{"type": "object", "required": []string{"environment", "count", "enabled", "projects"}, "properties": map[string]any{
						"environment": map[string]any{"type": "string", "title": "测试环境", "oneOf": []any{map[string]any{"const": "test", "title": "测试环境"}, map[string]any{"const": "staging", "title": "预发布环境"}}},
						"count":       map[string]any{"type": "integer", "title": "执行次数", "minimum": 1, "maximum": 5, "default": 1},
						"enabled":     map[string]any{"type": "boolean", "title": "运行检查", "default": false},
						"projects":    map[string]any{"type": "array", "title": "检查项目", "minItems": 1, "items": map[string]any{"type": "string", "enum": []string{"frontend", "backend"}}},
					}}},
					{"serverName": "fixture", "mode": "url", "message": "在浏览器中完成操作后回到侧栏确认", "url": "https://example.com/fixture-login", "elicitationId": "fixture-login"},
				} {
					c.request("mcpServer/elicitation/request", fmt.Sprintf("browser-mcp-%d", index), request)
					select {
					case <-c.decision:
					case <-c.stop:
						return
					}
				}
				c.event("item/completed", map[string]any{"turnId": "turn", "item": map[string]any{"id": "new-reply", "type": "agentMessage", "text": "侧栏已完成工具授权、表单填写和 URL 流程确认。"}})
				c.event("turn/completed", map[string]any{"turn": map[string]any{"id": "turn", "status": "completed"}})
				return
			}
			c.event("item/started", map[string]any{"turnId": "turn", "item": map[string]any{"id": "new-command", "type": "commandExecution", "command": "go test ./...", "cwd": c.cwd, "status": "inProgress"}})
			c.request("item/commandExecution/requestApproval", "browser-approval", map[string]any{"itemId": "new-command", "command": "go test ./...", "cwd": c.cwd, "reason": "验证当前修改需要执行测试", "availableDecisions": []string{"accept", "decline"}})
			select {
			case decision := <-c.decision:
				status, output, exit := "completed", "ok  example/project  0.04s\n", 0
				if strings.Contains(decision, "decline") {
					status, output, exit = "declined", "用户拒绝执行命令", 1
				}
				c.event("item/commandExecution/outputDelta", map[string]any{"turnId": "turn", "itemId": "new-command", "delta": output})
				c.event("item/completed", map[string]any{"turnId": "turn", "item": map[string]any{"id": "new-command", "type": "commandExecution", "command": "go test ./...", "cwd": c.cwd, "status": status, "aggregatedOutput": output, "exitCode": exit, "durationMs": 40}})
			case <-c.stop:
				return
			}
			c.event("item/completed", map[string]any{"turnId": "turn", "item": map[string]any{"id": "new-reply", "type": "agentMessage", "text": "已完成本轮检查，你可以继续补充要求。"}})
			c.event("turn/completed", map[string]any{"turn": map[string]any{"id": "turn", "status": "completed"}})
		}()
	}
	return err
}
func TestBrowserChatFixture(t *testing.T) {
	if os.Getenv("WORKTREE_HUB_BROWSER_CHAT") != "1" {
		t.Skip("opt-in browser fixture")
	}
	a, q, _, _ := chatFixture(t)

	a.openLive = func(context.Context) (codex.LiveClient, error) {
		return &browserLive{fakeLiveClient: &fakeLiveClient{updates: make(chan codex.Event, 256), cwd: q.Path}, decision: make(chan string, 2), stop: make(chan struct{})}, nil
	}
	a.openSessions = func(context.Context) (codex.SessionClient, error) {
		return &fakeSessionClient{request: func(method string, p map[string]any) (any, error) {
			s := codex.Session{ID: "session", Name: "功能实现与测试", Cwd: q.Path, UpdatedAt: time.Now().Unix(), HistoryMode: "paginated"}
			if method == "model/list" {
				return map[string]any{"data": []any{map[string]any{"id": "model", "model": "model", "displayName": "验收模型", "isDefault": true, "supportedReasoningEfforts": []any{map[string]any{"reasoningEffort": "medium"}, map[string]any{"reasoningEffort": "high"}}}}}, nil
			}
			if method == "collaborationMode/list" {
				return map[string]any{"data": []any{map[string]any{"mode": "plan"}, map[string]any{"mode": "default"}}}, nil
			}
			if method == "thread/name/set" {
				return map[string]any{}, nil
			}
			if method == "thread/list" {
				stored, _ := a.Execution.Store.Sessions()
				all := []codex.Session{}
				for _, entry := range stored {
					archived, _ := p["archived"].(bool)
					if entry.Archived != archived {
						continue
					}
					all = append(all, codex.Session{ID: entry.ID, Name: entry.Name, Cwd: entry.Cwd, CreatedAt: entry.CreatedAt, UpdatedAt: entry.UpdatedAt, HistoryMode: "paginated"})
				}
				return codex.SessionPage{Data: all}, nil
			}
			if method == "thread/read" {
				s.ID = p["threadId"].(string)
				if stored, err := a.Execution.Store.Session(s.ID); err == nil {
					s.Name = stored.Name
				}
				s.Model = "model"
				s.Effort = "medium"
				return map[string]any{"thread": s}, nil
			}
			return map[string]any{"data": []any{map[string]any{"turnId": "saved", "item": map[string]any{"id": "saved-reply", "type": "agentMessage", "text": "已阅读工作区说明，准备继续实现。"}}, map[string]any{"turnId": "saved", "item": map[string]any{"id": "saved-user", "type": "userMessage", "content": []any{map[string]any{"type": "text", "text": "请先阅读工作区说明并检查当前项目。"}}}}}}, nil
		}}, nil
	}
	a.Execution.Launch = func(plan model.LaunchPlan, _ func()) error {
		child := exec.Command("sleep", "1800")
		if err := child.Start(); err != nil {
			return err
		}
		t.Cleanup(func() { _ = child.Process.Kill(); _ = child.Wait() })
		a.bridgeMu.Lock()
		b := a.bridges[strings.TrimPrefix(plan.Args[len(plan.Args)-1], "unix://")]
		a.bridgeMu.Unlock()
		b.mu.Lock()
		b.connected = true
		b.bound = true
		b.active = true
		b.peer = child.Process
		b.mu.Unlock()
		go func() {
			tick := time.NewTicker(200 * time.Millisecond)
			defer tick.Stop()
			for range tick.C {
				if _, err := os.Stat("/tmp/worktree-hub-finish-terminal-turn"); err == nil {
					b.mu.Lock()
					b.active = false
					b.mu.Unlock()
					return
				}
			}
		}()
		return nil
	}
	a.terminalConflict = func(string, string) error {
		if _, err := os.Stat("/tmp/worktree-hub-chat-terminal-busy"); err == nil {
			return &execution.SessionConflictError{Message: "此工作目录仍有 Codex 终端打开，请先退出终端中的 Codex"}
		}
		return nil
	}
	production := a.handler()
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/environments" {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"environments": []any{map[string]any{"id": "local", "name": "本机", "connected": true}}, "distributions": []string{}, "wsl_supported": false})
			return
		}
		production.ServeHTTP(w, r)
	}))
	listener, err := net.Listen("tcp", "127.0.0.1:44317")
	if err != nil {
		t.Fatal(err)
	}
	server.Listener = listener
	server.Start()
	defer server.Close()
	fmt.Println("CHAT_FIXTURE_READY http://localhost:44317/#/sessions/session")
	time.Sleep(30 * time.Minute)
}
