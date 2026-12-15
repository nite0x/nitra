package session

import (
	"context"
	"testing"

	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/model"
)

func TestTaskToolsRequireCoordinatorContext(t *testing.T) {
	a := &Service{Execution: &execution.Service{}}
	ordinary := map[string]any{}
	if err := a.configureCodexThread(t.Context(), nil, ordinary, model.LaunchPlan{}, "ask"); err != nil {
		t.Fatal(err)
	}
	if ordinary["config"] != nil {
		t.Fatalf("ordinary conversation received task tools: %+v", ordinary)
	}
	params := map[string]any{}
	ctx := WithTaskTools(context.Background(), TaskToolConfig{Command: "/backend", Args: []string{"--mcp", "--task"}, Env: map[string]string{"NITRA_TASK_GRANT": "opaque"}})
	if err := a.configureCodexThread(ctx, nil, params, model.LaunchPlan{}, "ask"); err != nil {
		t.Fatal(err)
	}
	servers := params["config"].(map[string]any)["mcp_servers"].(map[string]any)
	tools := servers["nitra_task_context"].(map[string]any)
	if tools["command"] != "/backend" || len(tools["enabled_tools"].([]string)) != 9 {
		t.Fatalf("wrong task tool configuration: %+v", tools)
	}
	if tools["env"].(map[string]string)["NITRA_TASK_GRANT"] != "opaque" {
		t.Fatal("task grant missing")
	}
}
