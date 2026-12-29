package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/model"
)

// Only parse execution directives in the user's opening request, never
// provider names appearing in filenames, a quoted prompt or a code sample.
var dispatchAgentDirective = regexp.MustCompile(`(?i)(?:使用|交给|改用|让|用|由|切换到|\b(?:use|using|with|delegate to|assign to)\s+|\bagent\s*[:：])\s*([a-z][a-z0-9_-]*(?: +code\b)?)`)
var dispatchAgentNegated = regexp.MustCompile(`(?:不|不要|别|禁止|勿|无需|never|not|don't)\s*$`)
var dispatchAgentAction = regexp.MustCompile(`(?i)^\s*(?:[,，。.!！]|来|帮我|执行|修复|开发|修改|调整|优化|重构|审查|分析|排查|处理|测试|完成|to (?:fix|edit|implement|review|analyze|develop|refactor)\b)`)

func explicitDispatchAgent(text string) string {
	head := dispatchOpening(text)
	var result string
	for _, match := range dispatchAgentDirective.FindAllStringSubmatchIndex(head, -1) {
		name := head[match[2]:match[3]]
		var provider string
		for _, id := range model.DispatchProviders() {
			if name == id || name == strings.ToLower(model.ProviderName(id)) {
				provider = id
			}
		}
		if provider == "" {
			// An unavailable named engine must not silently become the default.
			// Avoid treating a library mention ("use React components") as an engine.
			if !dispatchAgentAction.MatchString(head[match[3]:]) && !strings.Contains(head[match[0]:match[2]], "agent") && strings.TrimSpace(head[match[3]:]) != "" {
				continue
			}
			provider = name
		}
		if dispatchAgentNegated.MatchString(head[:match[0]]) {
			return "negated"
		}
		if result != "" && result != provider {
			return "multiple"
		}
		result = provider
	}
	return result
}

func (s *delegationService) dispatchAgents(ctx context.Context, kind string) (map[string]string, map[string]string, error) {
	data, err := s.runtime.DelegationAgents(ctx, "local")
	if err != nil {
		return nil, nil, err
	}
	result, _ := data.(map[string]any)
	agents, ok := result["agents"].([]delegationAgent)
	if !ok {
		return nil, nil, errors.New("无法读取 Agent 列表")
	}
	eligible, unavailable := map[string]string{}, map[string]string{}
	for _, agent := range agents {
		id := agent.Provider
		if id == "" || !model.SupportedProvider(id) {
			continue
		}
		switch {
		case !agent.Available:
			unavailable[id] = agent.Reason
		case kind != "development" && (!agent.ReadOnly || !model.CapabilitiesForProvider(id).EnforceReadOnlyDirectories):
			unavailable[id] = "无法强制只读"
		default:
			eligible[id] = model.ProviderName(id)
		}
	}
	return eligible, unavailable, nil
}

func (s *delegationService) resolveDispatchAgent(ctx context.Context, src assistant.DispatchSource, in *delegationInput, prefs assistant.DispatchPreferences, kind string) (string, map[string]string, error) {
	eligible, unavailable, err := s.dispatchAgents(ctx, kind)
	if err != nil {
		return "", nil, err
	}
	agent, reason := in.Agent, "本次选择"
	if agent == "" {
		agent, reason = explicitDispatchAgent(src.Text), "本次指定"
	}
	explicit := agent != ""
	task := map[string]string{"development": prefs.DevelopmentAgent, "review": prefs.ReviewAgent, "analysis": prefs.AnalysisAgent}[kind]
	// Project memory records an investigation preference only. It cannot
	// authorize sending a write assignment to a different provider.
	if agent == "" && kind == "analysis" {
		agent, reason = s.preferredAgent(ctx, assistant.DispatchState{ProjectID: in.Project, EnvironmentID: in.Environment}), "项目偏好"
	}
	if agent == "" {
		agent, reason = task, "任务类型偏好"
	}
	if agent == "" {
		agent, reason = prefs.DefaultAgent, "默认执行偏好"
	}
	if agent == "" {
		provider, e := s.bot.Store.Setting(ctx, "conversation_default_agent:v1")
		if e != nil && !errors.Is(e, sql.ErrNoRows) {
			return "", nil, e
		}
		agent, reason = model.NormalizeProvider(provider), "系统默认"
	}
	if eligible[agent] == "" && prefs.AllowFallback && !explicit {
		// Installation alone does not authorize sharing code with a provider.
		for _, fallback := range []string{task, prefs.DefaultAgent} {
			if eligible[fallback] != "" {
				agent, reason = fallback, "已配置的备用 Agent"
				break
			}
		}
	}
	if eligible[agent] == "" {
		detail := unavailable[agent]
		if detail == "" {
			detail = "未注册或不支持此任务"
		}
		if agent == "multiple" {
			return "agent", eligible, errors.New("指定了多个 Agent，请选择一个")
		}
		if !model.SupportedProvider(agent) {
			return "agent", eligible, errors.New("请从已注册且可用的 Agent 中选择本次执行引擎")
		}
		return "agent", eligible, fmt.Errorf("%s 不可用（%s），请选择执行 Agent", agent, detail)
	}
	in.Agent, in.AgentReason = agent, reason
	return "", nil, nil
}

func (a *App) CheckDispatchAuth(ctx context.Context, provider string) error {
	return a.Sessions.CheckDispatchAuth(ctx, provider)
}

func (s *delegationService) checkDispatchAuth(ctx context.Context, provider, kind string) (string, map[string]string, error) {
	probe, ok := s.runtime.(interface {
		CheckDispatchAuth(context.Context, string) error
	})
	if !ok {
		return "", nil, errors.New("无法验证 Agent 登录状态")
	}
	if err := probe.CheckDispatchAuth(ctx, provider); err != nil {
		eligible, _, e := s.dispatchAgents(ctx, kind)
		if e != nil {
			return "", nil, e
		}
		delete(eligible, provider)
		return "agent", eligible, fmt.Errorf("%s 不可用（%w）", provider, err)
	}
	return "", nil, nil
}
