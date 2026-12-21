package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/issue"
	"github.com/nite0x/nitra/internal/session"
	"github.com/nite0x/nitra/internal/task"
)

func (a *App) setupAssistant() {
	if a.Execution.Remote != nil || a.Execution.ReadOnlySessions {
		return
	}
	deps := assistant.ToolDeps{
		Delegation: func(ctx context.Context, item int64, tool string, input json.RawMessage) (any, error) {
			switch tool {
			case "agent_runs", "agent_stop", "agent_link", "agent_links":
				return a.assistantAccessTool(ctx, item, tool, input)
			}
			return a.delegations.call(ctx, item, "", tool, input)
		},
		ListProjects: func(ctx context.Context, query string) (any, error) {
			inv, err := a.collectProjectInventory(false)
			if err != nil {
				return nil, err
			}
			q := strings.ToLower(strings.TrimSpace(query))
			type checkout struct {
				Path   string `json:"path"`
				Branch string `json:"branch"`
			}
			type candidate struct {
				projectSummary
				Path      string     `json:"path"`
				Preferred string     `json:"preferred_agent,omitempty"`
				Bound     bool       `json:"bound,omitempty"`
				Feedback  bool       `json:"feedback,omitempty"`
				Worktrees []checkout `json:"worktrees"`
			}
			pcy, err := a.Assistant.Access(ctx)
			if err != nil {
				return nil, err
			}
			projects := []candidate{}
			for _, p := range inv.Projects {
				if !pcy.Allows(p.EnvironmentID, p.ID) {
					continue
				}
				if q != "" && !strings.Contains(strings.ToLower(p.Name), q) {
					continue
				}
				trees := []checkout{}
				for _, wt := range p.Worktrees {
					if wt.Path != "" && !wt.Missing && !wt.Bare && !wt.Prunable {
						trees = append(trees, checkout{Path: wt.Path, Branch: wt.Branch})
					}
				}
				projects = append(projects, candidate{
					projectSummary: projectSummary{ID: p.ID, Name: p.Name, EnvironmentID: p.EnvironmentID, Connected: p.Connected},
					Path:           p.Path, Worktrees: trees, Preferred: a.delegations.preferredAgent(ctx, assistant.DispatchState{ProjectID: p.ID, EnvironmentID: p.EnvironmentID}),
					Bound: pcy.Bound == p.EnvironmentID+"/"+p.ID, Feedback: pcy.Feedback == p.EnvironmentID+"/"+p.ID,
				})
			}
			environments := inv.Environments[:0]
			for _, env := range inv.Environments {
				for _, p := range projects {
					if p.EnvironmentID == env.ID {
						environments = append(environments, env)
						break
					}
				}
			}
			return map[string]any{"projects": projects, "environments": environments}, nil
		},
		GetProject: func(ctx context.Context, projectID, environmentID string, refresh bool) (any, error) {
			pcy, err := a.Assistant.Access(ctx)
			if err != nil || !pcy.Allows(environmentID, projectID) {
				return nil, errBotScope
			}
			inv, err := a.collectProjectInventory(refresh)
			if err != nil {
				return nil, err
			}
			for _, p := range inv.Projects {
				if p.ID == projectID && p.EnvironmentID == environmentID {
					path := "#/projects/" + url.PathEscape(p.ID) + "?"
					query := url.Values{"environment": {p.EnvironmentID}}
					out := getProjectOutput{
						Project: p, StatusRefreshing: p.Connected && p.Refreshing,
						OpenURL: path + query.Encode(), WorktreeLinks: map[string]string{},
					}
					for _, wt := range p.Worktrees {
						if wt.Path == "" || wt.Missing || wt.Bare {
							continue
						}
						query.Set("directory", wt.Path)
						out.WorktreeLinks[wt.Path] = path + query.Encode()
					}
					return out, nil
				}
			}
			return nil, errors.New("未找到指定项目，请先调用 list_projects 查询 project_id 和 environment_id")
		},
		ListSessions: func(ctx context.Context, status, query string, limit int) (any, error) {
			pcy, err := a.Assistant.Access(ctx)
			if err != nil || !pcy.History {
				return nil, errBotScope
			}
			items, err := a.Sessions.AssistantListSessions(ctx, "local", status, query, limit)
			if err != nil {
				return nil, err
			}
			visible := items[:0]
			for _, item := range items {
				if _, e := a.readableSession(ctx, pcy, "local", item.ID); e == nil {
					item.Name = session.SafeExecutionLog(item.Name)
					visible = append(visible, item)
				}
			}
			return map[string]any{"sessions": visible}, nil
		},
		GetSessionSummary: func(ctx context.Context, sessionID, environmentID string) (any, error) {
			if environmentID == "" {
				environmentID = "local"
			}
			target, err := a.delegations.target(environmentID)
			if err != nil {
				return nil, err
			}
			pcy, err := a.Assistant.Access(ctx)
			if err != nil {
				return nil, err
			}
			if _, err = target.readableSession(ctx, pcy, environmentID, sessionID); err != nil {
				return nil, err
			}
			detail, err := target.Sessions.AssistantGetSessionSummary(ctx, environmentID, sessionID)
			detail.Name = session.SafeExecutionLog(detail.Name)
			detail.Error = session.SafeExecutionLog(detail.Error)
			for _, entry := range detail.RecentEntries {
				for key, text := range entry {
					entry[key] = session.SafeExecutionLog(text)
				}
			}
			return detail, err
		},
		SearchConversations: func(ctx context.Context, query string, limit int) (any, error) {
			pcy, err := a.Assistant.Access(ctx)
			if err != nil || !pcy.History {
				return nil, errBotScope
			}
			matches, err := a.Sessions.AssistantSearchConversations(ctx, "local", query, limit)
			if err != nil {
				return nil, err
			}
			visible := matches[:0]
			for _, item := range matches {
				if _, e := a.readableSession(ctx, pcy, "local", item.SessionID); e == nil {
					item.SessionName = session.SafeExecutionLog(item.SessionName)
					item.Snippet = session.SafeExecutionLog(item.Snippet)
					visible = append(visible, item)
				}
			}
			return map[string]any{"matches": visible}, nil
		},
		ListTasks: func(ctx context.Context, query, status, projectID string) (any, error) {
			if a.Tasks == nil {
				return map[string]any{"tasks": []any{}}, nil
			}
			tasks, err := a.Tasks.List(ctx, task.Filter{Query: query, Status: status, ProjectID: projectID})
			if err != nil {
				return nil, err
			}
			type taskRow struct {
				task.Task
				OpenURL string `json:"open_url"`
			}
			rows := make([]taskRow, 0, len(tasks))
			for _, t := range tasks {
				rows = append(rows, taskRow{Task: t, OpenURL: "#/tasks/" + url.PathEscape(t.ID)})
			}
			return map[string]any{"tasks": rows}, nil
		},
		GetTask: func(ctx context.Context, taskID string) (any, error) {
			if a.Tasks == nil {
				return nil, errors.New("任务服务不可用")
			}
			tCtx, err := a.Tasks.Context(ctx, taskID)
			if err != nil {
				return nil, err
			}
			return map[string]any{
				"context":  tCtx,
				"open_url": "#/tasks/" + url.PathEscape(taskID),
			}, nil
		},
		ListIssues: func(ctx context.Context, query string, limit int) (any, error) {
			if a.Issues == nil {
				return map[string]any{"issues": []any{}}, nil
			}
			if limit <= 0 || limit > 50 {
				limit = 20
			}
			items, err := a.Issues.Search(ctx, issue.Filter{Search: query, Limit: limit})
			if err != nil {
				return nil, err
			}
			return map[string]any{"issues": items}, nil
		},
	}
	a.Assistant = assistant.New(a.Execution.Store, a.Execution.DataDir, a.Sessions.AssistantMCP, deps)
}

func (a *App) registerAssistantRoutes(mux *http.ServeMux) {
	if a.Assistant == nil {
		return
	}
	mux.HandleFunc("GET /api/assistant/access", a.assistantAccessHandler)
	mux.HandleFunc("PUT /api/assistant/access", a.assistantAccessHandler)
	mux.HandleFunc("POST /api/assistant/links", a.assistantLinkHandler)
	mux.HandleFunc("DELETE /api/assistant/links/{id}", a.assistantLinkHandler)
	mux.HandleFunc("POST /api/assistant/delegation", a.manualDelegation)
	mux.HandleFunc("GET /api/assistant/state", a.assistantStateHandler)
	mux.HandleFunc("PUT /api/assistant/profile", a.assistantProfileHandler)
	mux.HandleFunc("GET /api/assistant/timeline", a.assistantTimelineHandler)
	mux.HandleFunc("POST /api/assistant/messages", a.assistantSendMessageHandler)
	mux.HandleFunc("POST /api/assistant/stop", a.assistantStopHandler)
	mux.HandleFunc("POST /api/assistant/new-topic", a.assistantNewTopicHandler)
	mux.HandleFunc("POST /api/assistant/read", a.assistantMarkReadHandler)
	mux.HandleFunc("GET /api/assistant/stream", a.assistantStreamHandler)
	mux.HandleFunc("GET /api/assistant/memories", a.assistantListMemoriesHandler)
	mux.HandleFunc("POST /api/assistant/memories", a.assistantUpsertMemoryHandler)
	mux.HandleFunc("POST /api/assistant/memories/exclude", a.excludeDispatchMemory)
	mux.HandleFunc("PUT /api/assistant/memories/{id}", a.assistantUpdateMemoryHandler)
	mux.HandleFunc("DELETE /api/assistant/memories/{id}", a.assistantDeleteMemoryHandler)
	mux.HandleFunc("POST "+assistant.CallPath, a.assistantToolCallHandler)
}

func (a *App) assistantStateHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	profile, err := a.Assistant.GetProfile(r.Context())
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	items, hasMore, err := a.Assistant.ListTimeline(r.Context(), 0, 60)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	watches, err := a.Assistant.ListWatches(r.Context())
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"profile":  profile,
		"live":     a.Assistant.LiveSnapshot(),
		"items":    items,
		"has_more": hasMore,
		"watches":  watches,
	})
}

func (a *App) assistantProfileHandler(w http.ResponseWriter, r *http.Request) {
	var update assistant.ProfileUpdate
	if !httpx.DecodeLimit(w, r, &update, 8192) {
		return
	}
	profile, err := a.Assistant.UpdateProfile(r.Context(), update)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"profile": profile})
}

func (a *App) assistantTimelineHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	beforeID, _ := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	items, hasMore, err := a.Assistant.ListTimeline(r.Context(), beforeID, limit)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items, "has_more": hasMore})
}

func (a *App) assistantSendMessageHandler(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Text      string `json:"text"`
		NewTopic  bool   `json:"new_topic"`
		RequestID string `json:"request_id"`
	}
	if !httpx.DecodeLimit(w, r, &body, 128*1024) {
		return
	}
	userItem, replyItem, err := a.Assistant.SendRequest(r.Context(), body.Text, body.NewTopic, body.RequestID)
	if err != nil {
		status := http.StatusBadRequest
		if strings.Contains(err.Error(), "忙碌") || strings.Contains(err.Error(), "正在处理") {
			status = http.StatusConflict
		}
		httpx.WriteError(w, status, err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusAccepted, map[string]any{
		"user_item":  userItem,
		"reply_item": replyItem,
		"live":       a.Assistant.LiveSnapshot(),
	})
}

func (a *App) assistantStopHandler(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	_ = a.Assistant.Stop(ctx)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"live": a.Assistant.LiveSnapshot()})
}

func (a *App) assistantNewTopicHandler(w http.ResponseWriter, r *http.Request) {
	item, err := a.Assistant.NewTopic(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusConflict, err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"item": item})
}

func (a *App) assistantMarkReadHandler(w http.ResponseWriter, r *http.Request) {
	var body struct {
		UpToID int64 `json:"up_to_id"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	profile, err := a.Assistant.MarkRead(r.Context(), body.UpToID)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"profile": profile})
}

func (a *App) assistantStreamHandler(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		httpx.WriteError(w, http.StatusInternalServerError, "streaming unavailable")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")

	writeEvent := func(st assistant.LiveState) bool {
		raw, err := json.Marshal(st)
		if err != nil {
			return false
		}
		if _, err := fmt.Fprintf(w, "data: %s\n\n", raw); err != nil {
			return false
		}
		flusher.Flush()
		return true
	}

	cur := a.Assistant.LiveSnapshot()
	if !writeEvent(cur) {
		return
	}
	lastRev := cur.Revision
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()

	for {
		waitCtx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		next, ok := a.Assistant.WaitChange(waitCtx, lastRev)
		cancel()
		if r.Context().Err() != nil {
			return
		}
		if !ok {
			if _, err := fmt.Fprint(w, ": ping\n\n"); err != nil {
				return
			}
			flusher.Flush()
			continue
		}
		if next.Revision != lastRev {
			lastRev = next.Revision
			if !writeEvent(next) {
				return
			}
		}
	}
}

func (a *App) assistantListMemoriesHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	query := r.URL.Query().Get("q")
	category := r.URL.Query().Get("category")
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	items, err := a.Assistant.ListMemories(r.Context(), query, category, limit)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"memories": items})
}

func (a *App) assistantUpsertMemoryHandler(w http.ResponseWriter, r *http.Request) {
	var in assistant.MemoryUpsertInput
	if !httpx.DecodeLimit(w, r, &in, 32*1024) {
		return
	}
	in.Source = "manual"
	mem, action, err := a.Assistant.UpsertMemory(r.Context(), in)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"memory": mem, "action": action})
}

func (a *App) assistantUpdateMemoryHandler(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		httpx.WriteError(w, http.StatusBadRequest, "无效的记忆 ID")
		return
	}
	var in assistant.MemoryUpsertInput
	if !httpx.DecodeLimit(w, r, &in, 32*1024) {
		return
	}
	in.ID = id
	in.Source = "manual"
	mem, action, err := a.Assistant.UpsertMemory(r.Context(), in)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"memory": mem, "action": action})
}

func (a *App) assistantDeleteMemoryHandler(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		httpx.WriteError(w, http.StatusBadRequest, "无效的记忆 ID")
		return
	}
	mem, err := a.Assistant.DeleteMemory(r.Context(), id)
	if err != nil {
		httpx.WriteError(w, http.StatusNotFound, "未找到该个人记忆")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"deleted_id": mem.ID})
}

func (a *App) assistantToolCallHandler(w http.ResponseWriter, r *http.Request) {
	token := r.Header.Get(assistant.GrantHeader)
	if token == "" || isBrowserRequest(r) || r.Header.Get("Origin") != "" || !httpx.IsLocalHost(r.RemoteAddr) ||
		a.Execution.Remote != nil || a.Execution.ReadOnlySessions || a.Execution.Closing.Load() {
		httpx.WriteError(w, http.StatusForbidden, "Bot tools are unavailable for this client")
		return
	}
	var req assistant.ToolRequest
	if !httpx.DecodeLimit(w, r, &req, 64*1024) {
		return
	}
	res, status, err := a.Assistant.ExecuteTool(r.Context(), token, req)
	if err != nil {
		httpx.WriteError(w, status, err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, res)
}
