package project

import (
	"net/http"

	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
)

func (a *Service) FilesHandler(w http.ResponseWriter, r *http.Request) {
	p, err := a.RegisteredProject(r.Context(), r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, 409, err.Error())
		return
	}
	unlock := a.lockGit(p.CommonDir)
	defer unlock()
	tree, err := selectedWorktree(r.Context(), p, r.URL.Query().Get("path"))
	if err != nil {
		httpx.WriteError(w, 409, err.Error())
		return
	}
	if query := r.URL.Query().Get("search"); query != "" {
		result, err := execution.SearchWorkspaceFiles(r.Context(), tree.Path, query, 100)
		if err != nil {
			httpx.WriteError(w, 422, err.Error())
			return
		}
		httpx.WriteJSON(w, 200, result)
		return
	}
	relative := r.URL.Query().Get("dir")
	file := r.URL.Query().Has("file")
	if file {
		relative = r.URL.Query().Get("file")
	}
	result, err := execution.BrowseWorkspace(r.Context(), tree.Path, relative, file)
	if err != nil {
		httpx.WriteError(w, 422, err.Error())
		return
	}
	httpx.WriteJSON(w, 200, result)
}
