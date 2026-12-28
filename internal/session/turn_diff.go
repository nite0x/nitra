package session

import (
	"bytes"
	"context"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/platform"
)

// Keep dirty working text only until finalization. Clean Git files can be
// recovered from the immutable commit recorded at admission.
func captureTurnBaseline(ctx context.Context, dir string) fileSnapshot {
	s := collectDirectorySnapshot(ctx, dir)
	if s.err != "" {
		return s
	}
	s.text = make(map[string]string)
	remaining := 16 << 20
	for _, name := range changedSince(fileSnapshot{}, s) {
		if remaining <= 0 || ctx.Err() != nil {
			break
		}
		if text, ok := workingText(ctx, dir, name, s); ok && len(text) <= remaining {
			s.text[name] = text
			remaining -= len(text)
		}
	}
	return s
}

func workingText(ctx context.Context, dir, name string, s fileSnapshot) (string, bool) {
	if s.working[name] == "deleted" {
		return "", true
	}
	if execution.RemoteClient(ctx) != nil {
		v, err := execution.BrowseWorkspace(ctx, dir, name, true)
		p, ok := v.(execution.FilePreview)
		return p.Text, err == nil && ok && p.Format == "file"
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return "", false
	}
	defer root.Close()
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() > execution.TextPreviewLimit {
		return "", false
	}
	f, err := root.Open(name)
	if err != nil {
		return "", false
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, execution.TextPreviewLimit+1))
	return string(b), err == nil && len(b) <= execution.TextPreviewLimit && utf8.Valid(b) && bytes.IndexByte(b, 0) < 0
}

// Only paths absent from the dirty list can use the saved tree. A missing
// dirty baseline (binary, unreadable or over budget) must never fall back to HEAD.
func snapshotText(ctx context.Context, dir, name string, s fileSnapshot) (string, bool) {
	if _, dirty := s.files[name]; dirty {
		if s.text != nil {
			text, ok := s.text[name]
			return text, ok
		}
		return workingText(ctx, dir, name, s)
	}
	if !s.git || s.head == "" {
		return "", true
	}
	raw, err := execution.Git(ctx, dir, "--literal-pathspecs", "ls-tree", "-lz", strings.TrimSpace(s.head), "--", name)
	if err != nil || raw == "" {
		return "", err == nil
	}
	header, _, _ := strings.Cut(raw, "\t")
	fields := strings.Fields(header)
	if len(fields) != 4 || !strings.HasPrefix(fields[0], "100") || fields[1] != "blob" {
		return "", false
	}
	size, err := strconv.Atoi(fields[3])
	if err != nil || size > execution.TextPreviewLimit {
		return "", false
	}
	text, err := execution.Git(ctx, dir, "cat-file", "blob", fields[2])
	return text, err == nil && len(text) == size && utf8.ValidString(text) && !strings.ContainsRune(text, 0)
}

func freezeTurnDiffs(ctx context.Context, roots []runRoot, final map[string]fileSnapshot) {
	remaining := execution.GitPreviewLimit
	for _, root := range roots {
		dir := root.directory
		root.after = final[dir]
		if root.readOnly || root.before.files == nil || root.after.files == nil || root.before.err != "" || root.after.err != "" || root.before.git != root.after.git {
			continue
		}
		root.after.changes = map[string]HistoryFileChange{}
		for _, name := range changedSince(root.before, root.after) {
			if ctx.Err() != nil || !root.workingFileChanged(name) {
				continue
			}
			before, ok := snapshotText(ctx, dir, name, root.before)
			if !ok {
				continue
			}
			after, ok := snapshotText(ctx, dir, name, root.after)
			if !ok {
				continue
			}
			change, ok := turnPatch(ctx, before, after, remaining)
			if !ok {
				continue
			}
			remaining -= len(change.Patch)
			root.after.changes[name] = change
		}
		final[dir] = root.after
	}
}

// Compare private copies outside the checkout. Zero context also excludes
// adjacent user edits. Git can append an unchanged function name to a hunk.
func turnPatch(ctx context.Context, before, after string, limit int) (HistoryFileChange, bool) {
	change := HistoryFileChange{TurnDiff: true}
	if before == after {
		return change, true
	}
	dir, err := os.MkdirTemp("", "nitra-diff-")
	if err != nil {
		return change, false
	}
	defer os.RemoveAll(dir)
	if os.WriteFile(filepath.Join(dir, "before"), []byte(before), 0600) != nil ||
		os.WriteFile(filepath.Join(dir, "after"), []byte(after), 0600) != nil {
		return change, false
	}
	cmd := exec.CommandContext(ctx, "git", "diff", "--no-index", "--no-ext-diff", "--no-textconv", "--no-color", "--text", "--unified=0", "--inter-hunk-context=0", "--", "before", "after")
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_NOSYSTEM=1", "LC_ALL=C")
	platform.HideCommand(cmd)
	out, err := cmd.Output()
	if exit, ok := err.(*exec.ExitError); !ok || exit.ExitCode() != 1 {
		return change, false
	}
	// Count the full diff even when the preview exceeds its storage budget.
	var preview strings.Builder
	inHunk, truncated := false, false
	for line := range strings.SplitAfterSeq(string(out), "\n") {
		if strings.HasPrefix(line, "@@ ") {
			inHunk = true
			if h, _, found := strings.Cut(line, " @@"); found {
				line = h + " @@\n"
			}
		} else if !inHunk {
			continue
		} else if strings.HasPrefix(line, "+") {
			change.Additions++
		} else if strings.HasPrefix(line, "-") {
			change.Deletions++
		}
		if preview.Len()+len(line) > limit {
			truncated = true
		}
		if !truncated {
			preview.WriteString(line)
		}
	}
	if !truncated {
		change.Patch = redactExecutionText(preview.String())
	}
	return change, inHunk
}
