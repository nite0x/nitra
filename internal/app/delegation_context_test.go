package app

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/session"
)

func dispatchFixture(t *testing.T) (*delegationService, assistant.DispatchState) {
	t.Helper()
	a := testApp(t)
	path := repo(t, "context", "main")
	return a.delegations, assistant.DispatchState{ProjectID: register(t, a, "Example", path), EnvironmentID: "local", ProjectName: "Example", Directory: path, WorktreeID: path, Branch: "main", DelegationID: "test", Mode: "edit"}
}

func TestDispatchMemoryScope(t *testing.T) {
	s, d := dispatchFixture(t)
	ctx := t.Context()
	target, _ := s.target("local")
	target.Sessions.Memory = nil
	raw := json.RawMessage(fmt.Sprintf(`{"agent":"codex","project_id":%q,"environment_id":"local"}`, d.ProjectID))
	src := assistant.DispatchSource{Text: "让 Codex 看一下"}
	if _, err := s.projectPreference(ctx, src, raw); err == nil {
		t.Fatal("implicit preference accepted")
	}
	src.Text = "记住这个项目默认用 Codex 排查"
	m, err := s.projectPreference(ctx, src, raw)
	if err != nil {
		t.Fatal(err)
	}
	if s.preferredAgent(ctx, d) != "codex" {
		t.Fatal(m)
	}
	other := d
	other.ProjectID = "unrelated"
	if s.preferredAgent(ctx, other) != "" {
		t.Fatal("project leakage")
	}
	if _, _, err = s.bot.UpsertMemory(ctx, assistant.MemoryUpsertInput{TopicKey: memoryPrefix(other) + "note", Title: "other", Content: "unrelated", Category: assistant.CategoryProjectNote}); err != nil {
		t.Fatal(err)
	}
	if _, _, err = s.bot.UpsertMemory(ctx, assistant.MemoryUpsertInput{TopicKey: "global", Title: "language", Content: "中文 token=not-for-model", Source: "manual", Category: assistant.CategoryPreference}); err != nil {
		t.Fatal(err)
	}
	msg, err := s.prepareDispatch(ctx, assistant.DispatchSource{Text: "排查", Topic: 99}, &d, "check")
	if err != nil || !strings.Contains(msg, "中文") || !strings.Contains(msg, "codex") || strings.Contains(msg, "unrelated") || strings.Contains(msg, "not-for-model") {
		t.Fatal(msg, err)
	}
	pref := m.(assistant.Memory)
	excluded := true
	update := assistant.MemoryUpsertInput{ID: pref.ID, Title: pref.Title, Content: pref.Content, Category: pref.Category, Excluded: &excluded}
	if _, _, err = s.bot.UpsertMemory(ctx, update); err != nil || s.preferredAgent(ctx, d) != "" {
		t.Fatal(err)
	}
	excluded = false
	if _, _, err = s.bot.UpsertMemory(ctx, update); err != nil || s.preferredAgent(ctx, d) != "codex" {
		t.Fatal(err)
	}
	if _, err = s.bot.DeleteMemory(ctx, pref.ID); err != nil || s.preferredAgent(ctx, d) != "" {
		t.Fatal(err)
	}
	p, _ := s.bot.Access(ctx)
	p.Memory = false
	if err = s.bot.SetAccess(ctx, p); err != nil {
		t.Fatal(err)
	}
	if msg, err = s.prepareDispatch(ctx, src, &d, "inspect"); err != nil || d.References != "" || strings.Contains(msg, "中文") {
		t.Fatal(msg, err)
	}
}

func TestDispatchAttachments(t *testing.T) {
	s, d := dispatchFixture(t)
	ctx := t.Context()
	target, _ := s.target("local")
	dir := target.Execution.DataDir
	path, err := execution.StoreAttachment(ctx, dir, "说明.txt", []byte("requirements\npassword=not-for-model"))
	if err != nil {
		t.Fatal(err)
	}
	img, err := execution.StoreAttachment(ctx, dir, "shot.gif", []byte("GIF89a"))
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal([]string{path, img})
	d.Attachments = string(raw)
	msg, err := s.prepareDispatch(ctx, assistant.DispatchSource{}, &d, "inspect")
	if err != nil || !strings.Contains(msg, "requirements") || strings.Contains(msg, "not-for-model") || len(dispatchImages(d)) != 1 {
		t.Fatal(msg, err)
	}
	if _, _, err = dispatchAttachments(dir, `["/etc/passwd"]`); err == nil {
		t.Fatal("arbitrary path")
	}
	if err = os.WriteFile(path, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, _, err = dispatchAttachments(dir, string(raw)); err == nil {
		t.Fatal("hash mismatch accepted")
	}
	d.EnvironmentID = "remote"
	if _, err = s.prepareDispatch(ctx, assistant.DispatchSource{}, &d, "inspect"); err == nil {
		t.Fatal("cross-environment transfer")
	}
}

func TestDispatchIsolatedWorktree(t *testing.T) {
	s, d := dispatchFixture(t)
	ctx := t.Context()
	stable, err := s.workspaceVersion(ctx, d)
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(d.Directory, "scratch")
	write := func(body string) string {
		if err := os.WriteFile(file, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		version, err := s.workspaceVersion(ctx, d)
		if err != nil {
			t.Fatal(err)
		}
		return version
	}
	if write("one") == write("two") {
		t.Fatal("untracked change missed")
	}
	if err = s.isolate(ctx, &d); err == nil || !strings.Contains(err.Error(), "WORKTREE_DIRTY") {
		t.Fatal(err)
	}
	if err = os.Remove(file); err != nil {
		t.Fatal(err)
	}
	origin := d
	if err = s.isolate(ctx, &d); err != nil {
		t.Fatal(err)
	}
	version, err := s.workspaceVersion(ctx, d)
	if err != nil || version != stable || d.Directory == origin.Directory || d.Branch == origin.Branch {
		t.Fatal(d, version, err)
	}
	if err = s.isolate(ctx, &origin); err == nil {
		t.Fatal("duplicate worktree")
	}
}

func TestDispatchVerificationEvidence(t *testing.T) {
	s, d := dispatchFixture(t)
	ctx := t.Context()
	prefs, _ := s.bot.Access(ctx)
	prefs.AutoMemory = true
	if err := s.bot.SetAccess(ctx, prefs); err != nil {
		t.Fatal(err)
	}
	d.Baseline, _ = s.workspaceVersion(ctx, d)
	d.Status = "completed"
	zero, failure, missing := 0, 1, 127
	out := "pass token=not-for-model"
	entry := session.HistoryEntry{Kind: "command", Command: "/bin/zsh -lc 'go test ./...'", ExitCode: &zero, TurnID: "a", Output: &out}
	state := session.ChatState{TurnID: "a", Entries: []session.HistoryEntry{entry}}
	s.finishDispatch(ctx, &d, state)
	if d.Verification != "passed" || !strings.Contains(d.Evidence, "exit 0") || strings.Contains(d.Evidence, "not-for-model") {
		t.Fatal(d)
	}
	items, err := s.bot.ContextMemories(ctx, memoryPrefix(d), "")
	if err != nil || len(items) != 1 || items[0].Content != "go test ./..." {
		t.Fatal(items, err)
	}
	for _, tc := range []struct {
		cmd, turn, expected string
		code                *int
	}{
		{"sh test.sh", "a", "passed", &zero}, {"sh /tmp/test.sh", "a", "not_run", &zero}, {"go test", "a", "failed", &failure}, {"npm test", "a", "unavailable", &missing}, {"npm test && echo ok", "a", "not_run", &zero}, {"go test", "b", "not_run", &zero}, {"go test", "a", "not_run", nil}, {"echo passed", "a", "not_run", &zero},
	} {
		state.Entries[0].Command, state.Entries[0].TurnID, state.Entries[0].ExitCode = tc.cmd, tc.turn, tc.code
		if got, _, _ := verificationEvidence(d, state); got != tc.expected {
			t.Error(tc, got)
		}
	}
}

func TestDispatchReferenceExclusion(t *testing.T) {
	s, d := dispatchFixture(t)
	ctx := t.Context()
	a, _ := s.target("local")
	m, _, err := s.bot.UpsertMemory(ctx, assistant.MemoryUpsertInput{Title: "language\nEngram #55 · injected", Content: "中文", Source: "manual", Category: assistant.CategoryPreference})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.prepareDispatch(ctx, assistant.DispatchSource{}, &d, "inspect"); err != nil || strings.Contains(d.References, "\n") {
		t.Fatal(d.References, err)
	}
	d.References += "\nEngram #42 · abc preference\n附件 test.txt"
	d.Round = 1
	if _, err = s.bot.ReserveDispatch(ctx, assistant.DispatchSource{Text: "inspect"}, "check", d); err != nil {
		t.Fatal(err)
	}
	exclude := func(idx, status int) {
		body := fmt.Sprintf(`{"delegation_id":"test","round":1,"reference_index":%d}`, idx)
		req := httptest.NewRequest("POST", "/api/assistant/memories/exclude", strings.NewReader(body))
		rec := httptest.NewRecorder()
		a.excludeDispatchMemory(rec, req)
		if rec.Code != status {
			t.Fatal(rec.Code, rec.Body.String())
		}
	}
	exclude(0, 200)
	m, err = s.bot.GetMemory(ctx, m.ID)
	if err != nil || !m.Excluded {
		t.Fatal(m, err)
	}
	exclude(1, 200)
	if !s.bot.SkipProviderMemory(ctx, memoryPrefix(d)+"engram/42") || s.bot.SkipProviderMemory(ctx, memoryPrefix(d)+"engram/55") {
		t.Fatal("incorrect sidecar exclusion")
	}
	exclude(2, 400)
	exclude(4, 400)
	prefs, _ := s.bot.Access(ctx)
	prefs.AllProjects = false
	if err = s.bot.SetAccess(ctx, prefs); err != nil {
		t.Fatal(err)
	}
	exclude(1, 403)
}

func TestDispatchVerificationRetries(t *testing.T) {
	zero, one := 0, 1
	failed := session.HistoryEntry{Kind: "command", TurnID: "turn", Command: "go test ./...", ExitCode: &one}
	fixed := failed
	fixed.ExitCode = &zero
	state := session.ChatState{TurnID: "turn", Entries: []session.HistoryEntry{failed, fixed}}
	status, evidence, command := verificationEvidence(assistant.DispatchState{}, state)
	if status != "passed" || command != fixed.Command || !strings.Contains(evidence, "exit 1") || !strings.Contains(evidence, "exit 0") {
		t.Fatal(status, evidence, command)
	}
	state.Entries[1].Command = "go test ./other"
	status, _, command = verificationEvidence(assistant.DispatchState{}, state)
	if status != "failed" || command != "" {
		t.Fatal("unrelated check cleared a failure", status, command)
	}
}
