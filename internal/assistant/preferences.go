package assistant

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"strings"

	"github.com/nite0x/nitra/internal/model"
)

// Zero values inherit the system agent, isolate writes, disallow fallback
// and start ordinary validated tasks without an extra confirmation.
type DispatchPreferences struct {
	DefaultAgent        string `json:"default_agent"`
	DevelopmentAgent    string `json:"development_agent"`
	ReviewAgent         string `json:"review_agent"`
	AnalysisAgent       string `json:"analysis_agent"`
	UseCurrentDirectory bool   `json:"use_current_directory"`
	AllowFallback       bool   `json:"allow_fallback"`
	Confirm             bool   `json:"confirm"`
}

const dispatchKey = "assistant.dispatch"

func decodeDispatch(data []byte, p *DispatchPreferences) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if !json.Valid(data) || dec.Decode(p) != nil || bytes.Equal(bytes.TrimSpace(data), []byte("null")) {
		return errors.New("无效的调度设置")
	}
	return nil
}

func (s *Service) DispatchPreferences(ctx context.Context) (p DispatchPreferences, err error) {
	raw, err := s.Store.Setting(ctx, dispatchKey)
	if errors.Is(err, sql.ErrNoRows) {
		return p, nil
	}
	if err == nil {
		err = decodeDispatch([]byte(raw), &p)
	}
	return p, err
}

func (s *Service) changeDispatch(ctx context.Context, change func(*DispatchPreferences) error) (p DispatchPreferences, err error) {
	err = s.Store.UpdateSetting(ctx, dispatchKey, "", func(raw string) (string, error) {
		if raw != "" {
			if err := decodeDispatch([]byte(raw), &p); err != nil {
				return "", err
			}
		}
		if err := change(&p); err != nil {
			return "", err
		}
		for _, id := range []string{p.DefaultAgent, p.DevelopmentAgent, p.ReviewAgent, p.AnalysisAgent} {
			if !model.SupportedProvider(id) {
				return "", errors.New("未知的执行 Agent，请在 Bot 设置中选择已注册的 Agent")
			}
		}
		data, err := json.Marshal(p)
		return string(data), err
	})
	return p, err
}

// A model may request an interpretation, but cannot supply a patch. Only an
// entire, standalone user instruction can change the shared configuration.
var dispatchAgentZH = regexp.MustCompile(`^(?:以后|今后|从现在起)[，,]?[ \t]*(开发任务|代码审查|代码分析|所有任务|任务)?(?:都)?(?:默认)?(?:使用|用|交给)[ \t]*([a-z0-9_-]+)$`)
var dispatchAgentEN = regexp.MustCompile(`^(?:always|from now on,?) use ([a-z0-9_-]+) (?:for (development|code review|analysis|all tasks)|as (?:the )?default agent)$`)

func (s *Service) DispatchPreferenceRequest(ctx context.Context, src DispatchSource) (DispatchPreferences, bool, error) {
	text := strings.ToLower(strings.TrimSpace(src.Text))
	text = strings.TrimSuffix(strings.TrimSuffix(text, "。"), ".")
	var change func(*DispatchPreferences) error
	switch text {
	case "我现在的任务调度偏好是什么？", "我现在的任务调度偏好是什么?", "我现在的任务调度偏好是什么", "查看调度设置", "查看任务调度偏好", "show dispatch preferences", "what are my dispatch preferences?":
		p, err := s.DispatchPreferences(ctx)
		return p, true, err
	case "恢复默认调度设置", "重置任务调度偏好", "reset dispatch preferences":
		change = func(p *DispatchPreferences) error { *p = DispatchPreferences{}; return nil }
	case "以后修改代码时都创建新的 worktree", "以后修改代码时都创建新的worktree", "以后修改代码时都创建独立 worktree", "always create a new worktree for edits":
		change = func(p *DispatchPreferences) error { p.UseCurrentDirectory = false; return nil }
	case "以后修改代码时都使用当前目录", "以后修改代码都在当前目录", "always edit in the current directory":
		change = func(p *DispatchPreferences) error { p.UseCurrentDirectory = true; return nil }
	case "以后所有开发任务执行前先让我确认", "以后执行前先让我确认", "以后执行前都要确认", "always ask before execution":
		change = func(p *DispatchPreferences) error { p.Confirm = true; return nil }
	case "以后自动执行任务", "always start tasks automatically":
		change = func(p *DispatchPreferences) error { p.Confirm = false; return nil }
	case "以后允许自动替代不可用的 agent", "always allow agent fallback":
		change = func(p *DispatchPreferences) error { p.AllowFallback = true; return nil }
	case "以后禁止自动替代不可用的 agent", "never allow agent fallback":
		change = func(p *DispatchPreferences) error { p.AllowFallback = false; return nil }
	default:
		var kind, id string
		if m := dispatchAgentZH.FindStringSubmatch(text); m != nil {
			kind, id = m[1], m[2]
		} else if m := dispatchAgentEN.FindStringSubmatch(text); m != nil {
			kind, id = m[2], m[1]
		} else {
			return DispatchPreferences{}, false, nil
		}
		for _, provider := range model.DispatchProviders() {
			if strings.EqualFold(id, model.ProviderName(provider)) {
				id = provider
				break
			}
		}
		change = func(p *DispatchPreferences) error {
			switch kind {
			case "开发任务", "development":
				p.DevelopmentAgent = id
			case "代码分析", "analysis":
				p.AnalysisAgent = id
			case "代码审查", "code review":
				p.ReviewAgent = id
			default:
				p.DefaultAgent = id
			}
			return nil
		}
	}
	p, err := s.changeDispatch(ctx, change)
	return p, true, err
}
