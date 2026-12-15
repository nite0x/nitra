package session

import (
	"context"
	"database/sql"
	"log"
	"regexp"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/platform"
)

func previewRoot(ctx context.Context, dir string) string {
	if !platform.AbsoluteWorkspacePath(dir) {
		return ""
	}
	raw, err := execution.Git(ctx, dir, "rev-parse", "--show-toplevel")
	if err != nil {
		return ""
	}
	root, err := canonicalDirectory(ctx, strings.TrimSpace(raw))
	if err != nil {
		return ""
	}
	return root
}

func (a *Service) previewDirectory(ctx context.Context, session, id, path string) (string, error) {
	previews, err := a.Execution.Store.RepoPreviews(ctx, session)
	if err != nil {
		return "", err
	}
	for _, p := range previews {
		if (id != "" && p.ID == id || path != "" && platform.SameWorkspacePath(path, p.Directory)) && previewRoot(ctx, p.Directory) == p.Directory {
			return p.Directory, nil
		}
	}
	return "", sql.ErrNoRows
}

// Only literal command arguments are hints. Never expand or execute shell text.
var commandPath = regexp.MustCompile(`(?:^|[\s;&|('"])(cd\s+|git\s+-C\s+|>>?\s*|)(?:"([^"\n]+)"|'([^'\n]+)'|([^\s;&|<>()'"]+))`)
var shellPrefix = regexp.MustCompile(`^\s*(?:\S*/)?(?:zsh|bash|sh)\s+-[a-z]*c\s+['"]`)
var writesFiles = regexp.MustCompile(`(?:\bgit\s+(?:-C\s+\S+\s+)?(?:apply|restore|checkout|cherry-pick|revert)\b|\bsed\s+-i|\b(?:cp|mv|tee|touch)\s|\bwrite_(?:text|bytes)\(|(?:^|[^2])>+\s*[^&\s])`)
var changesTree = regexp.MustCompile(`\bgit\s+(?:-C\s+\S+\s+)?(?:cherry-pick|commit|merge|revert|am)\b`)

func resolveRunPath(cwd, path string) string {
	if platform.AbsoluteWorkspacePath(path) {
		return platform.CleanWorkspacePath(path)
	}
	return platform.JoinWorkspacePath(cwd, path)
}

func commandDirectories(cwd, command string) []string {
	command = shellPrefix.ReplaceAllString(command, "")
	dirs := []string{cwd}
	for _, match := range commandPath.FindAllStringSubmatch(command, 128) {
		arg := match[2] + match[3] + match[4]
		if strings.ContainsAny(arg, "$`*?\n") || strings.HasPrefix(arg, "-") {
			continue
		}
		switch strings.Join(strings.Fields(match[1]), " ") {
		case "cd":
			cwd = resolveRunPath(cwd, arg)
			dirs = append(dirs, cwd)
		case "git -C":
			dirs = append(dirs, resolveRunPath(cwd, arg))
		default:
			if strings.ContainsAny(arg, "/\\") {
				path := resolveRunPath(cwd, arg)
				dirs = append(dirs, platform.JoinWorkspacePath(path, ".."))
			}
		}
	}
	return uniqueDirectories(dirs)
}

type commandSnapshot struct {
	files   fileSnapshot
	tree    string
	started time.Time
}

func snapshotCommand(ctx context.Context, root string, tree bool) commandSnapshot {
	s := commandSnapshot{files: collectDirectorySnapshot(ctx, root)}
	if tree {
		s.tree, _ = execution.Git(ctx, root, "rev-parse", "HEAD^{tree}")
	}
	return s
}

// Called serially by each provider’s live event loop. Pair snapshots by item, since
// multiple commands can be in flight in the same turn.
func (a *Service) repoObserver(parent context.Context, session string, plan model.LaunchPlan) func(HistoryEntry) {
	known := map[string]bool{plan.Cwd: true}
	for _, b := range plan.Bindings {
		known[b.Directory] = true
	}
	pending := map[string]map[string]commandSnapshot{}
	return func(item HistoryEntry) {
		if item.Kind != "command" && item.Kind != "change" && item.ActivityType != "edit" {
			return
		}
		ctx, cancel := context.WithTimeout(execution.WithClient(parent, a.Execution.Remote), 1500*time.Millisecond)
		defer cancel()
		save := func(root string) {
			if root == "" || known[root] {
				return
			}
			if err := a.Execution.Store.AddRepoPreview(ctx, session, root); err != nil {
				log.Printf("save repository preview: %v", err)
				return
			}
			known[root] = true
		}
		cwd := item.Cwd
		if cwd == "" {
			cwd = plan.Cwd
		} else {
			cwd = resolveRunPath(plan.Cwd, cwd)
		}
		if item.Kind != "command" {
			if item.Status == "completed" {
				seen := map[string]bool{}
				for _, change := range item.FileChanges {
					if change.Path == "" || ctx.Err() != nil {
						continue
					}
					dir := platform.JoinWorkspacePath(resolveRunPath(cwd, change.Path), "..")
					if !seen[dir] && !known[dir] {
						seen[dir] = true
						save(previewRoot(ctx, dir))
					}
				}
			}
			return
		}
		if item.ID == "" {
			return
		}
		key := item.TurnID + "\x00" + item.ID
		if item.Status == "inProgress" {
			// Streaming tool updates must not replace the pre-command baseline.
			if pending[key] != nil || len(pending) >= 32 {
				return
			}
			// Providers may start the process before the start event is consumed.
			// Only use local timestamps for commands with an explicit write operation.
			var started time.Time
			if a.Execution.Remote == nil && writesFiles.MatchString(item.Command) {
				started = time.Now()
			}
			before := map[string]commandSnapshot{}
			for _, dir := range commandDirectories(cwd, item.Command) {
				if ctx.Err() != nil || len(before) >= 8 {
					break
				}
				if known[dir] {
					continue
				}
				root := previewRoot(ctx, dir)
				if root == "" || known[root] {
					continue
				}
				if _, ok := before[root]; ok {
					continue
				}
				s := snapshotCommand(ctx, root, changesTree.MatchString(item.Command))
				if s.files.git && s.files.err == "" {
					s.started = started
					before[root] = s
				}
			}
			if len(before) > 0 {
				pending[key] = before
			}
			return
		}
		before := pending[key]
		delete(pending, key)
		for root, prev := range before {
			if known[root] || ctx.Err() != nil {
				continue
			}
			next := snapshotCommand(ctx, root, prev.tree != "")
			if !next.files.git || next.files.err != "" {
				continue
			}
			earlyWrite := !prev.started.IsZero() && prev.files.latestWrite.After(prev.started)
			if earlyWrite || len(changedSince(prev.files, next.files)) > 0 || next.tree != "" && next.tree != prev.tree {
				save(root)
			}
		}
	}
}
