package session

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode"

	"github.com/nite0x/nitra/internal/agentprompt"
	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/model"
)

// Start once after the first input is accepted and the thread can be read from
// another connection. Title inference never owns the main turn's event stream.
func (a *Service) startSessionTitle(run *ChatRun, text string) {
	if initialSessionTitle(text) == "" {
		return
	}
	record, err := a.Execution.Store.Session(run.session)
	if err != nil || record.Archived || (record.TitleSource != "initial" && record.TitleSource != "") {
		return
	}
	a.chatMu.Lock()
	defer a.chatMu.Unlock()
	if a.chatsClosing || a.titleRuns[run] != nil {
		return
	}
	if a.titleRuns == nil {
		a.titleRuns = map[*ChatRun]*backgroundTask{}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	title := &backgroundTask{cancel: cancel, finished: make(chan struct{})}
	a.titleRuns[run] = title
	go func() {
		defer cancel()
		defer func() {
			a.chatMu.Lock()
			delete(a.titleRuns, run)
			close(title.finished)
			a.chatMu.Unlock()
		}()
		a.generateSessionTitle(ctx, run, record, text)
	}()
}

func (a *Service) generateSessionTitle(ctx context.Context, run *ChatRun, record model.Session, text string) {
	// The background worker has its own lifetime: completing or interrupting the
	// main turn must not cancel naming based only on the accepted first input.
	c, err := a.openTitleLive(ctx)
	if err != nil {
		a.fallbackSessionTitle(ctx, run, record, text, c)
		return
	}
	c = a.inspectPromptClient(c, "title", run.session)
	defer c.Close()
	state := run.snapshot()
	model := ""
	if state.Context != nil {
		model = state.Context.Model
	}
	settings, err := a.sessionTitleSettings()
	if err != nil {
		a.fallbackSessionTitle(ctx, run, record, text, c)
		return
	}
	if settings.Model != "" {
		model = settings.Model
	}
	name, err := generateTitle(ctx, c, record.Cwd, model, text)
	if err != nil {
		a.fallbackSessionTitle(ctx, run, record, text, c)
		return
	}
	if !a.writeSessionTitle(run, record, name, "generated", func(method string, params, out any) error {
		return c.Call(ctx, method, params, out)
	}) {
		// An uncertain remote write must not be blindly retried. Keep the
		// deterministic fallback locally until fresh metadata can reconcile it.
		a.fallbackSessionTitle(ctx, run, record, text, nil)
	}
}

// Fall back only after inference fails, with a separate write deadline.
// Shutdown must not start another operation.
func (a *Service) fallbackSessionTitle(ctx context.Context, run *ChatRun, record model.Session, text string, c codex.LiveClient) {
	if ctx.Err() == context.Canceled {
		return
	}
	name := initialSessionTitle(text)
	if name == "" {
		return
	}
	fallbackCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if c == nil {
		// Keep a useful local label even while the provider is unavailable.
		a.writeSessionTitle(run, record, name, "initial", nil)
		return
	}
	if !a.writeSessionTitle(run, record, name, "initial", func(method string, params, out any) error {
		return c.Call(fallbackCtx, method, params, out)
	}) {
		a.writeSessionTitle(run, record, name, "initial", nil)
	}
}

// writeSessionTitle reports whether the result was saved or superseded by a
// protected title. False allows a local fallback after a provider failure.
func (a *Service) writeSessionTitle(run *ChatRun, record model.Session, name, source string, call func(string, any, any) error) bool {
	// Serialize the final check and write with Nitra's manual rename control.
	// Never hold this lock during inference.
	releaseControl := a.lockSessionControl(run.session)
	defer releaseControl()
	current, err := a.Execution.Store.Session(run.session)
	if err != nil || current.Archived || current.TitleChangedAt != record.TitleChangedAt || current.TitleSource != record.TitleSource || current.Name != record.Name {
		return true
	}
	var actual struct {
		Thread codex.Session `json:"thread"`
	}
	if call != nil {
		if err := call("thread/read", map[string]any{"threadId": run.session, "includeTurns": false}, &actual); err != nil {
			return false
		}
		if actual.Thread.ID != run.session || sessionName(actual.Thread) != record.Name {
			return true
		}
		if err := call("thread/name/set", map[string]any{"threadId": run.session, "name": name}, nil); err != nil {
			run.change(func(s *ChatState) { s.Notice = "主题标题同步未确认，请刷新核对或手动重命名。" })
			return false
		}
	}
	if err := a.Execution.Store.SetSessionTitle(run.session, name, source); err != nil {
		run.change(func(s *ChatState) { s.Notice = "主题标题已写入 Codex，请刷新同步名称。" })
		return true
	}
	run.change(func(s *ChatState) {
		s.SessionName = name
		if source == "initial" {
			s.Notice = "主题标题生成未完成，已使用首条消息作为备用标题。"
		}
	})
	if currentRun := a.ChatFor(run.session); currentRun != nil && currentRun != run {
		currentRun.change(func(s *ChatState) { s.SessionName = name })
	}
	return true
}

// Use a separate, ephemeral thread: naming instructions and its generated reply
// must never appear in the user's persisted conversation.
func generateTitle(ctx context.Context, c codex.LiveClient, cwd, model, text string) (string, error) {
	params, err := codex.ReadOnlyThreadParams(ctx, c, cwd, agentprompt.Title)
	if err != nil {
		return "", err
	}
	if model != "" {
		params["model"] = model
	}
	var started struct {
		Model  string `json:"model"`
		Thread struct {
			ID string `json:"id"`
		} `json:"thread"`
	}
	if err := c.Call(ctx, "thread/start", params, &started); err != nil {
		return "", err
	}
	if started.Thread.ID == "" {
		return "", fmt.Errorf("missing title thread")
	}
	thread, turn, completed := started.Thread.ID, "", false
	defer func() {
		endCtx, end := context.WithTimeout(context.Background(), 2*time.Second)
		defer end()
		if turn != "" && !completed {
			_ = c.Call(endCtx, "turn/interrupt", map[string]any{"threadId": thread, "turnId": turn}, nil)
		}
		_ = c.Call(endCtx, "thread/unsubscribe", map[string]any{"threadId": thread}, nil)
	}()
	if model != "" && started.Model != "" && started.Model != model {
		return "", fmt.Errorf("title model changed unexpectedly")
	}
	bound := func(s string) string {
		runes := []rune(s)
		return string(runes[:min(len(runes), 4000)])
	}
	data, _ := json.Marshal(map[string]string{"user": bound(text)})
	var result struct {
		Turn struct {
			ID string `json:"id"`
		} `json:"turn"`
	}
	if err := c.Call(ctx, "turn/start", map[string]any{
		"threadId": thread, "input": chatTurnInput(fmt.Sprintf(agentprompt.TitleInput, data), nil),
		"effort":       "low",
		"outputSchema": map[string]any{"type": "object", "properties": map[string]any{"title": map[string]any{"type": "string"}}, "required": []string{"title"}, "additionalProperties": false},
	}, &result); err != nil {
		return "", err
	}
	turn = result.Turn.ID
	if turn == "" {
		return "", fmt.Errorf("missing title turn")
	}
	output := ""
	for {
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case event, ok := <-c.Events():
			if !ok {
				return "", fmt.Errorf("title connection closed")
			}
			var p struct {
				ThreadID string           `json:"threadId"`
				TurnID   string           `json:"turnId"`
				Item     codexHistoryItem `json:"item"`
				Turn     struct {
					ID     string `json:"id"`
					Status string `json:"status"`
				} `json:"turn"`
			}
			if json.Unmarshal(event.Params, &p) != nil || p.ThreadID != thread || (p.TurnID != "" && p.TurnID != turn) {
				continue
			}
			if len(event.ID) > 0 {
				return "", fmt.Errorf("unexpected title approval")
			}
			if event.Method == "item/started" && p.Item.Type != "agentMessage" && p.Item.Type != "reasoning" && p.Item.Type != "userMessage" {
				return "", fmt.Errorf("unexpected title item: %s", p.Item.Type)
			}
			if event.Method == "item/completed" && p.Item.Type == "agentMessage" {
				if len(p.Item.Text) > 4096 {
					return "", fmt.Errorf("oversized title output")
				}
				output = p.Item.Text
			}
			if event.Method == "turn/completed" && p.Turn.ID == turn {
				completed = true
				var v struct {
					Title string `json:"title"`
				}
				if p.Turn.Status != "completed" || json.Unmarshal([]byte(output), &v) != nil {
					return "", fmt.Errorf("invalid title result")
				}
				name := strings.TrimSpace(v.Title)
				if name == "" || strings.ContainsAny(name, "\r\n") {
					return "", fmt.Errorf("empty or multiline title")
				}
				name = initialSessionTitle(name)
				if name == "" {
					return "", fmt.Errorf("title has no usable text")
				}
				return name, nil
			}
		}
	}
}

var (
	titleImage   = regexp.MustCompile(`!\[[^\]]*\]\([^)]*\)`)
	titleLink    = regexp.MustCompile(`\[([^\]]+)\]\([^)]*\)`)
	titleList    = regexp.MustCompile(`^(?:[-+*]|[0-9]+[.)])\s+(?:\[[ xX]\]\s*)?`)
	titleContext = regexp.MustCompile(`^<([A-Za-z_][A-Za-z0-9_-]*)(?:\s[^>]*)?>`)
)

// initialSessionTitle is a deterministic label, not a summary. Only the first
// useful prose line is considered; code, attachments and context blocks stay out.
func initialSessionTitle(text string) string {
	var fence, contextTag string
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if fence != "" {
			if strings.HasPrefix(line, fence) {
				fence = ""
			}
			continue
		}
		if strings.HasPrefix(line, "```") || strings.HasPrefix(line, "~~~") {
			fence = line[:3]
			continue
		}
		if contextTag != "" {
			if strings.Contains(line, "</"+contextTag+">") {
				contextTag = ""
			}
			continue
		}
		if tag := titleContext.FindStringSubmatch(line); len(tag) > 0 {
			if !strings.HasSuffix(tag[0], "/>") && !strings.Contains(line, "</"+tag[1]+">") {
				contextTag = tag[1]
			}
			continue
		}
		if strings.HasPrefix(line, "</") || strings.HasPrefix(line, "<!--") {
			continue
		}
		line = strings.TrimLeft(line, "#> \t")
		line = titleList.ReplaceAllString(line, "")
		line = titleImage.ReplaceAllString(line, "")
		line = titleLink.ReplaceAllString(line, "$1")
		line = strings.NewReplacer("**", "", "__", "", "~~", "", "`", "").Replace(line)
		line = strings.Map(func(r rune) rune {
			if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
				return -1
			}
			return r
		}, line)
		line = strings.Join(strings.Fields(line), " ")
		if strings.Trim(line, " -*_~#>") == "" || strings.HasPrefix(line, "http://") || strings.HasPrefix(line, "https://") {
			continue
		}
		runes := []rune(line)
		if len(runes) > 28 {
			return strings.TrimSpace(string(runes[:27])) + "…"
		}
		return line
	}
	return ""
}

// InitialTitle extracts the first useful prose line without starting another provider.
func InitialTitle(text string) string { return initialSessionTitle(text) }

// BotTitle uses the configured ephemeral Codex naming thread without registering a project conversation.
func (a *Service) BotTitle(ctx context.Context, cwd, model, text string) (string, error) {
	settings, err := a.sessionTitleSettings()
	if err != nil {
		return "", err
	}
	if settings.Model != "" {
		model = settings.Model
	}
	client, err := a.openTitleLive(ctx)
	if err != nil {
		return "", err
	}
	defer client.Close()
	return generateTitle(ctx, client, cwd, model, text)
}
