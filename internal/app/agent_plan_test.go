package app

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/session"
)

func planStep(id, stage, path string, deps ...string) stepInput {
	return stepInput{ID: id, Title: id, Instruction: id, Stage: stage, Agent: "codex", Project: "probe", Environment: "local", Worktree: path, Depends: deps}
}
func TestPlanBoundaries(t *testing.T) {
	if !explicitEdit("请让 Codex 修复 sample.txt，再只读审查") || explicitEdit("只读，修复一下") || explicitEdit("不要修复，只读审查") {
		t.Fatal("mixed permission scopes")
	}
	src := assistant.DispatchSource{ID: 1, Text: "看一下"}
	a := planStep("a", "investigate", "/a", "b")
	b := planStep("b", "investigate", "/b", "a")
	for _, steps := range [][]stepInput{{a, b}, {a}, {a, a}, {planStep("c", "edit", "/a")}, make([]stepInput, 9)} {
		if validatePlan(planInput{Title: "test", Steps: steps}, src) == nil {
			t.Fatal(steps)
		}
	}
	root := t.TempDir()
	alias := filepath.Join(t.TempDir(), "alias")
	if err := os.Symlink(root, alias); err != nil {
		t.Fatal(err)
	}
	sub := filepath.Join(root, "child")
	if err := os.Mkdir(sub, 0700); err != nil {
		t.Fatal(err)
	}
	x := assistant.DispatchState{EnvironmentID: "local", Directory: alias, Mode: "edit"}
	y := assistant.DispatchState{EnvironmentID: "local", Directory: sub, Mode: "investigate"}
	if !conflicts(x, y) {
		t.Fatal("alias")
	}
	x.Mode = "investigate"
	if conflicts(x, y) {
		t.Fatal("concurrent reads")
	}
}
func readGroup(t *testing.T, s *delegationService) *agentGroup {
	t.Helper()
	rows, err := s.bot.Groups(t.Context(), 0, "", "")
	if err != nil || len(rows) != 1 {
		t.Fatal(err, len(rows))
	}
	g, err := decodeGroup(rows[0])
	if err != nil {
		t.Fatal(err)
	}
	return g
}
func TestPlanRepairAndReplay(t *testing.T) {
	a := testApp(t)
	s := a.delegations
	f := &simulatedDelegation{App: a}
	s.runtime = f
	dir := repo(t, "repair", "main")
	s.observe = func(ctx context.Context, r assistant.DispatchRound, emit func(session.ChatState) error) error {
		state := session.ChatState{ID: r.Request, TurnID: r.Request, Status: "completed"}
		switch r.State.Stage {
		case "edit":
			if err := os.WriteFile(filepath.Join(dir, "change"), []byte(r.Request), 0600); err != nil {
				t.Error(err)
			}
		case "verify":
			code := 0
			if f.continued.Load() == 0 {
				code = 1
			}
			state.Entries = []session.HistoryEntry{{Kind: "command", Command: "go test ./...", ExitCode: &code, TurnID: r.Request}}
		case "review":
			state.Entries = []session.HistoryEntry{{Kind: "assistant", Text: "NITRA_REVIEW: FIX defect"}}
		}
		return emit(state)
	}
	reply := dispatchReply(t, a, "修复一下，测试失败自动修复")
	raw, _ := json.Marshal(planInput{Title: "repair", AutoRepair: true, Steps: []stepInput{planStep("fix", "edit", dir), planStep("test", "verify", "", "fix"), planStep("check", "review", "", "test")}})
	var requests sync.WaitGroup
	for range 6 {
		requests.Go(func() {
			if _, err := s.call(t.Context(), reply, "", "agent_plan", raw); err != nil {
				t.Error(err)
			}
		})
	}
	requests.Wait()
	s.wg.Wait()
	g := readGroup(t, s)
	if !g.Repaired || g.step("check").Status != "review_required" || f.continued.Load() != 1 || f.created.Load() != 4 || g.step("test").Dispatch.Verification != "passed" {
		t.Fatalf("%s %d %d", g.Record.State, f.created.Load(), f.continued.Load())
	}
	if err := s.restoreGroups(); err != nil {
		t.Fatal(err)
	}
	s.wg.Wait()
	if f.continued.Load() != 1 {
		t.Fatal("replayed repair")
	}
}
func TestPlanQueueRevocation(t *testing.T) {
	a := testApp(t)
	s := a.delegations
	f := &simulatedDelegation{App: a}
	s.runtime = f
	entered := make(chan struct{}, 3)
	release := make(chan struct{})
	s.observe = func(ctx context.Context, r assistant.DispatchRound, emit func(session.ChatState) error) error {
		entered <- struct{}{}
		select {
		case <-release:
		case <-ctx.Done():
			return ctx.Err()
		}
		return emit(session.ChatState{ID: r.Request, Status: "completed"})
	}
	other := planStep("other", "investigate", "/b")
	other.Project = "other"
	raw, _ := json.Marshal(planInput{Title: "queue", Steps: []stepInput{planStep("first", "edit", "/a"), planStep("second", "edit", "/a"), other}})
	if _, err := s.call(t.Context(), dispatchReply(t, a, "修改"), "", "agent_plan", raw); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		select {
		case <-entered:
		case <-time.After(5 * time.Second):
			t.Fatal("no parallelism")
		}
	}
	if err := s.bot.SetAccess(t.Context(), assistant.AccessPolicy{History: true, AllProjects: true}); err != nil {
		t.Fatal(err)
	}
	close(release)
	s.wg.Wait()
	if f.created.Load() != 2 || readGroup(t, s).view().Status != "partial" {
		t.Fatal("queued permission not checked")
	}
}
func TestPlanRestoreAndCancel(t *testing.T) {
	a := testApp(t)
	s := a.delegations
	f := &simulatedDelegation{App: a}
	s.runtime = f
	reply := dispatchReply(t, a, "停止整组")
	src, err := s.bot.DispatchOrigin(t.Context(), reply)
	if err != nil {
		t.Fatal(err)
	}
	g := &agentGroup{Title: "recover", Record: assistant.GroupRecord{ID: "demo", Operation: "test", Origin: src}, Steps: []*groupStep{{stepInput: planStep("a", "investigate", "/a"), Status: "starting", Attempt: 1}, {stepInput: planStep("b", "investigate", "/a", "a"), Status: "queued", Attempt: 1}}}
	if err := s.persist(g); err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	s.leases["hold"] = assistant.DispatchState{Directory: "/a", EnvironmentID: "local", Mode: "edit"}
	s.mu.Unlock()
	if err := s.restoreGroups(); err != nil {
		t.Fatal(err)
	}
	if _, err := s.control(t.Context(), src, controlInput{Group: "demo", Action: "stop"}); err != nil {
		t.Fatal(err)
	}
	s.wg.Wait()
	if err := s.restoreGroups(); err != nil {
		t.Fatal(err)
	}
	s.wg.Wait()
	if f.created.Load() != 0 || readGroup(t, s).view().Status != "stopped" {
		t.Fatal("canceled group restarted")
	}
}

func TestPlanRestartDeletedSourceAndUnread(t *testing.T) {
	a := testApp(t)
	ctx := t.Context()
	root := a.Execution.DataDir
	src, err := a.Assistant.DispatchOrigin(ctx, dispatchReply(t, a, "check"))
	if err != nil {
		t.Fatal(err)
	}
	g := &agentGroup{Title: "restart", Record: assistant.GroupRecord{ID: "restart", Operation: "restart", Origin: src}, Steps: []*groupStep{{stepInput: planStep("a", "investigate", "/a"), Status: "starting", Attempt: 1}}}
	if err := a.delegations.persist(g); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Assistant.MarkRead(ctx, 0); err != nil {
		t.Fatal(err)
	}
	a.Close()
	b, err := openApp(root, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer b.Close()
	s := b.delegations
	f := &simulatedDelegation{App: b}
	s.runtime = f
	s.observe = func(ctx context.Context, r assistant.DispatchRound, emit func(session.ChatState) error) error {
		return emit(session.ChatState{ID: r.Request, Status: "completed"})
	}
	for range 2 {
		if err := s.restoreGroups(); err != nil {
			t.Fatal(err)
		}
		s.wg.Wait()
	}
	if f.created.Load() != 1 || readGroup(t, s).view().Status != "completed" {
		t.Fatal("duplicate or lost execution")
	}
	profile, err := s.bot.GetProfile(ctx)
	if err != nil || profile.UnreadCount != 1 {
		t.Fatal("completion unread", profile.UnreadCount, err)
	}
	rows, err := s.bot.Dispatches(ctx, 0, "", 0, "")
	if err != nil || len(rows) != 1 {
		t.Fatal(rows, err)
	}
	if _, err := s.bot.Store.DB.ExecContext(ctx, "DELETE FROM yolu_assistant_timeline WHERE id=?", src.ID); err != nil {
		t.Fatal(err)
	}
	s.save(rows[0], true)
	items, _, err := s.bot.ListTimeline(ctx, 0, 20)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range items {
		if item.Kind == assistant.KindDispatchCard {
			t.Fatal("orphan after deletion")
		}
	}
}

func TestPlanControlDedup(t *testing.T) {
	a := testApp(t)
	s := a.delegations
	f := &simulatedDelegation{App: a}
	s.runtime = f
	s.observe = func(ctx context.Context, r assistant.DispatchRound, emit func(session.ChatState) error) error {
		return emit(session.ChatState{ID: r.Request, Status: "failed"})
	}
	raw, _ := json.Marshal(planInput{Title: "retry", Steps: []stepInput{planStep("a", "investigate", "/probe")}})
	if _, err := s.call(t.Context(), 0, "submit", "agent_plan", raw); err != nil {
		t.Fatal(err)
	}
	s.wg.Wait()
	g := readGroup(t, s)
	first := *g.step("a").Dispatch
	raw, _ = json.Marshal(controlInput{Group: g.Record.ID, Action: "retry", Step: "a"})
	for range 2 {
		if _, err := s.call(t.Context(), 0, "retry-once", "agent_control", raw); err != nil {
			t.Fatal(err)
		}
		s.wg.Wait()
	}
	first.Status = "completed"
	s.groupEvent(assistant.DispatchRound{State: first}, true)
	if f.created.Load() != 2 || readGroup(t, s).step("a").Status != "failed" {
		t.Fatal("late delivery or duplicate retry")
	}
}

type interruptedDiscovery struct {
	*simulatedDelegation
	attempts int
	failure  error
}

func (f *interruptedDiscovery) ResolveDelegation(context.Context, *assistant.DispatchState, string) error {
	f.attempts++
	return f.failure
}
func TestPlanTransientDiscoveryOnly(t *testing.T) {
	s := testApp(t).delegations
	for _, tc := range []struct {
		cause    error
		attempts int
	}{{syscall.ECONNRESET, 3}, {errBotScope, 1}} {
		f := &interruptedDiscovery{failure: tc.cause}
		s.runtime = f
		if err := s.resolveAgent(t.Context(), &assistant.DispatchState{}, "investigate"); err != tc.cause || f.attempts != tc.attempts {
			t.Fatal(f.attempts, err)
		}
	}
}

func TestPlanVerificationEnvironment(t *testing.T) {
	code := 1
	text := "xcode-select: error: No developer tools were found"
	state := session.ChatState{TurnID: "turn", Entries: []session.HistoryEntry{{Kind: "command", Command: "make test", ExitCode: &code, Output: &text, TurnID: "turn"}}}
	status, _, _ := verificationEvidence(assistant.DispatchState{}, state)
	if status != "unavailable" {
		t.Fatal(status)
	}
}

func TestPlanIndependentReviewerAndChangedVersion(t *testing.T) {
	for _, tc := range []struct{ verdict, version, want string }{
		{"No findings.\n`NITRA_REVIEW: PASS`", "same", "completed"},
		{"NITRA_REVIEW: PASS", "different", "review_required"},
		{"Probably fine", "same", "review_required"},
		{"NITRA_REVIEW: FIX scope mismatch", "same", "review_required"},
	} {
		v := &groupStep{stepInput: planStep("review", "review", "/repo")}
		g := agentGroup{Steps: []*groupStep{v}}
		g.result(v, assistant.DispatchState{Status: "completed", Summary: tc.verdict, Baseline: "same", EndVersion: tc.version})
		if v.Status != tc.want || g.Repaired {
			t.Fatal(tc, v.Status)
		}
	}
}
