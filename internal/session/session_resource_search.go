package session

import (
	"context"
	"net/http"
	"os"
	"path"
	"sort"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/platform"
	"github.com/nite0x/nitra/internal/project"
)

type searchDirectory struct {
	Directory   string `json:"directory"`
	ProjectID   string `json:"project_id,omitempty"`
	SessionID   string `json:"session_id,omitempty"`
	Branch      string `json:"branch,omitempty"`
	ProjectName string `json:"project_name,omitempty"`
}

type resourceSearchResult struct {
	searchDirectory
	Kind       string `json:"kind"`
	Name       string `json:"name"`
	Path       string `json:"path,omitempty"`
	CheckedOut bool   `json:"checked_out,omitempty"`
}

func resourceMatches(query string, values ...string) bool {
	text := strings.ToLower(strings.ReplaceAll(strings.Join(values, " "), "\\", "/"))
	for _, term := range strings.Fields(strings.ToLower(strings.ReplaceAll(query, "\\", "/"))) {
		if !strings.Contains(text, term) {
			return false
		}
	}
	return true
}

func (a *Service) SearchResourcesHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if len([]rune(query)) > 200 {
		httpx.WriteError(w, 400, "搜索内容不能超过 200 字")
		return
	}
	results := []resourceSearchResult{}
	incomplete, truncated := false, false
	counts := map[string]int{}
	add := func(result resourceSearchResult) {
		if counts[result.Kind] >= 50 {
			truncated = true
			return
		}
		counts[result.Kind]++
		results = append(results, result)
	}
	if query == "" {
		httpx.WriteJSON(w, 200, map[string]any{"results": results, "incomplete": false, "truncated": false})
		return
	}
	ctx, cancel := context.WithTimeout(execution.WithClient(r.Context(), a.Execution.Remote), 10*time.Second)
	defer cancel()
	projects, err := a.Execution.Store.Projects()
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	roots := map[string]searchDirectory{}
	for _, saved := range projects {
		if ctx.Err() != nil {
			incomplete = true
			break
		}
		p, err := project.LookupProject(ctx, a.Execution, saved.ID)
		if err != nil {
			incomplete = true
			continue
		}
		raw, err := execution.Git(ctx, p.Path, "worktree", "list", "--porcelain", "-z")
		if err != nil {
			incomplete = true
			continue
		}
		trees := project.ParseWorktrees(raw)
		for _, tree := range trees {
			if tree.Bare {
				continue
			}
			info, err := execution.Stat(ctx, tree.Path, false)
			if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
				incomplete = true
				continue
			}
			directory, err := canonicalDirectory(ctx, tree.Path)
			if err != nil {
				incomplete = true
				continue
			}
			common, err := execution.Git(ctx, directory, "rev-parse", "--path-format=absolute", "--git-common-dir")
			if err == nil {
				common, err = execution.Eval(ctx, strings.TrimSpace(common))
			}
			if err != nil || !platform.SameWorkspacePath(common, p.CommonDir) {
				incomplete = true
				continue
			}
			roots[directory] = searchDirectory{Directory: directory, ProjectID: p.ID, ProjectName: p.Name, Branch: tree.Branch}
		}
		branches, err := project.ReadGitBranches(ctx, p.Path, trees)
		if err != nil {
			incomplete = true
		}
		for _, branch := range branches {
			if !resourceMatches(query, branch.Name) {
				continue
			}
			directory := p.Path
			checkedOut := false
			for _, candidate := range branch.Worktrees {
				if _, valid := roots[candidate]; valid {
					directory, checkedOut = candidate, true
					break
				}
			}
			add(resourceSearchResult{searchDirectory: searchDirectory{Directory: directory, ProjectID: p.ID, ProjectName: p.Name, Branch: branch.Name}, Kind: "branch", Name: branch.Name, Path: branch.Ref, CheckedOut: checkedOut})
		}
	}
	records, err := a.Execution.Store.SessionsForCloudIdentity("")
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	validated := map[fileRootKey]string{}
	for _, record := range records {
		if ctx.Err() != nil {
			incomplete = true
			break
		}
		for _, saved := range a.fileRootsWithCache(ctx, record, validated) {
			if saved == "" {
				continue
			}
			directory, err := canonicalDirectory(ctx, saved)
			if err != nil {
				incomplete = true
				continue
			}
			root, found := roots[directory]
			if found {
				if root.SessionID == "" {
					root.SessionID = record.ID
					roots[directory] = root
				}
				continue
			}
			branch, _ := execution.Git(ctx, directory, "branch", "--show-current")
			roots[directory] = searchDirectory{Directory: directory, SessionID: record.ID, Branch: strings.TrimSpace(branch)}
		}
	}
	ordered := make([]string, 0, len(roots))
	for directory := range roots {
		ordered = append(ordered, directory)
	}
	sort.Strings(ordered)
	fileCount := 0
	for _, directory := range ordered {
		if ctx.Err() != nil {
			incomplete = true
			break
		}
		root := roots[directory]
		if resourceMatches(query, directory, root.Branch) {
			add(resourceSearchResult{searchDirectory: root, Kind: "directory", Name: path.Base(strings.ReplaceAll(directory, "\\", "/"))})
		}
		if fileCount >= 50 {
			truncated = true
			continue
		}
		files, err := execution.SearchWorkspaceFiles(ctx, directory, query, 50-fileCount)
		if err != nil {
			incomplete = true
		}
		truncated = truncated || files.Truncated
		for _, file := range files.Entries {
			add(resourceSearchResult{searchDirectory: root, Kind: "file", Name: file.Name, Path: file.Path})
			fileCount++
		}
	}
	if ctx.Err() != nil {
		incomplete = true
	}
	httpx.WriteJSON(w, 200, map[string]any{"results": results, "incomplete": incomplete, "truncated": truncated})
}
