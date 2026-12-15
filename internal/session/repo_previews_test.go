package session

import (
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/pi"
)

func TestRepoPreviewIgnoresReadsAndKeepsBindingsSeparate(t *testing.T) {
	a, q, _, _ := chatFixture(t)
	ctx := t.Context()
	write := func(path, text string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(text), 0644); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(q.Path, ".gitignore"), "target/\n")
	dir := filepath.Join(q.Path, "target", "other service")
	if err := os.MkdirAll(filepath.Dir(dir), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(repo(t, "other", "release"), dir); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "README.md")
	write(file, "existing dirty file\n")
	before, _ := a.Execution.Store.SessionBindings("session")
	observe := a.repoObserver(ctx, "session", model.LaunchPlan{Cwd: q.Path})
	item := HistoryEntry{Kind: "command", ID: "read", Command: `cd "target/other service" && git diff`}
	item.Status = "inProgress"
	observe(item)
	item.Status = "completed"
	observe(item)
	if p, err := a.Execution.Store.RepoPreviews(ctx, "session"); err != nil || len(p) != 0 {
		t.Fatalf("read: %v %v", p, err)
	}
	item.ID = "edit"
	item.Command = `/bin/zsh -lc 'cd "target/other service" && git diff HEAD | git apply -R'`
	item.Status = "inProgress"
	observe(item)
	write(file, "modified during command\n")
	observe(item) // A streaming update must preserve the baseline.
	item.Status = "completed"
	observe(item)
	if p, err := a.Execution.Store.RepoPreviews(ctx, "session"); err != nil || len(p) != 1 {
		t.Fatalf("command: %v %v", p, err)
	}
	var patch codexHistoryItem
	if err := json.Unmarshal([]byte(`{"type":"fileChange","status":"completed","changes":[{"path":"target/other service/README.md"}]}`), &patch); err != nil {
		t.Fatal(err)
	}
	entry, _ := visibleHistoryEntry(codexHistoryEntry{Item: patch})
	a.repoObserver(ctx, "session", model.LaunchPlan{Cwd: q.Path})(entry)
	rows := getBindings(t, a, "session")
	if len(rows) != len(before)+1 {
		t.Fatalf("rows: %+v", rows)
	}
	v := rows[len(rows)-1]
	if !v.Automatic || v.Branch != "release" || v.Git == nil || len(v.Git.Files) != 1 {
		t.Fatalf("preview: %+v", v)
	}
	if after, err := a.Execution.Store.SessionBindings("session"); err != nil || len(after) != len(before) {
		t.Fatalf("bindings: %v %v", after, err)
	}
	if _, err := a.BindingDirectory(ctx, "session", v.ID); err == nil {
		t.Fatal("preview became a terminal binding")
	}
	base := "/api/sessions/session/bindings/" + v.ID
	if code, raw := call(t, a, "GET", base+"/diff?path=README.md", nil); code != 200 || !strings.Contains(string(raw), "modified during command") {
		t.Fatalf("diff: %d %s", code, raw)
	}
	if code, raw := call(t, a, "GET", "/api/sessions/session/files?dir=&path="+url.QueryEscape(v.Directory), nil); code != 200 || !strings.Contains(string(raw), "README.md") {
		t.Fatalf("files: %d %s", code, raw)
	}
	if code, raw := call(t, a, "DELETE", base, nil); code != 200 {
		t.Fatalf("remove: %d %s", code, raw)
	}
	if p, _ := a.Execution.Store.RepoPreviews(ctx, "session"); len(p) != 0 {
		t.Fatalf("removed: %v", p)
	}
	observe(entry)
	if p, _ := a.Execution.Store.RepoPreviews(ctx, "session"); len(p) != 0 {
		t.Fatal("duplicate turn")
	}
	a.repoObserver(ctx, "session", model.LaunchPlan{Cwd: q.Path})(entry)
	if p, _ := a.Execution.Store.RepoPreviews(ctx, "session"); len(p) != 1 {
		t.Fatal("missing file event")
	}
}

func previewTestFile(t *testing.T) string {
	t.Helper()
	file := filepath.Join(repo(t, "edited-service", "main"), "main.go")
	if err := os.WriteFile(file, []byte("new line\n"), 0644); err != nil {
		t.Fatal(err)
	}
	return file
}

func assertRepoPreview(t *testing.T, a *App, session, file string) {
	t.Helper()
	rows, err := a.Execution.Store.RepoPreviews(t.Context(), session)
	if err != nil || len(rows) != 1 || rows[0].Directory != filepath.Dir(file) {
		t.Fatalf("preview of %s: %+v %v", file, rows, err)
	}
}

func TestRepoPreviewRejectsReadsAndFailedTools(t *testing.T) {
	a, q, _, _ := chatFixture(t)
	file := previewTestFile(t)
	observe := a.repoObserver(t.Context(), "session", model.LaunchPlan{Cwd: q.Path})
	r := newACPUpdateReducer()
	update := func(u acp.SessionUpdate) {
		r.apply(u)
		observe(r.list[r.byID["tool:"+u.ToolCallID]])
	}
	update(acp.SessionUpdate{SessionUpdate: "tool_call", ToolCallID: "read", Kind: "read", Status: "in_progress"})
	update(acp.SessionUpdate{SessionUpdate: "tool_call_update", ToolCallID: "read", Status: "completed", Content: mustJSON(t, []acp.ToolCallContent{{Type: "diff", Path: file, NewText: "existing"}})})
	update(acp.SessionUpdate{SessionUpdate: "tool_call", ToolCallID: "edit", Kind: "edit", RawInput: mustJSON(t, map[string]string{"filePath": file}), Status: "in_progress"})
	update(acp.SessionUpdate{SessionUpdate: "tool_call_update", ToolCallID: "edit", Status: "failed"})
	pr := newPiLiveReducer()
	for _, tool := range []string{"read", "edit", "write"} {
		for _, event := range []string{"tool_execution_start", "tool_execution_end"} {
			_, entry, _ := pr.applyLiveEvent(pi.Event{Type: event, Raw: mustJSON(t, map[string]any{"toolCallId": tool, "toolName": tool, "args": map[string]string{"path": file}, "isError": tool != "read"})})
			observe(*entry)
		}
	}
	if rows, err := a.Execution.Store.RepoPreviews(t.Context(), "session"); err != nil || len(rows) > 0 {
		t.Fatalf("unexpected preview: %v %v", rows, err)
	}
	update(acp.SessionUpdate{SessionUpdate: "tool_call", ToolCallID: "ok", Kind: "edit", RawInput: mustJSON(t, map[string]string{"filePath": file}), Status: "completed"})
	assertRepoPreview(t, a, "session", file)
}
