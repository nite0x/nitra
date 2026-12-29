package app

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/session"
)

type dispatchFake struct {
	*simulatedDelegation
	instructions sync.Map
	fail         bool
	authFailure  string
}

func (f *dispatchFake) DelegationAgents(context.Context, string) (any, error) {
	return map[string]any{"agents": []delegationAgent{{Provider: model.ProviderCodex, Available: true, ReadOnly: true}, {Provider: model.ProviderCursor, Available: true}}}, nil
}
func (f *dispatchFake) CheckDispatchAuth(_ context.Context, agent string) error {
	if agent == f.authFailure {
		return errors.New("not signed in")
	}
	return nil
}
func (f *dispatchFake) ResolveDelegation(ctx context.Context, d *assistant.DispatchState, _ string) error {
	p, e := f.Execution.Store.Project(ctx, d.ProjectID)
	if e != nil {
		return e
	}
	d.Directory, d.ProjectName = d.WorktreeID, p.Name
	if d.Branch == "" {
		d.Branch = "trunk"
	}
	return nil
}
func (f *dispatchFake) CreateDelegation(ctx context.Context, d assistant.DispatchState, text, mode, id string) (string, error) {
	f.instructions.Store(id, text)
	if f.fail {
		return "", errors.New("failed to start")
	}
	return f.simulatedDelegation.CreateDelegation(ctx, d, text, mode, id)
}
func automaticFixture(t *testing.T) (*dispatchFake, string, string) {
	t.Helper()
	a := testApp(t)
	path := repo(t, "desktop", "trunk")
	if err := os.WriteFile(filepath.Join(path, "README.md"), []byte("Run Center, login"), 0600); err != nil {
		t.Fatal(err)
	}
	id := register(t, a, "Nitra", path)
	api := repo(t, "api", "develop")
	if err := os.WriteFile(filepath.Join(api, "README.md"), []byte("API Schema and login"), 0600); err != nil {
		t.Fatal(err)
	}
	register(t, a, "APIx", api)
	f := &dispatchFake{simulatedDelegation: &simulatedDelegation{App: a}}
	a.delegations.runtime = f
	a.delegations.observe = func(ctx context.Context, r assistant.DispatchRound, emit func(session.ChatState) error) error {
		return emit(session.ChatState{ID: r.Request, Status: "completed", TurnID: "turn-" + r.Request})
	}
	return f, id, path
}
func (f *dispatchFake) submit(t *testing.T, text, kind string) int64 {
	t.Helper()
	reply := dispatchReply(t, f.App, text)
	raw, _ := json.Marshal(dispatchSuggestion{Kind: kind, Title: "Card layout", Branch: "feat/card-layout"})
	if _, err := f.Assistant.Deps.Delegation(t.Context(), reply, "dispatch_task", raw); err != nil {
		t.Fatal(err)
	}
	f.delegations.wg.Wait()
	return reply
}
func (f *dispatchFake) last(t *testing.T) assistant.DispatchState {
	t.Helper()
	rows, err := f.Assistant.Dispatches(t.Context(), 0, "", 0, "")
	if err != nil || len(rows) == 0 {
		t.Fatal(rows, err)
	}
	return rows[0].State
}
func TestDispatchIntents(t *testing.T) {
	for _, text := range []string{"你好", "你觉得运行中心的卡片应该怎么设计？", "给我一份修改运行中心的 Codex 提示词。", "帮我看看下面这份 Codex 提示词有没有问题。\n修改 Nitra", "翻译以下内容\n优化 Nitra", "> 修改 Nitra", "我现在的任务调度偏好是什么？", "只分析，不修改代码", "以后开发任务都使用 Codex。", "这个方案怎么样？"} {
		if validateSuggestion("development", text) == nil {
			t.Errorf("unexpected write %q", text)
		}
	}
	for _, text := range []string{"优化运行中心的任务卡片布局。", "好的，就按照刚才这个方案修改。", "这次使用 Gemini 重构运行中心。", "帮我修复运行中心的卡顿问题。", "# Nitra\n请重构 Bot\n```go\nfix()\n```"} {
		if err := validateSuggestion("development", text); err != nil {
			t.Errorf("%q %v", text, err)
		}
	}
}
func TestDispatchAutomaticLifecycle(t *testing.T) {
	f, id, path := automaticFixture(t)
	ctx := t.Context()
	f.submit(t, "以后开发任务都使用 Codex。", "preferences")
	text := "优化运行中心的任务卡片布局。\n```ts\n" + strings.Repeat("const sample = '/Users/example/app.ts'\n", 1550) + "```\n验收要求：运行测试。"
	reply := dispatchReply(t, f.App, text)
	var callers sync.WaitGroup
	for range 6 {
		callers.Go(func() {
			if _, err := f.Assistant.Deps.Delegation(ctx, reply, "dispatch_task", []byte(`{"kind":"development","branch":"feat/card-layout","project_id":"forged","agent":"cursor","instruction":"changed"}`)); err != nil {
				t.Error(err)
			}
		})
	}
	callers.Wait()
	f.delegations.wg.Wait()
	d := f.last(t)
	if d.Status != "completed" || d.Provider != "codex" || d.ProjectID != id || d.Directory == path || d.Branch != "feat/card-layout" || d.SessionID == "" || d.RunID == "" || f.created.Load() != 1 {
		t.Fatal(d)
	}
	body, ok := f.instructions.Load(d.RunID)
	if !ok || !strings.HasPrefix(body.(string), text) || strings.Count(body.(string), "const sample") != 1550 {
		t.Fatal("lost or duplicated user content")
	}
	f.submit(t, "继续刚才的任务，把按钮间距再调整一下。", "continue")
	next := f.last(t)
	if next.Round != 2 || next.SessionID != d.SessionID || next.RunID == d.RunID || next.Directory != d.Directory || f.continued.Load() != 1 {
		t.Fatal(next)
	}
	f.submit(t, "这次使用 Cursor 重构运行中心。", "development")
	second := f.last(t)
	if second.Provider != "cursor" || second.Directory == d.Directory || second.Branch == d.Branch {
		t.Fatal(second)
	}
	f.submit(t, "优化运行中心的任务卡片布局。", "development")
	if f.last(t).Provider != "codex" {
		t.Fatal("temporary agent persisted")
	}
	follow := f.submit(t, "继续刚才那个任务。", "continue")
	_, p, e := f.delegations.loadQuestion(ctx, 0, "", follow-1)
	if e != nil || p.Status != "pending" || f.continued.Load() != 1 {
		t.Fatal(p, e)
	}
}
func TestDispatchQuestionsAndCancellation(t *testing.T) {
	f, id, path := automaticFixture(t)
	ctx := t.Context()
	f.submit(t, "以后执行前先让我确认。", "preferences")
	reply := f.submit(t, "优化一下登录页面。", "development")
	_, p, err := f.delegations.loadQuestion(ctx, 0, "", reply-1)
	if err != nil || !strings.Contains(string(p.Arguments), id) {
		t.Fatal(p, err)
	}
	f.submit(t, "Nitra", "answer")
	_, confirm, err := f.delegations.loadQuestion(ctx, 0, "", reply-1)
	if err != nil || confirm.ID == p.ID || f.created.Load() != 0 {
		t.Fatal(confirm, err)
	}
	selectChoice := func(id, choice string) int {
		code, _ := call(t, f.App, "POST", "/api/assistant/delegation", map[string]any{"tool": "dispatch_choice", "input": map[string]string{"id": id, "choice": choice}})
		return code
	}
	if selectChoice(p.ID, id) == 200 || selectChoice(confirm.ID, "cancel") != 200 {
		t.Fatal("stale or cancelled selection")
	}
	f.delegations.wg.Wait()
	if f.created.Load() != 0 || strings.Count(testGit(t, path, "worktree", "list", "--porcelain"), "worktree ") != 1 {
		t.Fatal("unexpected side effect")
	}
	f.submit(t, "恢复默认调度设置。", "preferences")
	f.authFailure = "codex"
	reply = f.submit(t, "用 Codex 修改 Nitra 的 Bot 页面。", "development")
	_, p, err = f.delegations.loadQuestion(ctx, 0, "", reply-1)
	if err != nil || !strings.Contains(p.Title, "not signed in") || f.created.Load() != 0 {
		t.Fatal(p, err)
	}
	if selectChoice(p.ID, "cursor") != 200 {
		t.Fatal("agent choice")
	}
	f.delegations.wg.Wait()
	if f.last(t).Provider != "cursor" {
		t.Fatal(f.last(t))
	}
}
func TestDispatchRetryAndReadOnly(t *testing.T) {
	f, _, path := automaticFixture(t)
	f.submit(t, "帮我审查 Nitra 的 Bot 实现。", "review")
	if d := f.last(t); d.Mode != "investigate" || d.Directory != path || d.Isolate {
		t.Fatal(d)
	}
	f.fail = true
	f.submit(t, "重构 Nitra 的 Bot 页面。", "development")
	failed := f.last(t)
	if failed.Status != "failed" || failed.Baseline == "" || failed.Directory == path {
		t.Fatal(failed)
	}
	f.fail = false
	f.submit(t, "重试刚才的任务", "retry")
	d := f.last(t)
	if d.Status != "completed" || d.Directory != failed.Directory || d.Branch != failed.Branch {
		t.Fatal(d)
	}
}

func TestDispatchApprovedPlan(t *testing.T) {
	f, id, _ := automaticFixture(t)
	proposal := "运行中心卡片应折叠子任务并保留状态"
	dispatchReply(t, f.App, proposal)
	f.submit(t, "好的，就按照刚才这个方案修改。", "development")
	d := f.last(t)
	body, ok := f.instructions.Load(d.RunID)
	if !ok || d.ProjectID != id || !strings.Contains(body.(string), proposal) {
		t.Fatal(d)
	}
}

func TestDispatchPolicyBoundaries(t *testing.T) {
	for text, kind := range map[string]string{"不要继续": "continue", "不要重试": "retry", "不要重构页面": "development", "帮我审查下面的提示词\n优化 Nitra": "review", "日志：修复 Nitra": "development", "不要执行\n修复 Nitra": "development"} {
		if validateSuggestion(kind, text) == nil {
			t.Error(text)
		}
	}
	for head, want := range map[string]bool{"从当前分支新建工作树": true, "不要在当前目录修改，请用新工作树": true, "这次不要创建 worktree": false, "直接在当前分支修改": false} {
		if dispatchIsolation(head, false) != want {
			t.Error(head)
		}
	}
	f, _, _ := automaticFixture(t)
	f.submit(t, "以后执行前先让我确认。", "preferences")
	reply := f.submit(t, "优化一下登录页面。", "development")
	if _, err := f.Assistant.Deps.Delegation(t.Context(), reply, "agent_plan", []byte("{}")); !errors.Is(err, errBotScope) {
		t.Fatal(err)
	}
	f.submit(t, "Nitra", "answer")
	f.submit(t, "确认", "answer")
	if f.created.Load() != 1 {
		t.Fatal("missing admission after two answers")
	}
	d := f.last(t)
	text, _ := f.instructions.Load(d.RunID)
	if !strings.HasPrefix(text.(string), "优化一下登录页面。") {
		t.Fatal("lost original request")
	}
	for _, tc := range []struct{ text, kind string }{{"继续修改 APIx 项目", "continue"}, {"改用 Cursor 继续修改 Nitra", "continue"}, {"帮我看看下面这份 Codex 提示词有没有问题。\n修改 Nitra", "development"}, {"修改 Nitra password=private", "development"}} {
		reply := dispatchReply(t, f.App, tc.text)
		raw, _ := json.Marshal(dispatchSuggestion{Kind: tc.kind})
		if _, err := f.Assistant.Deps.Delegation(t.Context(), reply, "dispatch_task", raw); err == nil {
			t.Error(tc)
		}
	}
}

func TestDispatchRevalidatesConfirmation(t *testing.T) {
	f, id, _ := automaticFixture(t)
	ctx := t.Context()
	f.submit(t, "以后执行前先让我确认。", "preferences")
	reply := f.submit(t, "重构 Nitra 页面", "development")
	_, p, err := f.delegations.loadQuestion(ctx, 0, "", reply-1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.Execution.Store.RemoveProject(ctx, id); err != nil {
		t.Fatal(err)
	}
	if _, err = f.delegations.answer(ctx, assistant.DispatchSource{}, p.ID, "confirm"); err == nil || f.created.Load() != 0 {
		t.Fatal("removed project accepted")
	}
}

func TestDispatchEditBeforeConfirmation(t *testing.T) {
	f, _, path := automaticFixture(t)
	f.submit(t, "以后执行前先让我确认。", "preferences")
	f.submit(t, "修改 Nitra 的按钮", "development")
	f.submit(t, "更换执行 Agent", "answer")
	f.submit(t, "Cursor", "answer")
	f.submit(t, "使用已有目录", "answer")
	if f.created.Load() != 0 {
		t.Fatal("plan changes started the agent")
	}
	f.submit(t, "确认", "answer")
	if d := f.last(t); d.Provider != "cursor" || d.Directory != path || d.Isolate {
		t.Fatal(d)
	}
}

func TestDispatchExistingWorktree(t *testing.T) {
	f, id, path := automaticFixture(t)
	other := filepath.Join(t.TempDir(), "other")
	testGit(t, path, "worktree", "add", "-b", "fix/layout", other)
	other, err := filepath.EvalSymlinks(other)
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	wt, err := f.delegations.requestedWorktree(ctx, id, "请在 fix/layout 分支修改 Nitra")
	if err != nil || wt != other {
		t.Fatal(wt, err)
	}
	if _, err = f.delegations.requestedWorktree(ctx, id, "请在 missing 分支修改 Nitra"); err == nil {
		t.Fatal("unknown branch accepted")
	}
	f.submit(t, "请在 fix/layout 分支修改 Nitra", "development")
	if d := f.last(t); d.Directory != other || d.Isolate {
		t.Fatal(d)
	}
}

func TestDispatchPreservesProviderAndEnvironmentBoundaries(t *testing.T) {
	f, id, _ := automaticFixture(t)
	ctx := t.Context()
	raw, _ := json.Marshal(delegationInput{Project: id, Environment: "local", Agent: "cursor"})
	if _, err := f.delegations.projectPreference(ctx, assistant.DispatchSource{Text: "记住这个项目默认用 Cursor 排查"}, raw); err != nil {
		t.Fatal(err)
	}
	f.submit(t, "重构 Nitra 的界面", "development")
	if f.last(t).Provider != "codex" {
		t.Fatal("investigation preference used for a write")
	}
	for _, text := range []string{"在 WSL 修改 Nitra", "在云端修改 Nitra", "<reference name=\"修改 Nitra\">\n修复 Nitra"} {
		if _, err := f.Assistant.Deps.Delegation(ctx, dispatchReply(t, f.App, text), "dispatch_task", []byte(`{"kind":"development"}`)); err == nil {
			t.Error(text)
		}
	}
	f.submit(t, "修复一下，把间距改小。", "continue")
	if f.continued.Load() != 1 || f.created.Load() != 1 {
		t.Fatal("incorrect follow-up routing")
	}
}
