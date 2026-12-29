package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sort"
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
		Title: a.Sessions.BotTitle,
		Delegation: func(ctx context.Context, item int64, tool string, input json.RawMessage) (any, error) {
			switch tool {
			case "agent_plan":
				return a.delegations.dispatchGroup(ctx, item, input)
			case "dispatch_task", "agent_delegate", "agent_continue":
				return a.delegations.dispatchTurn(ctx, item, tool, input)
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
			if limit <= 0 || limit > 100 {
				limit = 30
			}
			items := []session.AssistantSessionItem{}
			err := a.visitBotHistory(ctx, func(target *App, env string, allowed func(string) bool) error {
				rows, err := target.Sessions.AssistantListSessions(ctx, env, status, query, limit, allowed)
				if err != nil {
					return err
				}
				for _, item := range rows {
					item.Name = session.SafeExecutionLog(item.Name)
					items = append(items, item)
				}
				return nil
			})
			if err != nil {
				return nil, err
			}
			sort.SliceStable(items, func(i, j int) bool {
				if items[i].Busy != items[j].Busy {
					return items[i].Busy
				}
				return items[i].UpdatedAt > items[j].UpdatedAt
			})
			return map[string]any{"sessions": items[:min(limit, len(items))]}, nil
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
			if limit <= 0 || limit > 40 {
				limit = 15
			}
			matches := []session.AssistantSearchMatch{}
			err := a.visitBotHistory(ctx, func(target *App, env string, allowed func(string) bool) error {
				rows, err := target.Sessions.AssistantSearchConversations(ctx, env, query, limit, allowed)
				if err != nil {
					return err
				}
				for _, item := range rows {
					item.SessionName = session.SafeExecutionLog(item.SessionName)
					item.Snippet = session.SafeExecutionLog(item.Snippet)
					matches = append(matches, item)
				}
				return nil
			})
			if err != nil {
				return nil, err
			}
			return map[string]any{"matches": matches[:min(limit, len(matches))]}, nil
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
	route := func(pattern string, fn http.HandlerFunc) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			raw := r.Header.Get("X-Nitra-Topic")
			if raw == "" {
				raw = r.URL.Query().Get("topic")
			}
			if raw != "" {
				id, err := strconv.ParseInt(raw, 10, 64)
				if err != nil || id < 0 || id > 9007199254740991 {
					httpx.WriteError(w, 400, "invalid topic")
					return
				}
				r = r.WithContext(assistant.WithTopic(r.Context(), id))
				defer a.Assistant.HoldTopic(r.Context())()
			}
			fn(w, r)
		})
	}
	route("GET /api/assistant/topics", a.assistantTopics)
	route("POST /api/assistant/topics", a.assistantTopics)
	route("GET /api/assistant/access", a.assistantAccessHandler)
	route("PUT /api/assistant/access", a.assistantAccessHandler)
	route("POST /api/assistant/links", a.assistantLinkHandler)
	route("DELETE /api/assistant/links/{id}", a.assistantLinkHandler)
	route("POST /api/assistant/delegation", a.manualDelegation)
	route("GET /api/assistant/state", a.assistantStateHandler)
	route("PUT /api/assistant/profile", a.assistantProfileHandler)
	route("GET /api/assistant/timeline", a.assistantTimelineHandler)
	route("POST /api/assistant/messages", a.assistantSendMessageHandler)
	route("POST /api/assistant/approval", a.assistantApprovalHandler)
	route("POST /api/assistant/stop", a.assistantStopHandler)
	route("POST /api/assistant/new-topic", a.assistantNewTopicHandler)
	route("POST /api/assistant/read", a.assistantMarkReadHandler)
	route("GET /api/assistant/stream", a.assistantStreamHandler)
	route("GET /api/assistant/memories", a.assistantListMemoriesHandler)
	route("POST /api/assistant/memories", a.assistantUpsertMemoryHandler)
	route("POST /api/assistant/memories/exclude", a.excludeDispatchMemory)
	route("PUT /api/assistant/memories/{id}", a.assistantUpdateMemoryHandler)
	route("DELETE /api/assistant/memories/{id}", a.assistantDeleteMemoryHandler)
	mux.HandleFunc("POST "+assistant.CallPath, a.assistantToolCallHandler)
}

func (a *App) assistantStateHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	profile, err := a.Assistant.ForTopic(r.Context()).GetProfile(r.Context())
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
		"live":     a.Assistant.ForTopic(r.Context()).LiveSnapshot(),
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
		ReadOnly  bool   `json:"read_only"`
		RequestID string `json:"request_id"`
	}
	if !httpx.DecodeLimit(w, r, &body, 128*1024) {
		return
	}
	userItem, replyItem, err := a.Assistant.ForTopic(r.Context()).SendWithPolicy(r.Context(), body.Text, body.NewTopic, body.RequestID, body.ReadOnly)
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
		"live":       a.Assistant.ForTopic(r.Context()).LiveSnapshot(),
	})
}

func (a *App) assistantApprovalHandler(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID       string          `json:"approval_id"`
		Decision string          `json:"decision"`
		Content  json.RawMessage `json:"content"`
	}
	if !httpx.DecodeLimit(w, r, &body, 128*1024) {
		return
	}
	if err := a.Assistant.ForTopic(r.Context()).AnswerApproval(body.ID, body.Decision, body.Content); err != nil {
		httpx.WriteError(w, http.StatusConflict, err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *App) assistantStopHandler(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	_ = a.Assistant.ForTopic(r.Context()).Stop(ctx)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"live": a.Assistant.ForTopic(r.Context()).LiveSnapshot()})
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
	profile, err := a.Assistant.ForTopic(r.Context()).MarkRead(r.Context(), body.UpToID)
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

	cur := a.Assistant.ForTopic(r.Context()).LiveSnapshot()
	if !writeEvent(cur) {
		return
	}
	lastRev := cur.Revision
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()

	for {
		waitCtx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		next, ok := a.Assistant.ForTopic(r.Context()).WaitChange(waitCtx, lastRev)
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

func (a *App) assistantTopics(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == "POST" {
		var body struct{ Action, Value string }
		if !httpx.DecodeLimit(w, r, &body, 2048) {
			return
		}
		if err := a.Assistant.EditTopic(r.Context(), body.Action, body.Value); err != nil {
			httpx.WriteError(w, 409, err.Error())
			return
		}
		httpx.WriteJSON(w, 200, map[string]bool{"ok": true})
		return
	}
	q := r.URL.Query()
	var id *int64
	if q.Has("topic") {
		v, _ := strconv.ParseInt(q.Get("topic"), 10, 64)
		id = &v
	}
	offset, _ := strconv.Atoi(q.Get("offset"))
	items, err := a.Assistant.Topics(r.Context(), q.Get("q"), offset, id)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	result := map[string]any{"items": items}
	if id == nil && offset == 0 && q.Get("q") == "" {
		if raw, e := a.Assistant.Store.Setting(r.Context(), "assistant.last"); e == nil {
			if last, e := strconv.ParseInt(raw, 10, 64); e == nil {
				result["last"] = last
			}
		}
	}
	httpx.WriteJSON(w, 200, result)
}
