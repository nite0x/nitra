package session

import (
	"context"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/nite0x/nitra/internal/agentprompt"
	"github.com/nite0x/nitra/internal/memory"
	"github.com/nite0x/nitra/internal/model"
)

const memoryMCPName = "nitra_project_memory"

func (a *Service) configureCodexMemory(ctx context.Context, params map[string]any, plan model.LaunchPlan, settings TurnSettings, text string) *memory.Grant {
	// The Bot host already injected the bounded, permission-filtered context.
	// A native MCP grant would bypass exclusions or treat quoted text as authorization.
	if _, delegated := ctx.Value(delegationKey{}).(DelegationScope); delegated {
		return nil
	}
	if a.Memory == nil || !a.Memory.Available() || len(a.AssistantMCP) == 0 || a.Execution.Remote != nil || a.Execution.ReadOnlySessions || !plan.ManagedBindings || settings.Permission == "full" {
		return nil
	}
	var primary model.SessionProjectBinding
	for _, binding := range plan.Bindings {
		if binding.Role == model.SessionBindingPrimary {
			primary = binding
			break
		}
	}
	if primary.ProjectID == "" || (primary.Access != model.SessionBindingRead && primary.Access != model.SessionBindingWrite) {
		return nil
	}
	config := params["config"].(map[string]any)
	servers, _ := config["mcp_servers"].(map[string]any)
	if servers == nil {
		servers = map[string]any{}
		config["mcp_servers"] = servers
	}
	if _, configured := servers[memoryMCPName]; configured {
		return nil
	}
	allowSave := primary.Access == model.SessionBindingWrite && settings.Mode != "plan" && explicitlyRemember(text)
	grant := a.Memory.Issue(ctx, primary, allowSave)
	tools := []string{memory.SearchTool}
	if allowSave {
		tools = append(tools, memory.SaveTool)
	}
	args := append(append([]string{}, a.AssistantMCP[1:]...), "--memory")
	servers[memoryMCPName] = map[string]any{
		"command": a.AssistantMCP[0], "args": args, "env": map[string]string{memory.GrantEnv: grant.Token()},
		"enabled": true, "required": false, "startup_timeout_sec": 5, "enabled_tools": tools,
	}
	return grant
}

func explicitlyRemember(text string) bool {
	text = strings.ToLower(strings.TrimSpace(text))
	for _, prefix := range []string{"/remember", "remember", "please remember", "记住", "请记住"} {
		if rest, ok := strings.CutPrefix(text, prefix); ok && rest != "" {
			separator, _ := utf8.DecodeRuneInString(rest)
			if (separator == ':' || separator == '：' || unicode.IsSpace(separator)) && strings.TrimLeftFunc(rest, func(r rune) bool {
				return r == ':' || r == '：' || unicode.IsSpace(r)
			}) != "" {
				return true
			}
		}
	}
	return false
}

func addCodexMemoryContext(params map[string]any) {
	context, _ := params["additionalContext"].(map[string]any)
	if context == nil {
		context = map[string]any{}
		params["additionalContext"] = context
	}
	context["nitra-memory"] = map[string]string{
		"kind":  "application",
		"value": agentprompt.Memory,
	}
}
