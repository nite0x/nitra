package session

import (
	"context"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/project"
	"net/http"
	"time"
)

type composerSkill struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Enabled     bool   `json:"enabled"`
}

// ComposerResources resolves the root in the selected environment. Never use a
// caller-supplied path directly as a Codex configuration directory.
func (a *Service) ComposerResources(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(execution.WithClient(r.Context(), a.Execution.Remote), 8*time.Second)
	defer cancel()
	q := r.URL.Query()
	var cwd string
	if id := q.Get("session"); id != "" {
		s, err := a.resolveSession(ctx, id)
		if err != nil || model.NormalizeProvider(s.Provider) != model.ProviderCodex || s.Provider == model.ProviderCodexCloud || s.NitraAssistant {
			httpx.WriteError(w, 409, "对话不可用")
			return
		}
		cwd = s.Cwd
	} else if id := q.Get("project"); id != "" {
		p, err := a.Execution.Store.Project(ctx, id)
		if err != nil {
			httpx.DbError(w, err)
			return
		}
		tree, err := project.SelectWorktree(ctx, p, q.Get("path"))
		if err != nil {
			httpx.WriteError(w, 409, err.Error())
			return
		}
		cwd = tree.Path
	}
	params := map[string]any{}
	if cwd != "" {
		params["cwds"] = []string{cwd}
	}
	client, err := a.openSessions(ctx)
	if err != nil {
		httpx.WriteError(w, 503, err.Error())
		return
	}
	defer client.Close()
	if r.Method == http.MethodPost {
		methods := a.composerMethods(ctx)
		if !methods["mcpServerStatus/list"] || !methods["mcpServer/resource/read"] {
			httpx.WriteError(w, 409, "当前环境不支持读取 MCP 资源")
			return
		}
		readComposerResource(w, r, client, q.Get("session"))
		return
	}
	if kind := q.Get("kind"); kind != "" {
		methods := a.composerMethods(ctx)
		var refs []composerReference
		switch {
		case kind == "plugins":
			refs, err = pluginReferences(client, methods, params)
		case kind == "mcp" && methods["mcpServerStatus/list"]:
			refs, err = mcpReferences(client, q.Get("session"))
			if !methods["mcpServer/resource/read"] {
				for i := range refs {
					refs[i].Resource = nil
				}
			}
		default:
			httpx.WriteError(w, 400, "不支持的引用类型")
			return
		}
		if err != nil {
			httpx.WriteError(w, 503, "无法读取引用列表")
			return
		}
		httpx.WriteJSON(w, 200, refs)
		return
	}
	var result struct {
		Data []struct {
			Skills []composerSkill `json:"skills"`
		} `json:"data"`
	}
	if err := client.Call("skills/list", params, &result); err != nil {
		httpx.WriteError(w, 503, err.Error())
		return
	}
	skills := []composerSkill{}
	for _, group := range result.Data {
		for _, skill := range group.Skills {
			if skill.Enabled {
				skills = append(skills, skill)
			}
		}
	}
	httpx.WriteJSON(w, 200, skills)
}
