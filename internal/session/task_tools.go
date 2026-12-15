package session

import (
	"context"

	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/model"
)

// TaskToolConfig is supplied only by the application coordinator. It carries a
// short-lived capability, not a task ID accepted from an agent or HTTP body.
type TaskToolConfig struct {
	Command string
	Args    []string
	Env     map[string]string
}

type taskToolsKey struct{}

func WithTaskTools(ctx context.Context, config TaskToolConfig) context.Context {
	return context.WithValue(ctx, taskToolsKey{}, config)
}

func (a *Service) configureCodexThread(ctx context.Context, client codex.LiveClient, params map[string]any, plan model.LaunchPlan, permission string) error {
	if err := a.configureCodexThreadBase(ctx, client, params, plan, permission); err != nil {
		return err
	}
	tools, ok := ctx.Value(taskToolsKey{}).(TaskToolConfig)
	if !ok || tools.Command == "" || a.Execution.Remote != nil {
		return nil
	}
	config, _ := params["config"].(map[string]any)
	if config == nil {
		config = map[string]any{}
		params["config"] = config
	}
	servers, _ := config["mcp_servers"].(map[string]any)
	if servers == nil {
		servers = map[string]any{}
		config["mcp_servers"] = servers
	}
	servers["nitra_task_context"] = map[string]any{
		"command": tools.Command, "args": tools.Args, "env": tools.Env,
		"enabled": true, "required": false, "startup_timeout_sec": 5,
		"enabled_tools": []string{"issue_search", "issue_get", "issue_get_comments", "task_get", "task_get_context", "task_list_subtasks", "task_get_dependencies", "task_get_artifacts", "task_get_acceptance_criteria"},
	}
	return nil
}
