package session

import (
	"testing"

	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/model"
)

func TestDelegationReadOnlyThenEditOnSameThread(t *testing.T) {
	a, q, c, _ := chatFixture(t)
	if code, raw := call(t, a, "PUT", "/api/settings/conversation-defaults", conversationPreferences{Permission: "full"}); code != 200 {
		t.Fatal(code, raw)
	}
	tree, err := execution.ReadGitState(t.Context(), q.Path)
	if err != nil {
		t.Fatal(err)
	}
	scope := DelegationScope{Branch: tree.Branch, Provider: model.ProviderCodex, ProjectID: q.ProjectID, Directory: q.Path, Access: "read"}
	created, err := a.CreateSession(WithDelegation(t.Context(), scope), CreateSessionInput{
		Project: q.ProjectID, Cwd: q.Path, Provider: model.ProviderCodex, Access: "read", RequestID: "bot-first", Text: "investigate",
	})
	if err != nil {
		t.Fatal(err)
	}
	awaitChat(t, a, func(s ChatState) bool { return s.Status == "running" })
	c.mu.Lock()
	create, turn := c.threadParams["thread/start"], c.startParams
	c.mu.Unlock()
	if create["approvalPolicy"] != "never" || turn["approvalPolicy"] != "never" || turn["permissions"] != create["permissions"] {
		t.Fatal("investigation did not enforce read-only profile", create, turn)
	}
	if bindings := getBindings(t, a, created.SessionID); len(bindings) != 1 || bindings[0].Access != "read" {
		t.Fatal(bindings)
	}
	if code, raw := call(t, a, "PUT", "/api/settings/conversation-defaults", conversationPreferences{Permission: "auto"}); code != 200 {
		t.Fatal(code, raw)
	}
	scope.Access, scope.PreviousAccess = "write", "read"
	input := StartTurnInput{Text: "fix it", RequestID: "bot-second"}
	if _, _, err := a.StartTurn(WithDelegation(t.Context(), scope), created.SessionID, input); err == nil {
		t.Fatal("busy conversation accepted")
	}
	finishFakeTurn(t, a, c)
	if _, _, err := a.StartTurn(WithDelegation(t.Context(), scope), created.SessionID, input); err != nil {
		t.Fatal(err)
	}
	awaitChat(t, a, func(s ChatState) bool { return s.Status == "running" && s.ID == "bot-second" })
	c.mu.Lock()
	resume, turn := c.threadParams["thread/resume"], c.startParams
	c.mu.Unlock()
	if resume["permissions"] == create["permissions"] || turn["permissions"] != resume["permissions"] || turn["approvalPolicy"] != "on-request" || turn["approvalsReviewer"] != "auto_review" {
		t.Fatal("edit lost approval or directory profile", resume, turn)
	}
	finishFakeTurn(t, a, c)
	bindings := getBindings(t, a, created.SessionID)
	if len(bindings) != 1 || bindings[0].Access != "write" {
		t.Fatal(bindings)
	}
	b := bindings[0].SessionProjectBinding
	b.Access = "read"
	if _, err := a.Execution.Store.BindSessionDirectory(b); err != nil {
		t.Fatal(err)
	}
	scope.PreviousAccess = "write"
	input.RequestID = "bot-third"
	if _, _, err := a.StartTurn(WithDelegation(t.Context(), scope), created.SessionID, input); err == nil {
		t.Fatal("overrode manual permission reduction")
	}
}

func TestAutomaticDispatchClaimsAndRunningDirectoryConflicts(t *testing.T) {
	a, q, c, _ := chatFixture(t)
	ctx := WithDelegation(t.Context(), DelegationScope{Automatic: true, Access: model.SessionBindingWrite})
	plan := model.LaunchPlan{Cwd: q.Path}
	release, err := a.reserveTurnDirectories(ctx, plan)
	if err != nil {
		t.Fatal(err)
	}
	if other, err := a.reserveTurnDirectories(t.Context(), plan); err == nil {
		other()
		t.Fatal("ordinary start raced automatic admission")
	}
	release()
	if _, err := a.CreateSession(t.Context(), CreateSessionInput{Project: q.ProjectID, Cwd: q.Path, RequestID: "existing", Text: "edit"}); err != nil {
		t.Fatal(err)
	}
	awaitChat(t, a, func(s ChatState) bool { return s.Status == "running" })
	if other, err := a.reserveTurnDirectories(ctx, plan); err == nil {
		other()
		t.Fatal("automatic task admitted while another agent was running")
	}
	ordinary, err := a.reserveTurnDirectories(t.Context(), plan)
	if err != nil {
		t.Fatal(err)
	}
	ordinary()
	finishFakeTurn(t, a, c)
	release, err = a.reserveTurnDirectories(ctx, plan)
	if err != nil {
		t.Fatal(err)
	}
	release()
}
