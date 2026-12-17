package app

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/project"
)

func (a *App) canOpenWorkspaceFile(r *http.Request) bool {
	return a.openWorkspaceFile != nil && a.Execution.Remote == nil && !isBrowserRequest(r)
}

func (a *App) openWorkspaceFileHandler(w http.ResponseWriter, r *http.Request) {
	if !a.canOpenWorkspaceFile(r) {
		httpx.WriteError(w, http.StatusForbidden, "请在 Mac 上打开本地 Nitra 以使用此操作")
		return
	}
	var input struct {
		Project string `json:"project"`
		Session string `json:"session"`
		Path    string `json:"path"`
		File    string `json:"file"`
		Action  string `json:"action"`
	}
	if !httpx.Decode(w, r, &input) {
		return
	}
	if (input.Session == "") == (input.Project == "") || input.File == "" ||
		len(input.File) > 4096 || strings.ContainsRune(input.File, 0) ||
		(input.Action != "reveal" && input.Action != "open") {
		httpx.WriteError(w, http.StatusBadRequest, "文件操作或路径无效")
		return
	}
	ctx := r.Context()
	var root string
	if input.Session != "" {
		var ok bool
		root, ok = a.Sessions.FileBrowserRoot(w, r, input.Session, input.Path)
		if !ok {
			return
		}
	} else {
		p, err := a.Projects.RegisteredProject(ctx, input.Project)
		if err != nil {
			httpx.WriteError(w, http.StatusConflict, err.Error())
			return
		}
		tree, err := project.SelectWorktree(ctx, p, input.Path)
		if err != nil {
			httpx.WriteError(w, http.StatusConflict, err.Error())
			return
		}
		root = tree.Path
	}
	var target string
	var err error
	if input.Session != "" && filepath.IsAbs(input.File) {
		target, err = execution.ResolvePreviewPath(input.File, nil)
	} else {
		relative := input.File
		if filepath.IsAbs(relative) {
			relative, err = filepath.Rel(root, relative)
			if err != nil {
				httpx.WriteError(w, http.StatusUnprocessableEntity, "文件超出当前工作目录")
				return
			}
		}
		target, err = execution.BrowserPath(root, filepath.ToSlash(relative))
	}
	if err != nil {
		httpx.WriteError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	info, err := os.Lstat(target)
	if err != nil || !info.Mode().IsRegular() {
		httpx.WriteError(w, http.StatusUnprocessableEntity, "文件不存在、已移动或不是普通文件")
		return
	}
	if err := a.openWorkspaceFile(ctx, target, input.Action == "reveal"); err != nil {
		httpx.WriteError(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
