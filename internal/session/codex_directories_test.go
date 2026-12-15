package session

import (
	"strings"
	"testing"
)

func TestManagedCodexGuidanceRefreshesWithoutDirectoryApprovalInstructions(t *testing.T) {
	for _, tt := range []struct {
		name       string
		permission string
		assistant  bool
	}{
		{name: "ask", permission: "ask"},
		{name: "auto", permission: "auto"},
		{name: "full", permission: "full"},
		{name: "assistant", permission: "ask", assistant: true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			a, q, c, endpoint := chatFixture(t)
			if tt.assistant {
				a.AssistantMCP = []string{"nitra", "--mcp"}
			}
			if code, raw := call(t, a, "POST", "/api/sessions/new", map[string]any{
				"project_id": q.ProjectID, "cwd": q.Path, "request_id": "directory-guidance", "text": "Inspect the project",
				"yolu_assistant": tt.assistant, "settings": TurnSettings{Permission: tt.permission},
			}); code != 202 {
				t.Fatalf("create: %d %s", code, raw)
			}
			awaitChat(t, a, func(s ChatState) bool { return s.Status == "running" })
			finishFakeTurn(t, a, c)
			if code, raw := call(t, a, "POST", endpoint, map[string]string{"text": "Continue", "request_id": "resume-guidance"}); code != 202 {
				t.Fatalf("resume: %d %s", code, raw)
			}
			awaitChat(t, a, func(s ChatState) bool { return s.Status == "running" })
			c.mu.Lock()
			created, resumed := c.threadParams["thread/start"], c.threadParams["thread/resume"]
			turn := c.startParams
			c.mu.Unlock()
			for method, params := range map[string]map[string]any{"create": created, "resume": resumed} {
				instructions, _ := params["developerInstructions"].(string)
				if strings.Contains(instructions, "AGENTS.md") || !strings.Contains(instructions, "request_user_input") {
					t.Errorf("%s: unexpected working habits or missing question guidance: %q", method, instructions)
				}
				if strings.Contains(instructions, "申请额外目录") || strings.Contains(instructions, "获得授权后再操作") {
					t.Errorf("%s: still requires directory approval: %q", method, instructions)
				}
				if tt.assistant && !strings.Contains(instructions, "Nitra Assistant") {
					t.Errorf("%s: missing assistant guidance: %q", method, instructions)
				}
				if tt.permission == "full" {
					if params["sandbox"] != "danger-full-access" || params["approvalPolicy"] != "never" || params["permissions"] != nil {
						t.Errorf("%s: full access is restricted: %+v", method, params)
					}
				} else if params["permissions"] == nil || params["approvalPolicy"] != "on-request" {
					t.Errorf("%s: managed directory permissions lost: %+v", method, params)
				}
			}
			if turn["additionalContext"] == nil {
				t.Error("directory context lost on resume")
			}
			finishFakeTurn(t, a, c)
		})
	}
}
