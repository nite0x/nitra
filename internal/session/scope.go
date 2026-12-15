package session

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/platform"
	"github.com/nite0x/nitra/internal/project"
)

// A scope is a query, never an owner of a session. A nil directory set lists all
// sessions in this environment; an empty set lists none.
type sessionScope struct {
	paths            []string
	boundDirectories map[string][]string
	cwd              string
}

type invalidSessionTarget string

func (e invalidSessionTarget) Error() string { return string(e) }

func (s sessionScope) includes(id, cwd string) bool {
	if s.cwd != "" && !platform.SameWorkspacePath(s.cwd, cwd) {
		return false
	}
	if s.paths == nil || len(s.boundDirectories[id]) != 0 {
		return true
	}
	for _, p := range s.paths {
		if platform.SameWorkspacePath(p, cwd) {
			return true
		}
	}
	return false
}

func uniqueDirectories(paths []string) []string {
	out := []string{}
	for _, p := range paths {
		if p == "" {
			continue
		}
		p = platform.CleanWorkspacePath(p)
		found := false
		for _, old := range out {
			if platform.SameWorkspacePath(old, p) {
				found = true
				break
			}
		}
		if !found {
			out = append(out, p)
		}
	}
	return out
}

func (a *Service) projectScope(ctx context.Context, id string) (sessionScope, error) {
	p, err := project.LookupProject(ctx, a.Execution, id)
	if errors.Is(err, sql.ErrNoRows) {
		return sessionScope{}, err
	}
	scope := sessionScope{paths: []string{}}
	if err == nil {
		if found, err := projectDirectoryScope(ctx, p); err == nil {
			scope.paths = found.paths
		}
	}
	// Explicit associations remain visible when Git or the checkout is unavailable.
	scope.boundDirectories, err = a.Execution.Store.SessionDirectoriesForProject(id, scope.paths...)
	return scope, err
}

func projectDirectoryScope(ctx context.Context, p model.Project) (sessionScope, error) {
	raw, err := execution.Git(ctx, p.Path, "worktree", "list", "--porcelain", "-z")
	if err != nil {
		return sessionScope{}, err
	}
	paths := []string{}
	for _, tree := range project.ParseWorktrees(raw) {
		if !tree.Bare {
			paths = append(paths, tree.Path)
		}
	}
	return sessionScope{paths: uniqueDirectories(paths)}, nil
}

func (a *Service) queryScope(r *http.Request) (sessionScope, error) {
	projectID, cwd := r.URL.Query().Get("project_id"), r.URL.Query().Get("cwd")
	ctx := execution.WithClient(r.Context(), a.Execution.Remote)
	scope := sessionScope{}
	var err error
	if projectID != "" {
		scope, err = a.projectScope(ctx, projectID)
	}
	if err != nil {
		return scope, err
	}
	if cwd != "" {
		if !platform.AbsoluteWorkspacePath(cwd) {
			return scope, fmt.Errorf("工作目录必须是绝对路径")
		}
		if resolved, err := execution.Eval(ctx, cwd); err == nil {
			cwd = resolved
		}
		if !scope.includes("", cwd) {
			return scope, fmt.Errorf("工作目录不在所选项目内")
		}
		scope.cwd = cwd
		scope.paths = []string{cwd}
	}

	return scope, nil
}

func (a *Service) cachedScope(scope sessionScope, cloudIdentity string) ([]model.Session, error) {
	all, err := a.Execution.Store.SessionsForCloudIdentity(cloudIdentity)
	if err != nil {
		return nil, err
	}
	out := []model.Session{}
	for _, s := range all {
		if scope.includes(s.ID, s.Cwd) {
			s.ProjectDirectories = scope.boundDirectories[s.ID]
			out = append(out, s)
		}
	}
	return out, nil
}

// Session IDs are local to the selected execution environment.
func (a *Service) requestSession(w http.ResponseWriter, r *http.Request) (model.Session, bool) {
	record, err := a.resolveSession(r.Context(), r.PathValue("session"))
	if err != nil {
		writeConversationError(w, err)
	}
	return record, err == nil
}

func (a *Service) resolveSession(ctx context.Context, id string) (model.Session, error) {
	s, err := a.Execution.Store.SessionContext(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		c, openErr := a.openSessions(ctx)
		if openErr != nil {
			return s, conversationFailure(503, "", openErr.Error())
		}
		defer c.Close()
		var current codex.Session
		titleObservedAt := time.Now().UnixNano()
		current, err = codex.ReadSession(c, id)
		if err == nil {
			err = a.SaveSession(current, "codex", titleObservedAt)
			if err == nil {
				s, err = a.Execution.Store.SessionContext(ctx, id)
			}
		}
	}
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return s, conversationFailure(404, "", "对话不存在")
		}
		return s, conversationFailure(503, "", err.Error())
	}
	return s, nil
}

// SessionTarget selects the execution directory and the initial associations.
type SessionTarget struct {
	ProjectID string
	Cwd       string
	Access    string
	Bindings  []bindingInput
	Provider  string
}

type executionContext struct {
	plan     model.LaunchPlan
	bindings []model.SessionProjectBinding
}
