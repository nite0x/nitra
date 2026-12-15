package execution

import (
	"context"
	"fmt"
	"os"
	"path"
	"strings"

	"github.com/nite0x/nitra/internal/platform"
)

// SearchWorkspaceFiles uses Git's tracked/untracked inventory where available.
// Plain directories reuse the scoped browser, including on remote environments.
func SearchWorkspaceFiles(ctx context.Context, root, query string, limit int) (DirectoryPreview, error) {
	result := DirectoryPreview{Entries: []DirectoryEntry{}}
	terms := strings.Fields(strings.ToLower(strings.ReplaceAll(query, "\\", "/")))
	if len(terms) == 0 || limit <= 0 {
		return result, nil
	}
	root, err := Eval(ctx, root)
	if err != nil {
		return result, err
	}
	add := func(relative string) {
		for _, term := range terms {
			if !strings.Contains(strings.ToLower(relative), term) {
				return
			}
		}
		if len(result.Entries) >= limit {
			result.Truncated = true
			return
		}
		if strings.ContainsAny(relative, "\\\x00") || strings.HasPrefix(relative, "/") {
			return
		}
		for _, part := range strings.Split(relative, "/") {
			if part == ".." || strings.EqualFold(part, ".git") {
				return
			}
		}
		candidate := platform.JoinWorkspacePath(root, relative)
		info, err := Stat(ctx, candidate, false)
		if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			return
		}
		resolved, err := Eval(ctx, candidate)
		if err != nil || !platform.Within(root, resolved) {
			return
		}
		// Replaced parent directories can resolve into Git metadata.
		for _, part := range strings.Split(strings.ReplaceAll(resolved, "\\", "/"), "/") {
			if strings.EqualFold(part, ".git") {
				return
			}
		}
		result.Entries = append(result.Entries, DirectoryEntry{Name: path.Base(relative), Path: relative})
	}
	inside, gitErr := Git(ctx, root, "rev-parse", "--is-inside-work-tree")
	if gitErr == nil && strings.TrimSpace(inside) == "true" {
		raw, err := Git(ctx, root, "ls-files", "--cached", "--others", "--exclude-standard", "--deduplicate", "-z", "--", ".")
		if err != nil {
			return result, err
		}
		for _, relative := range strings.Split(raw, "\x00") {
			if ctx.Err() != nil {
				return result, ctx.Err()
			}
			if relative != "" {
				add(relative)
			}
			if result.Truncated {
				break
			}
		}
		return result, nil
	}
	queue := []string{""}
	for visited := 0; len(queue) > 0; visited++ {
		if ctx.Err() != nil {
			return result, ctx.Err()
		}
		if visited >= 1000 {
			result.Truncated = true
			break
		}
		value, err := BrowseWorkspace(ctx, root, queue[0], false)
		queue = queue[1:]
		if err != nil {
			return result, fmt.Errorf("search directory: %w", err)
		}
		directory := value.(DirectoryPreview)
		result.Truncated = result.Truncated || directory.Truncated
		for _, entry := range directory.Entries {
			if entry.Symlink {
				continue
			}
			if entry.Directory {
				queue = append(queue, entry.Path)
			} else {
				add(entry.Path)
			}
		}
		if len(result.Entries) >= limit {
			result.Truncated = true
			break
		}
	}
	return result, nil
}
