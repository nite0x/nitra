package task

import (
	"context"
	"errors"
	"net/http"

	"github.com/nite0x/nitra/internal/httpx"
)

func writeResult(w http.ResponseWriter, value any, err error) {
	if err == nil {
		httpx.WriteJSON(w, http.StatusOK, value)
		return
	}
	var problem *Error
	if errors.As(err, &problem) {
		httpx.WriteError(w, problem.Status, problem.Message)
		return
	}
	httpx.DbError(w, err)
}
func (s *Service) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/tasks/{id}/deliveries/{delivery}/resolve", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Confirmed bool   `json:"confirmed"`
			Outcome   string `json:"outcome"`
		}
		if !httpx.Decode(w, r, &in) {
			return
		}
		writeResult(w, map[string]bool{"ok": true}, s.ResolveUncertainDelivery(r.Context(), r.PathValue("id"), r.PathValue("delivery"), in.Outcome, in.Confirmed))
	})
	mux.HandleFunc("GET /api/tasks/linked-issues", func(w http.ResponseWriter, r *http.Request) {
		out, err := s.LinkedIssueIDs(r.Context(), r.URL.Query().Get("project_id"))
		writeResult(w, map[string]any{"issue_ids": out}, err)
	})
	mux.HandleFunc("POST /api/tasks/{id}/memory", func(w http.ResponseWriter, r *http.Request) {
		var in MemoryReference
		if !httpx.Decode(w, r, &in) {
			return
		}
		writeResult(w, map[string]bool{"ok": true}, s.LinkMemory(r.Context(), r.PathValue("id"), in))
	})
	mux.HandleFunc("GET /api/tasks", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		out, err := s.List(r.Context(), Filter{Query: q.Get("q"), Status: q.Get("status"), ParentID: q.Get("parent_id"), IssueID: q.Get("issue_id"), ProjectID: q.Get("project_id"), IncludeSubtasks: q.Get("include_subtasks") == "true", Archived: q.Get("archived") == "true"})
		writeResult(w, map[string]any{"tasks": out}, err)
	})
	mux.HandleFunc("POST /api/tasks", func(w http.ResponseWriter, r *http.Request) {
		var in CreateInput
		if !httpx.Decode(w, r, &in) {
			return
		}
		out, err := s.Create(r.Context(), in)
		writeResult(w, out, err)
	})
	mux.HandleFunc("GET /api/tasks/{id}", func(w http.ResponseWriter, r *http.Request) {
		out, err := s.Get(r.Context(), r.PathValue("id"))
		writeResult(w, out, err)
	})
	mux.HandleFunc("PATCH /api/tasks/{id}", func(w http.ResponseWriter, r *http.Request) {
		var in UpdateInput
		if !httpx.Decode(w, r, &in) {
			return
		}
		out, err := s.Update(r.Context(), r.PathValue("id"), in)
		writeResult(w, out, err)
	})
	mux.HandleFunc("GET /api/tasks/{id}/context", func(w http.ResponseWriter, r *http.Request) {
		out, err := s.Context(r.Context(), r.PathValue("id"))
		writeResult(w, out, err)
	})
	mux.HandleFunc("PUT /api/tasks/{id}/plan", func(w http.ResponseWriter, r *http.Request) {
		var in PlanInput
		if !httpx.Decode(w, r, &in) {
			return
		}
		out, err := s.PutPlan(r.Context(), r.PathValue("id"), in)
		writeResult(w, out, err)
	})
	mux.HandleFunc("POST /api/tasks/{id}/issues", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			IssueID string `json:"issue_id"`
			Refresh bool   `json:"refresh"`
		}
		if !httpx.Decode(w, r, &in) {
			return
		}
		writeResult(w, map[string]bool{"ok": true}, s.LinkIssue(r.Context(), r.PathValue("id"), in.IssueID, in.Refresh))
	})
	mux.HandleFunc("POST /api/tasks/{id}/projects", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			ProjectID string `json:"project_id"`
		}
		if !httpx.Decode(w, r, &in) {
			return
		}
		writeResult(w, map[string]bool{"ok": true}, s.LinkProject(r.Context(), r.PathValue("id"), in.ProjectID))
	})
	mux.HandleFunc("POST /api/tasks/{id}/worktrees", func(w http.ResponseWriter, r *http.Request) {
		var in WorktreeReference
		if !httpx.Decode(w, r, &in) {
			return
		}
		writeResult(w, map[string]bool{"ok": true}, s.LinkWorktree(r.Context(), r.PathValue("id"), in))
	})
	mux.HandleFunc("PUT /api/tasks/{id}/assignment", func(w http.ResponseWriter, r *http.Request) {
		var in Assignment
		if !httpx.Decode(w, r, &in) {
			return
		}
		writeResult(w, map[string]bool{"ok": true}, s.SetAssignment(r.Context(), r.PathValue("id"), in))
	})
	mux.HandleFunc("POST /api/tasks/{id}/conversations", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			ConversationID string `json:"conversation_id"`
		}
		if !httpx.Decode(w, r, &in) {
			return
		}
		writeResult(w, map[string]bool{"ok": true}, s.LinkConversation(r.Context(), r.PathValue("id"), in.ConversationID))
	})
	mux.HandleFunc("POST /api/tasks/{id}/dependencies", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			DependsOn string `json:"depends_on"`
		}
		if !httpx.Decode(w, r, &in) {
			return
		}
		writeResult(w, map[string]bool{"ok": true}, s.AddDependency(r.Context(), r.PathValue("id"), in.DependsOn))
	})
	mux.HandleFunc("DELETE /api/tasks/{id}/dependencies/{dependency}", func(w http.ResponseWriter, r *http.Request) {
		writeResult(w, map[string]bool{"ok": true}, s.RemoveDependency(r.Context(), r.PathValue("id"), r.PathValue("dependency")))
	})
	mux.HandleFunc("POST /api/tasks/{id}/artifacts", func(w http.ResponseWriter, r *http.Request) {
		var in Artifact
		if !httpx.Decode(w, r, &in) {
			return
		}
		out, err := s.AddArtifact(r.Context(), r.PathValue("id"), in)
		writeResult(w, out, err)
	})
	mux.HandleFunc("POST /api/tasks/{id}/acceptance", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Accepted bool   `json:"accepted"`
			Summary  string `json:"summary"`
		}
		if !httpx.Decode(w, r, &in) {
			return
		}
		out, err := s.Accept(r.Context(), r.PathValue("id"), in.Accepted, in.Summary)
		writeResult(w, out, err)
	})
	mux.HandleFunc("POST /api/tasks/{id}/archive", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Archived bool `json:"archived"`
		}
		if !httpx.Decode(w, r, &in) {
			return
		}
		writeResult(w, map[string]bool{"ok": true}, s.Archive(r.Context(), r.PathValue("id"), in.Archived))
	})
	mux.HandleFunc("POST /api/tasks/{id}/runs/{run}/resolve", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Confirmed bool `json:"confirmed"`
		}
		if !httpx.Decode(w, r, &in) {
			return
		}
		writeResult(w, map[string]bool{"ok": true}, s.ResolveUncertainRun(r.Context(), r.PathValue("id"), r.PathValue("run"), in.Confirmed))
	})
	for _, kind := range []string{"subtasks", "dependencies", "artifacts", "acceptance-criteria", "events"} {
		mux.HandleFunc("GET /api/tasks/{id}/"+kind, func(w http.ResponseWriter, r *http.Request) {
			c, err := s.Context(r.Context(), r.PathValue("id"))
			var out any
			switch kind {
			case "subtasks":
				out = map[string]any{"subtasks": c.Subtasks}
			case "dependencies":
				out = map[string]any{"dependencies": c.Dependencies}
			case "artifacts":
				out = map[string]any{"artifacts": c.Artifacts}
			case "acceptance-criteria":
				out = map[string]any{"acceptance_criteria": c.Task.AcceptanceCriteria}
			case "events":
				out = map[string]any{"events": c.Events}
			}
			writeResult(w, out, err)
		})
	}
}

// ConversationAuthorizedTask checks a live invocation's existing relationship;
// callers still need an unforgeable runtime grant before exposing it to agents.
func (s *Service) ConversationAuthorizedTask(ctx context.Context, conversationID, taskID string) (bool, error) {
	var count int
	err := s.Store.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM task_conversation_links WHERE conversation_id=? AND task_id=?`, conversationID, taskID).Scan(&count)
	return count > 0, err
}
