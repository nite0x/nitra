package session

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/platform"
)

func (a *Service) SessionExternalLinkHandler(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requestSession(w, r); !ok {
		return
	}
	var input struct {
		URL string `json:"url"`
	}
	if !httpx.Decode(w, r, &input) {
		return
	}
	u, err := url.Parse(input.URL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || len(input.URL) > 8192 {
		httpx.WriteError(w, 400, "网页链接无效")
		return
	}
	if err := a.openExternal(u.String()); err != nil {
		httpx.WriteError(w, 503, "无法打开浏览器："+err.Error())
		return
	}
	httpx.WriteJSON(w, 200, map[string]string{"message": "已在浏览器打开链接"})
}

func (a *Service) SessionFileHandler(w http.ResponseWriter, r *http.Request) {
	record, ok := a.requestSession(w, r)
	if !ok {
		return
	}
	if record.Provider == model.ProviderCodexCloud {
		httpx.WriteError(w, 409, "请通过云端对话访问云端文件")
		return
	}
	line := 1
	if raw := r.URL.Query().Get("line"); raw != "" {
		var err error
		line, err = strconv.Atoi(raw)
		if err != nil || line < 1 || line > 10000000 {
			httpx.WriteError(w, 400, "文件行号无效")
			return
		}
	}
	ctx := execution.WithClient(r.Context(), a.Execution.Remote)
	file, err := execution.ReadFilePreview(ctx, r.URL.Query().Get("path"), a.fileRoots(ctx, record))
	if err != nil {
		httpx.WriteError(w, 400, err.Error())
		return
	}
	if file.Format == "image" {
		httpx.WriteJSON(w, 200, file)
		return
	}
	lines := strings.Split(strings.ReplaceAll(file.Text, "\r\n", "\n"), "\n")
	total := len(lines)
	selected := min(line, total)
	start := max(0, selected-201)
	end := min(total, start+401)
	httpx.WriteJSON(w, 200, map[string]any{"path": file.Path, "lines": lines[start:end], "start_line": start + 1, "total_lines": total, "line": selected, "requested_line": line})
}

// Directory browsing stays inside saved roots. An explicit absolute file
// reference previews just that file without granting access to its directory.
func (a *Service) SessionFilesHandler(w http.ResponseWriter, r *http.Request) {
	record, ok := a.requestSession(w, r)
	if !ok {
		return
	}
	if record.Provider == model.ProviderCodexCloud {
		httpx.WriteError(w, 409, "请通过云端对话访问云端文件")
		return
	}
	if file := r.URL.Query().Get("file"); platform.AbsoluteWorkspacePath(file) {
		ctx := execution.WithClient(r.Context(), a.Execution.Remote)
		result, err := execution.ReadFilePreview(ctx, file, a.fileRoots(ctx, record))
		if err != nil {
			httpx.WriteError(w, 422, err.Error())
			return
		}
		httpx.WriteJSON(w, 200, result)
		return
	}
	ctx := execution.WithClient(r.Context(), a.Execution.Remote)
	path := r.URL.Query().Get("path")
	root, err := a.previewDirectory(ctx, record.ID, "", path)
	if err != nil {
		root, ok = a.fileBrowserRoot(w, ctx, record, path)
		if !ok {
			return
		}
	}
	relative, file := r.URL.Query().Get("dir"), r.URL.Query().Has("file")
	if file {
		relative = r.URL.Query().Get("file")
	}
	result, err := execution.BrowseWorkspace(ctx, root, relative, file)
	if err != nil {
		httpx.WriteError(w, 422, err.Error())
		return
	}
	httpx.WriteJSON(w, 200, result)
}

// FileBrowserRoot applies the same saved-directory scope to native file actions.
func (a *Service) FileBrowserRoot(w http.ResponseWriter, r *http.Request, id, root string) (string, bool) {
	record, err := a.resolveSession(r.Context(), id)
	if err != nil {
		writeConversationError(w, err)
		return "", false
	}
	if record.Provider == model.ProviderCodexCloud {
		httpx.WriteError(w, 409, "请通过云端对话访问云端文件")
		return "", false
	}
	return a.fileBrowserRoot(w, r.Context(), record, root)
}

func (a *Service) fileBrowserRoot(w http.ResponseWriter, ctx context.Context, record model.Session, root string) (string, bool) {
	roots := a.fileRoots(ctx, record)
	if root == "" && len(roots) > 0 {
		root = roots[0]
	}
	for _, candidate := range roots {
		if platform.SameWorkspacePath(root, candidate) {
			return candidate, true
		}
	}
	httpx.WriteError(w, 400, "只能浏览此对话的工作目录及附加目录")
	return "", false
}

func (a *Service) fileRoots(ctx context.Context, record model.Session) []string {
	return a.fileRootsWithCache(ctx, record, nil)
}

type fileRootKey struct{ directory, project, role, access string }

// A request can validate the same binding shared by many conversations once.
func (a *Service) fileRootsWithCache(ctx context.Context, record model.Session, cache map[fileRootKey]string) []string {
	managed, err := a.Execution.Store.SessionBindingsManaged(record.ID)
	if err != nil {
		return nil
	}
	if !managed {
		return append([]string{record.Cwd}, record.AdditionalDirectories...)
	}
	dirs := []string{}
	bindings, err := a.Execution.Store.SessionBindings(record.ID)
	if err != nil {
		return dirs
	}
	for _, binding := range bindings {
		key := fileRootKey{binding.Directory, binding.ProjectID, binding.Role, binding.Access}
		if directory, found := cache[key]; found {
			if directory != "" {
				dirs = append(dirs, directory)
			}
			continue
		}
		directory := ""
		if current, err := a.validateStoredBinding(ctx, binding, false); err == nil {
			dirs = append(dirs, current.Directory)
			directory = current.Directory
		}
		if cache != nil {
			cache[key] = directory
		}
	}
	return dirs
}
