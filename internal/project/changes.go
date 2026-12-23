package project

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
)

type ChangedFile struct {
	Path      string `json:"path"`
	Previous  string `json:"previous,omitempty"`
	Index     string `json:"index"`
	Working   string `json:"working"`
	Untracked bool   `json:"untracked"`
}

func changedFiles(raw string) []ChangedFile {
	out := []ChangedFile{}
	fields := strings.Split(raw, "\x00")
	for i := 0; i < len(fields); i++ {
		v := fields[i]
		if len(v) < 4 {
			continue
		}
		f := ChangedFile{Path: v[3:], Index: v[:1], Working: v[1:2], Untracked: v[:2] == "??"}
		if strings.ContainsAny(v[:2], "RC") && i+1 < len(fields) {
			i++
			f.Previous = fields[i]
		}
		out = append(out, f)
	}
	return out
}

func (a *Service) ChangesHandler(w http.ResponseWriter, r *http.Request) {
	p, err := a.RegisteredProject(r.Context(), r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, 409, err.Error())
		return
	}
	unlock := a.lockGit(p.CommonDir)
	defer unlock()
	t, err := selectedWorktree(r.Context(), p, r.URL.Query().Get("path"))
	if err != nil {
		httpx.WriteError(w, 409, err.Error())
		return
	}
	if base := r.URL.Query().Get("base"); base != "" {
		branches, e := ReadGitBranches(r.Context(), p.Path, nil)
		v := GitOverview{Branches: branches}
		left, le := findBranch(v, base, "")
		right, re := findBranch(v, r.URL.Query().Get("target"), "")
		if e != nil || le != nil || re != nil {
			httpx.WriteError(w, 409, "分支不可用")
			return
		}
		log, e := execution.RunGitPreview(r.Context(), t.Path, "log", "--left-right", "--oneline", "-40", left.Commit+"..."+right.Commit, "--")
		if e != nil {
			httpx.WriteError(w, 409, "无法比较分支")
			return
		}
		patch, e := execution.RunGitPreview(r.Context(), t.Path, "diff", "--no-color", "--no-ext-diff", "--no-textconv", left.Commit, right.Commit, "--")
		if e != nil {
			httpx.WriteError(w, 409, "无法比较分支")
			return
		}
		httpx.WriteJSON(w, 200, map[string]any{"log": log.Text, "text": patch.Text, "truncated": patch.Truncated || log.Truncated})
		return
	}
	if head := r.URL.Query().Get("commit"); head != "" {
		if head != t.Head {
			httpx.WriteError(w, 409, "HEAD 已变化，请刷新")
			return
		}
		preview, err := execution.RunGitPreview(r.Context(), t.Path, "show", "--no-color", "--no-ext-diff", "--no-textconv", "--no-show-signature", "--format=%an%x00%aI%x00%B%x00", t.Head, "--")
		fields := strings.SplitN(preview.Text, "\x00", 4)
		if err != nil || len(fields) != 4 {
			httpx.WriteError(w, 409, "无法读取提交")
			return
		}
		httpx.WriteJSON(w, 200, map[string]any{"author": fields[0], "time": fields[1], "message": fields[2], "text": strings.TrimLeft(fields[3], "\n"), "truncated": preview.Truncated})
		return
	}
	file := r.URL.Query().Get("file")
	if file == "" {
		files, err := ReadDirectoryChanges(r.Context(), t.Path)
		if err != nil {
			httpx.WriteError(w, 409, err.Error())
			return
		}
		httpx.WriteJSON(w, 200, map[string]any{"files": files, "branch": t.Branch, "head": t.Head})
		return
	}
	preview, err := ReadDirectoryDiff(r.Context(), t.Path, file, r.URL.Query().Get("mode"))
	if err != nil {
		status := http.StatusConflict
		var unreadable filePreviewError
		if errors.As(err, &unreadable) {
			status = http.StatusUnprocessableEntity
		}
		httpx.WriteError(w, status, err.Error())
		return
	}
	httpx.WriteJSON(w, 200, preview)
}

func ReadDirectoryChanges(ctx context.Context, directory string) ([]ChangedFile, error) {
	raw, err := execution.Git(ctx, directory, "status", "--porcelain=v1", "-z", "--untracked-files=all")
	if err != nil {
		return nil, err
	}
	return changedFiles(raw), nil
}

func parseNumstat(raw string) (additions int, deletions int) {
	for _, line := range strings.Split(raw, "\n") {
		if line == "" {
			continue
		}
		fields := strings.SplitN(line, "\t", 3)
		if len(fields) < 2 || fields[0] == "-" || fields[1] == "-" {
			continue
		}
		if added, err := strconv.Atoi(fields[0]); err == nil && added > 0 {
			additions += added
		}
		if deleted, err := strconv.Atoi(fields[1]); err == nil && deleted > 0 {
			deletions += deleted
		}
	}
	return additions, deletions
}

func countLocalFileLines(path string) int {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 || info.Size() > 512<<10 {
		return 0
	}
	f, err := os.Open(path)
	if err != nil {
		return 0
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, 512<<10))
	if err != nil || len(data) == 0 || bytes.IndexByte(data, 0) >= 0 {
		return 0
	}
	lines := bytes.Count(data, []byte{'\n'})
	if data[len(data)-1] != '\n' {
		lines++
	}
	return lines
}

// ReadDirectoryDiffStats returns aggregate line additions and deletions for the
// directory's uncommitted changes (staged, unstaged, and local untracked text files).
func ReadDirectoryDiffStats(ctx context.Context, directory string, files []ChangedFile) (additions int, deletions int) {
	if len(files) == 0 {
		return 0, 0
	}
	hasTracked := false
	for _, f := range files {
		if !f.Untracked {
			hasTracked = true
			break
		}
	}
	if hasTracked {
		raw, err := execution.Git(ctx, directory, "diff", "--numstat", "--no-ext-diff", "--no-textconv", "HEAD")
		if err == nil {
			a, d := parseNumstat(raw)
			additions += a
			deletions += d
		} else {
			if cached, err := execution.Git(ctx, directory, "diff", "--numstat", "--no-ext-diff", "--no-textconv", "--cached"); err == nil {
				a, d := parseNumstat(cached)
				additions += a
				deletions += d
			}
			if working, err := execution.Git(ctx, directory, "diff", "--numstat", "--no-ext-diff", "--no-textconv"); err == nil {
				a, d := parseNumstat(working)
				additions += a
				deletions += d
			}
		}
	}
	if execution.RemoteClient(ctx) == nil {
		scanned := 0
		for _, f := range files {
			if !f.Untracked {
				continue
			}
			if scanned >= 256 || ctx.Err() != nil {
				break
			}
			scanned++
			additions += countLocalFileLines(filepath.Join(directory, filepath.FromSlash(f.Path)))
		}
	}
	return additions, deletions
}

func ReadDirectoryDiff(ctx context.Context, directory, file, mode string) (any, error) {
	if file == "" {
		return nil, fmt.Errorf("请选择要查看的文件")
	}
	if mode != "" && mode != "working" && mode != "index" {
		return nil, fmt.Errorf("请选择工作目录或暂存区")
	}
	files, err := ReadDirectoryChanges(ctx, directory)
	if err != nil {
		return nil, err
	}
	var selected *ChangedFile
	for i := range files {
		if files[i].Path == file {
			selected = &files[i]
			break
		}
	}
	if selected == nil {
		return nil, fmt.Errorf("文件改动已变化，请刷新列表")
	}
	return readChangedFilePreview(ctx, directory, *selected, mode)
}

type filePreviewError struct{ error }

func readChangedFilePreview(ctx context.Context, directory string, selected ChangedFile, mode string) (any, error) {
	file := selected.Path
	if selected.Untracked {
		preview, err := execution.BrowseWorkspace(ctx, directory, file, true)
		if err != nil {
			return nil, filePreviewError{fmt.Errorf("无法预览文件：%w", err)}
		}
		return preview, nil
	}
	args := []string{"--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-color"}
	if mode == "index" {
		args = append(args, "--cached")
	}
	args = append(args, "--", file)
	if selected.Previous != "" {
		args = append(args, selected.Previous)
	}
	result, err := execution.RunGitPreview(ctx, directory, args...)
	if err != nil {
		return nil, err
	}
	format := "patch"
	if result.Text == "" {
		result.Text = "此区域没有文本差异。可切换工作目录／暂存区查看。"
		format = "text"
	}
	if mode != "index" && strings.Contains(result.Text, "Binary files ") {
		if content, err := execution.BrowseWorkspace(ctx, directory, file, true); err == nil && content.(execution.FilePreview).Format == "image" {
			return content, nil
		}
	}
	return map[string]any{"text": result.Text, "truncated": result.Truncated, "format": format, "name": file}, nil
}
