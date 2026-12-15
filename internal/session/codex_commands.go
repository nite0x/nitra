package session

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/execution"
)

func (a *Service) composerMethods(ctx context.Context) map[string]bool {
	a.composerMu.Lock()
	defer a.composerMu.Unlock()
	if time.Now().Before(a.composerExpiry) {
		return a.methods
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	var methods map[string]bool
	var err error
	if a.Execution.Remote != nil {
		err = a.Execution.Remote.Call(ctx, execution.Request{Op: "codex-composer-methods"}, &methods)
	} else {
		methods, err = codex.ComposerMethods(ctx)
	}
	if err != nil {
		if ctx.Err() == nil {
			a.methods = nil
			a.composerExpiry = time.Now().Add(10 * time.Second)
		}
		return nil
	}
	a.methods = methods
	a.composerExpiry = time.Now().Add(time.Minute)
	return methods
}

type nativeCommand struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

func codexComposer(methods map[string]bool, modes []string) map[string]any {
	commands := []nativeCommand{}
	if methods["thread/compact/start"] {
		commands = append(commands, nativeCommand{"compact", "压缩对话上下文"})
	}
	if methods["review/start"] {
		commands = append(commands, nativeCommand{"review", "审查未提交的改动，或输入审查要求"})
	}
	if methods["thread/goal/get"] && methods["thread/goal/set"] && methods["thread/goal/clear"] {
		commands = append(commands, nativeCommand{"goal", "查看目标，或输入目标、pause、resume、clear"})
	}
	return map[string]any{"modes": modes, "native": commands, "skills": methods == nil || methods["skills/list"], "plugins": methods["plugin/installed"] || methods["plugin/list"], "mcp": methods["mcpServerStatus/list"]}
}

// Only a recognized, explicitly tagged composer submission can invoke an RPC.
func nativeRequest(session, name, text string) (string, map[string]any, error) {
	token := "/" + name
	if !strings.HasPrefix(text, token) || strings.Fields(text)[0] != token {
		return "", nil, fmt.Errorf("命令与输入不匹配")
	}
	arg := strings.TrimSpace(strings.TrimPrefix(text, token))
	p := map[string]any{"threadId": session}
	switch name {
	case "compact":
		if arg != "" {
			return "", nil, fmt.Errorf("/compact 不接受参数")
		}
		return "thread/compact/start", p, nil
	case "review":
		target := map[string]any{"type": "uncommittedChanges"}
		if arg != "" {
			target = map[string]any{"type": "custom", "instructions": arg}
		}
		p["target"] = target
		p["delivery"] = "inline"
		return "review/start", p, nil
	case "goal":
		if arg == "" {
			return "thread/goal/get", p, nil
		}
		p["origin"] = "user"
		switch arg {
		case "clear":
			return "thread/goal/clear", p, nil
		case "pause":
			p["status"] = "paused"
		case "resume":
			p["status"] = "active"
		default:
			p["objective"] = arg
			p["status"] = "active"
		}
		return "thread/goal/set", p, nil
	}
	return "", nil, fmt.Errorf("不支持的原生命令")
}

type nativeResult struct {
	Turn struct {
		ID string `json:"id"`
	} `json:"turn"`
	Goal    *struct{ Objective, Status string } `json:"goal"`
	Cleared bool                                `json:"cleared"`
}

func (r nativeResult) goalNotice() string {
	if r.Cleared {
		return "Codex 已清除目标"
	}
	if r.Goal == nil {
		return "Codex 当前没有目标"
	}
	return fmt.Sprintf("Codex · %s · %s", r.Goal.Status, r.Goal.Objective)
}

// A goal may change state before or after its final turn/completed event.
func (run *ChatRun) goalEvent(e codex.Event) (active, handled bool) {
	if e.Method != "thread/goal/updated" && e.Method != "thread/goal/cleared" {
		return false, false
	}
	var update struct {
		ThreadID string
		nativeResult
	}
	if json.Unmarshal(e.Params, &update) != nil || update.ThreadID != run.session {
		return false, false
	}
	update.Cleared = e.Method == "thread/goal/cleared"
	run.change(func(s *ChatState) { s.Notice = update.goalNotice() })
	return update.Goal != nil && update.Goal.Status == "active", true
}

// Compact and active goals return no turn ID. Keep the subscription alive
// until the server announces the real turn ID, then use normal event handling.
func (run *ChatRun) nativeTurn(ctx context.Context, c codex.LiveClient, timeout time.Duration) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	for {
		select {
		case <-ctx.Done():
			return "", fmt.Errorf("未确认命令运行轮次，请刷新历史检查进展")
		case e, ok := <-c.Events():
			if !ok {
				return "", fmt.Errorf("Codex 实时连接断开")
			}
			if active, handled := run.goalEvent(e); handled && !active {
				return "", fmt.Errorf("目标已停止")
			}
			var p struct {
				ThreadID string `json:"threadId"`
				Turn     struct{ ID string }
				Error    struct{ Message string }
			}
			if json.Unmarshal(e.Params, &p) != nil || p.ThreadID != run.session {
				continue
			}
			if e.Method == "turn/started" && p.Turn.ID != "" {
				return p.Turn.ID, nil
			}
			if e.Method == "error" && p.Error.Message != "" {
				return "", fmt.Errorf("%s", p.Error.Message)
			}
		}
	}
}
