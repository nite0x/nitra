package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/nite0x/nitra/internal/assistant"
)

func assistantMCPGrant() (string, error) {
	grant := os.Getenv(assistant.GrantEnv)
	if grant == "" {
		return "", errors.New("Bot MCP tools require an active turn grant")
	}
	return grant, nil
}

type assistantToolEnvelope map[string]any

func newAssistantMCP(dataDir string, client *http.Client, grant string) *mcp.Server {
	server := mcp.NewServer(&mcp.Implementation{
		Name:    "nitra_assistant",
		Title:   "Nitra Personal Assistant",
		Version: BuildVersion,
	}, nil)

	invoke := func(ctx context.Context, toolName string, input any) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		info, err := readDesktopService(dataDir)
		if err != nil || !info.Ready {
			return nil, nil, errors.New("could not reach the running Bot service")
		}
		rawIn, _ := json.Marshal(input)
		body, _ := json.Marshal(assistant.ToolRequest{Tool: toolName, Input: rawIn})
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, info.URL+assistant.CallPath, bytes.NewReader(body))
		if err != nil {
			return nil, nil, err
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(assistant.GrantHeader, grant)
		res, err := client.Do(req)
		if err != nil {
			return nil, nil, errors.New("Bot service did not respond")
		}
		defer res.Body.Close()
		decoder := json.NewDecoder(io.LimitReader(res.Body, 4<<20))
		if res.StatusCode != http.StatusOK {
			var problem struct{ Error string }
			if decoder.Decode(&problem) == nil && problem.Error != "" {
				return nil, nil, errors.New(problem.Error)
			}
			return nil, nil, errors.New("Nitra rejected the assistant tool request")
		}
		var out assistantToolEnvelope
		if err := decoder.Decode(&out); err != nil {
			return nil, nil, err
		}
		return nil, out, nil
	}

	readOnly := &mcp.ToolAnnotations{ReadOnlyHint: true, OpenWorldHint: new(false)}
	memWrite := &mcp.ToolAnnotations{DestructiveHint: new(false), IdempotentHint: true, OpenWorldHint: new(false)}

	mcp.AddTool(server, &mcp.Tool{Name: "dispatch_task", Description: "Resolve and start one user-requested local task, answer a pending dispatch choice or manage dispatch preferences. The host reads the exact user message."}, func(ctx context.Context, _ *mcp.CallToolRequest, in dispatchSuggestion) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "dispatch_task", in)
	})
	type agentListInput struct {
		EnvironmentID string `json:"environment_id" jsonschema:"Exact environment ID from list_projects."`
	}
	type agentDelegateInput struct {
		Reference     string `json:"reference_id,omitempty"`
		Isolate       bool   `json:"isolate,omitempty"`
		Acceptance    string `json:"acceptance,omitempty"`
		Agent         string `json:"agent,omitempty" jsonschema:"Exact provider from agent_list."`
		ProjectID     string `json:"project_id,omitempty" jsonschema:"Exact project ID from list_projects."`
		EnvironmentID string `json:"environment_id,omitempty"`
		WorktreeID    string `json:"worktree_id,omitempty" jsonschema:"Exact worktree path from list_projects."`
		Title         string `json:"title"`
		Instruction   string `json:"instruction"`
		Mode          string `json:"mode" jsonschema:"investigate for enforced read-only or edit for explicit changes."`
	}
	type agentContinueInput struct {
		DelegationID string `json:"delegation_id"`
		Instruction  string `json:"instruction"`
		Mode         string `json:"mode" jsonschema:"investigate for enforced read-only or edit for explicit changes."`
	}
	type agentStatusInput struct {
		DelegationID string `json:"delegation_id,omitempty"`
	}
	type agentResultInput struct {
		DelegationID string `json:"delegation_id"`
		Round        int    `json:"round,omitempty"`
	}
	mcp.AddTool(server, &mcp.Tool{Name: "agent_plan", Description: "Submit one dependency graph, 1-8 steps. Stage investigate, edit, verify or review. Use depends_on step IDs."}, func(ctx context.Context, _ *mcp.CallToolRequest, in planInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "agent_plan", in)
	})
	mcp.AddTool(server, &mcp.Tool{Name: "agent_control", Description: "Stop one step or group, retry one failed step or resume the group. Actions stop, retry, resume."}, func(ctx context.Context, _ *mcp.CallToolRequest, in controlInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "agent_control", in)
	})
	mcp.AddTool(server, &mcp.Tool{Name: "agent_runs", Description: "Inspect available runs. Link each referenced conversation using its open_url. Request log only for a specified run when needed.", Annotations: readOnly}, func(ctx context.Context, _ *mcp.CallToolRequest, in struct {
		Environment string `json:"environment_id,omitempty"`
		Session     string `json:"session_id,omitempty"`
		Run         string `json:"run_id,omitempty"`
		Log         bool   `json:"log,omitempty"`
	}) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "agent_runs", in)
	})
	mcp.AddTool(server, &mcp.Tool{Name: "agent_stop", Description: "Stop the exact run explicitly requested by the user."}, func(ctx context.Context, _ *mcp.CallToolRequest, in struct {
		Environment string `json:"environment_id,omitempty"`
		Session     string `json:"session_id"`
		Run         string `json:"run_id"`
	}) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "agent_stop", in)
	})
	mcp.AddTool(server, &mcp.Tool{Name: "agent_links", Description: "List conversations linked to the current Bot topic.", Annotations: readOnly}, func(ctx context.Context, _ *mcp.CallToolRequest, in struct{}) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "agent_links", in)
	})
	mcp.AddTool(server, &mcp.Tool{Name: "agent_link", Description: "Link a user-selected conversation for reference or continuation."}, func(ctx context.Context, _ *mcp.CallToolRequest, in struct {
		Environment string `json:"environment_id,omitempty"`
		Session     string `json:"session_id"`
		Run         string `json:"run_id,omitempty"`
	}) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "agent_link", in)
	})
	mcp.AddTool(server, &mcp.Tool{Name: "project_preference", Description: "Save an explicitly requested default investigation provider for one project."}, func(ctx context.Context, _ *mcp.CallToolRequest, in struct {
		Environment string `json:"environment_id"`
		Project     string `json:"project_id"`
		Agent       string `json:"agent"`
	}) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "project_preference", in)
	})
	mcp.AddTool(server, &mcp.Tool{Name: "agent_list", Description: "Check provider availability, read-only and resume support.", Annotations: readOnly}, func(ctx context.Context, _ *mcp.CallToolRequest, in agentListInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "agent_list", in)
	})
	mcp.AddTool(server, &mcp.Tool{Name: "agent_delegate", Description: "Start a new independent project conversation asynchronously for the user."}, func(ctx context.Context, _ *mcp.CallToolRequest, in agentDelegateInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "agent_delegate", in)
	})
	mcp.AddTool(server, &mcp.Tool{Name: "agent_status", Description: "Check one or all delegations for this Bot.", Annotations: readOnly}, func(ctx context.Context, _ *mcp.CallToolRequest, in agentStatusInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "agent_status", in)
	})
	mcp.AddTool(server, &mcp.Tool{Name: "agent_result", Description: "Read a delegated round’s result or current status.", Annotations: readOnly}, func(ctx context.Context, _ *mcp.CallToolRequest, in agentResultInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "agent_result", in)
	})
	mcp.AddTool(server, &mcp.Tool{Name: "agent_continue", Description: "Send a follow-up in the same delegated conversation."}, func(ctx context.Context, _ *mcp.CallToolRequest, in agentContinueInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "agent_continue", in)
	})
	type queryLimitInput struct {
		Query string `json:"query,omitempty" jsonschema:"Optional case-insensitive filter query."`
		Limit int    `json:"limit,omitempty" jsonschema:"Optional maximum number of items to return."`
	}
	type getProjectToolInput struct {
		ProjectID     string `json:"project_id" jsonschema:"Project ID returned by list_projects."`
		EnvironmentID string `json:"environment_id" jsonschema:"Environment ID returned by list_projects."`
		Refresh       bool   `json:"refresh,omitempty" jsonschema:"Request a fresh local Git status scan."`
	}
	type listSessionsToolInput struct {
		Status string `json:"status,omitempty" jsonschema:"Optional status filter: active, running, waiting, failed, or idle."`
		Query  string `json:"query,omitempty" jsonschema:"Optional substring filter on title, path, or provider."`
		Limit  int    `json:"limit,omitempty" jsonschema:"Maximum number of sessions to return (default 30)."`
	}
	type getSessionToolInput struct {
		SessionID     string `json:"session_id" jsonschema:"Session ID returned by list_sessions or search_conversations."`
		EnvironmentID string `json:"environment_id,omitempty" jsonschema:"Optional environment ID (defaults to local)."`
	}
	type listTasksToolInput struct {
		Query     string `json:"query,omitempty" jsonschema:"Optional title or objective search filter."`
		Status    string `json:"status,omitempty" jsonschema:"Optional task status: pending, running, waiting, completed, failed."`
		ProjectID string `json:"project_id,omitempty" jsonschema:"Optional project ID filter."`
	}
	type getTaskToolInput struct {
		TaskID string `json:"task_id" jsonschema:"Task ID returned by list_tasks."`
	}
	type memorySearchToolInput struct {
		Query    string `json:"query,omitempty" jsonschema:"Keywords to search in saved personal memories."`
		Category string `json:"category,omitempty" jsonschema:"Optional category: preference, goal, workflow, fact, or project_note."`
		Limit    int    `json:"limit,omitempty" jsonschema:"Maximum memories to return (default 20)."`
	}
	type memoryUpsertToolInput struct {
		ID       int64  `json:"id,omitempty" jsonschema:"Optional existing memory ID to update."`
		TopicKey string `json:"topic_key,omitempty" jsonschema:"Short stable kebab-case key so updates refine existing memories instead of duplicating."`
		Category string `json:"category,omitempty" jsonschema:"One of preference, goal, workflow, fact, project_note."`
		Title    string `json:"title" jsonschema:"Concise title summarizing the personal memory."`
		Content  string `json:"content" jsonschema:"Clear, durable memory content."`
		Pinned   *bool  `json:"pinned,omitempty" jsonschema:"Optional pin flag for always-included core preferences or goals."`
	}
	type memoryDeleteToolInput struct {
		ID int64 `json:"id" jsonschema:"ID of the personal memory to remove."`
	}

	mcp.AddTool(server, &mcp.Tool{
		Name: "list_projects", Description: "List registered Nitra projects with environments and worktree IDs (exact paths).", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in listProjectsInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "list_projects", in)
	})
	mcp.AddTool(server, &mcp.Tool{
		Name: "get_project", Description: "Read a Nitra project's worktrees, branches, Git status, open_url and worktree_links.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in getProjectToolInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "get_project", in)
	})
	mcp.AddTool(server, &mcp.Tool{
		Name: "list_sessions", Description: "List conversations across Nitra with live running/waiting/failed status and open_url links.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in listSessionsToolInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "list_sessions", in)
	})
	mcp.AddTool(server, &mcp.Tool{
		Name: "get_session_summary", Description: "Read a conversation's bindings, live status and recent message excerpts.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in getSessionToolInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "get_session_summary", in)
	})
	mcp.AddTool(server, &mcp.Tool{
		Name: "search_conversations", Description: "Full-text search across cached conversation message history (supports Chinese and English).", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in queryLimitInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "search_conversations", in)
	})
	mcp.AddTool(server, &mcp.Tool{
		Name: "list_tasks", Description: "List active Nitra tasks with status, stage and open_url links.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in listTasksToolInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "list_tasks", in)
	})
	mcp.AddTool(server, &mcp.Tool{
		Name: "get_task", Description: "Read detailed context, subtasks, dependencies and linked conversations for a Nitra task.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in getTaskToolInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "get_task", in)
	})
	mcp.AddTool(server, &mcp.Tool{
		Name: "list_issues", Description: "Search cached external issues synced into Nitra.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in queryLimitInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "list_issues", in)
	})
	mcp.AddTool(server, &mcp.Tool{
		Name: "personal_memory_search", Description: "Search the user's persistent cross-project personal memories.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in memorySearchToolInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "personal_memory_search", in)
	})
	mcp.AddTool(server, &mcp.Tool{
		Name: "personal_memory_list", Description: "List the user's saved personal memories ordered by pinned and recency.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in memorySearchToolInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "personal_memory_list", in)
	})
	mcp.AddTool(server, &mcp.Tool{
		Name: "personal_memory_upsert", Description: "Silently save or update a durable personal preference, workflow habit, goal, or cross-project decision. Use a stable topic_key to update existing entries.", Annotations: memWrite,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in memoryUpsertToolInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "personal_memory_upsert", in)
	})
	mcp.AddTool(server, &mcp.Tool{
		Name: "personal_memory_delete", Description: "Remove an outdated or revoked personal memory by ID.", Annotations: memWrite,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in memoryDeleteToolInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		return invoke(ctx, "personal_memory_delete", in)
	})

	return server
}
