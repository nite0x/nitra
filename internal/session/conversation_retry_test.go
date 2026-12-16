package session

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/nite0x/nitra/internal/apitypes"
	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/model"
)

func TestRetryOnlyCurrentFailureWithOriginalScope(t *testing.T) {
	a, _, c, chat := chatFixture(t)
	startFakeChat(t, a, chat)
	retry := func(id string) int {
		code, _ := call(t, a, "POST", chat+"/retry", apitypes.RunCommandRequest{RunID: id})
		return code
	}
	if code := retry("request1"); code != 409 {
		t.Fatalf("active run retried: %d", code)
	}
	c.event("turn/completed", map[string]any{"turn": map[string]any{"id": "turn", "status": "failed", "error": map[string]string{"message": "suggested fix"}}})
	awaitChat(t, a, func(s ChatState) bool { return !s.Busy && s.Status == "failed" })
	if code := retry("stale"); code != 409 {
		t.Fatalf("stale run retried: %d", code)
	}
	if err := a.Execution.Store.SetSessionPermission("session", "full"); err != nil {
		t.Fatal(err)
	}
	if code := retry("request1"); code != 409 {
		t.Fatalf("permissions changed before retry: %d", code)
	}
	if err := a.Execution.Store.SetSessionPermission("session", ""); err != nil {
		t.Fatal(err)
	}

	original := testGit(t, c.cwd, "symbolic-ref", "--short", "HEAD")
	testGit(t, c.cwd, "switch", "-c", "different-branch")
	if code := retry("request1"); code != 409 {
		t.Fatalf("retried on another branch: %d", code)
	}
	testGit(t, c.cwd, "switch", original)

	replies := make(chan int, 2)
	for range 2 {
		go func() { replies <- retry("request1") }()
	}
	got := []int{<-replies, <-replies}
	slices.Sort(got)
	if !slices.Equal(got, []int{202, 409}) {
		t.Fatalf("duplicate retry results: %v", got)
	}
	s := awaitChat(t, a, func(s ChatState) bool { return s.Status == "running" })
	if s.ID == "" || s.ID == "request1" {
		t.Fatal("retry did not create a distinct run")
	}
	if code, _ := call(t, a, "POST", chat+"/stop", apitypes.RunCommandRequest{RunID: "request1"}); code != 409 {
		t.Fatalf("stale stop interrupted retry: %d", code)
	}
	c.event("turn/completed", map[string]any{"turn": map[string]any{"id": "turn", "status": "completed"}})
	awaitChat(t, a, func(s ChatState) bool { return !s.Busy })
	if code := retry(s.ID); code != 409 {
		t.Fatalf("completed run retried: %d", code)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	starts := 0
	for _, method := range c.methods {
		if method == "turn/start" {
			starts++
		}
	}
	raw, _ := json.Marshal(c.startParams["input"])
	if starts != 2 || !strings.Contains(string(raw), "运行测试") || strings.Contains(string(raw), "suggested fix") {
		t.Fatalf("wrong prompt or duplicate delivery: %d %s", starts, raw)
	}
}

func TestRetryRejectsReboundDirectoryAndPartialPrompt(t *testing.T) {
	run := ChatRun{cwd: "/work", state: ChatState{Status: "failed"}}
	plan := model.LaunchPlan{Cwd: run.cwd, ManagedBindings: true, Bindings: []model.SessionProjectBinding{
		{Directory: run.cwd, Role: "primary", Access: "read"},
	}}
	run.rememberPrompt(plan, "original", []string{"image"})
	if run.canRetryLocked() {
		t.Fatal("offered incomplete retry")
	}
	run.rememberPrompt(plan, "original", nil)
	if !run.canRetryLocked() || !run.matchesRetryPlan(t.Context(), plan) {
		t.Fatal("unchanged retry was blocked")
	}
	plan.Bindings[0].Access = "write"
	if run.matchesRetryPlan(t.Context(), plan) {
		t.Fatal("retry expanded directory grant")
	}
}

func TestRunQuestionPreconditionAndSharedReceipt(t *testing.T) {
	a, _, c, chat := chatFixture(t)
	client := &asyncAnswerClient{fakeLiveClient: c}
	a.openLive = func(context.Context) (codex.LiveClient, error) { return client, nil }
	startFakeChat(t, a, chat)
	s := emitAsyncQuestion(t, a, c)
	body := asyncAnswer()
	body["run_id"] = "previous"
	if code, _ := call(t, a, "POST", chat+"/question", body); code != 409 {
		t.Fatalf("stale answer got %d", code)
	}
	body["run_id"] = s.ID
	body["turn_id"] = "previous"
	if code, _ := call(t, a, "POST", chat+"/question", body); code != 409 {
		t.Fatalf("stale native turn got %d", code)
	}
	body["turn_id"] = s.TurnID
	for _, payload := range []any{body, asyncAnswer()} {
		if code, raw := call(t, a, "POST", chat+"/question", payload); code != 200 {
			t.Fatalf("answer %d: %s", code, raw)
		}
	}
	if len(client.steers) != 1 {
		t.Fatalf("duplicate answer: %d", len(client.steers))
	}
	c.event("turn/completed", map[string]any{"turn": map[string]any{"id": "turn", "status": "completed"}})
	awaitChat(t, a, func(s ChatState) bool { return !s.Busy })
}

type firstReplyFailure struct {
	*fakeLiveClient
	fail bool
}

func (c *firstReplyFailure) Reply(id json.RawMessage, result any) error {
	if c.fail {
		c.fail = false
		return errors.New("connection lost")
	}
	return c.fakeLiveClient.Reply(id, result)
}

func TestRunApprovalUnconfirmedKeepsOnlyOriginalChoice(t *testing.T) {
	a, _, c, chat := chatFixture(t)
	client := &firstReplyFailure{fakeLiveClient: c, fail: true}
	a.openLive = func(context.Context) (codex.LiveClient, error) { return client, nil }
	startFakeChat(t, a, chat)
	c.request("item/commandExecution/requestApproval", 1, map[string]any{"command": "check", "availableDecisions": []string{"accept", "decline"}})
	s := awaitChat(t, a, func(s ChatState) bool { return len(s.Approvals) == 1 })
	input := apitypes.RunApprovalRequest{RunID: s.ID, ApprovalID: s.Approvals[0].ID, Decision: "acceptForSession"}
	if code, _ := call(t, a, "POST", chat+"/approval", input); code != 400 {
		t.Fatalf("unoffered grant returned %d", code)
	}
	input.Decision = "accept"
	for _, want := range []int{503, 200, 409} {
		if code, raw := call(t, a, "POST", chat+"/approval", input); code != want {
			t.Fatalf("approval %d: %s, want %d", code, raw, want)
		}
	}
	c.event("turn/completed", map[string]any{"turn": map[string]any{"id": "turn", "status": "completed"}})
	awaitChat(t, a, func(s ChatState) bool { return !s.Busy })
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.replies) != 1 || c.replies[0] != `1:{"decision":"accept"}` {
		t.Fatal(c.replies)
	}
}
