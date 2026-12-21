package app

import (
	"bytes"
	"encoding/json"
	"testing"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/model"
)

func TestBotAccessScopeAndRevocation(t *testing.T) {
	a := testApp(t)
	ctx := t.Context()
	id := register(t, a, "First", repo(t, "first", "main"))
	hidden := register(t, a, "Second", repo(t, "second", "main"))
	p := assistant.AccessPolicy{Projects: []string{"local/" + id}, Once: []string{"local/" + hidden}, Bound: "local/" + id, History: true, Delegate: true}
	if code, body := call(t, a, "PUT", "/api/assistant/access", p); code != 200 {
		t.Fatalf("%d %s", code, body)
	}
	listed, err := a.Assistant.Deps.ListProjects(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(listed)
	if bytes.Contains(raw, []byte(hidden)) || !bytes.Contains(raw, []byte(id)) {
		t.Fatalf("unexpected list %s", raw)
	}
	if _, err := a.Assistant.Deps.GetProject(ctx, hidden, "local", false); err == nil {
		t.Fatal("hidden project returned")
	}
	src := assistant.DispatchSource{ID: dispatchReply(t, a, "check") - 1}
	if _, err := a.Execution.Store.DB.Exec("UPDATE assistant_once SET source=?", src.ID); err != nil {
		t.Fatal(err)
	}
	d := assistant.DispatchState{EnvironmentID: "local", ProjectID: hidden, Mode: "investigate"}
	if err := a.delegations.authorize(ctx, src, d); err != nil {
		t.Fatal(err)
	}
	if err := a.delegations.authorize(ctx, assistant.DispatchSource{ID: src.ID + 1}, d); err == nil {
		t.Fatal("grant reused by unrelated request")
	}
	d.Mode = "edit"
	if err := a.delegations.authorize(ctx, src, d); err == nil {
		t.Fatal("write escalation")
	}
	d.Mode = "investigate"
	p.Once = nil
	if err := a.Assistant.SetAccess(ctx, p); err != nil {
		t.Fatal(err)
	}
	if err := a.delegations.authorize(ctx, src, d); err == nil {
		t.Fatal("grant survived revocation")
	}
	blocked := src
	blocked.Text = "让 Codex 看一下 Second 项目"
	if err := a.delegations.resolveTarget(ctx, blocked, &delegationInput{}); err != errBotScope {
		t.Fatal("denied project silently fell back to bound project", err)
	}
	in := delegationInput{}
	if err := a.delegations.resolveTarget(ctx, src, &in); err != nil || in.Project != id || in.Worktree == "" {
		t.Fatal(in, err)
	}
}

func TestBotAccessLinkedSession(t *testing.T) {
	a := testApp(t)
	ctx := t.Context()
	dir := repo(t, "first", "main")
	id := register(t, a, "First", dir)
	if _, err := a.Execution.Store.DB.Exec("INSERT INTO sessions(id,name,cwd,created_at,updated_at,source) VALUES('saved','Saved',?,1,1,'test')", dir); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Execution.Store.BindSessionDirectory(model.SessionProjectBinding{SessionID: "saved", ProjectID: id, Directory: dir, Role: "primary", Branch: "main", Access: "write"}); err != nil {
		t.Fatal(err)
	}
	var d assistant.DispatchState
	for range 2 {
		code, body := call(t, a, "POST", "/api/assistant/links", map[string]string{"session_id": "saved", "environment_id": "local"})
		if code != 200 || json.Unmarshal(body, &d) != nil || !d.Linked || d.DelegationID == "" {
			t.Fatalf("%d %s", code, body)
		}
	}
	src := assistant.DispatchSource{}
	if all, err := a.delegations.links(ctx, src); err != nil || len(all) != 1 {
		t.Fatal(all, err)
	}
	if _, err := a.delegations.linked(ctx, assistant.DispatchSource{Topic: 1}, d.DelegationID); err == nil {
		t.Fatal("leaked across topics")
	}
	if err := a.Assistant.SetAccess(ctx, assistant.AccessPolicy{AllProjects: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.delegations.linked(ctx, src, d.DelegationID); err == nil {
		t.Fatal("history disabled")
	}
	if code, body := call(t, a, "DELETE", "/api/assistant/links/"+d.DelegationID, nil); code != 200 {
		t.Fatalf("%d %s", code, body)
	}
}

func TestBotAccessAmbiguousProposal(t *testing.T) {
	a := testApp(t)
	ctx := t.Context()
	src, err := a.Assistant.DispatchOrigin(ctx, dispatchReply(t, a, "请排查"))
	if err != nil {
		t.Fatal(err)
	}
	in := delegationInput{Instruction: "check"}
	for range 2 {
		if err := a.delegations.resolveTarget(ctx, src, &in); err == nil {
			t.Fatal("selected ambiguous target")
		}
	}
	var id string
	var count int
	if err := a.Execution.Store.DB.QueryRow("SELECT COUNT(*),id FROM assistant_selections").Scan(&count, &id); err != nil || count != 1 {
		t.Fatal(count, err)
	}
	if orig, err := a.delegations.acceptProposal(ctx, src, id); err != nil || orig.Text != src.Text {
		t.Fatal(orig, err)
	}
	a.delegations.resolveProposal(ctx, src, id)
	if _, err := a.delegations.acceptProposal(ctx, src, id); err == nil {
		t.Fatal("accepted resolved proposal")
	}
}

func TestBotAccessTargetNames(t *testing.T) {
	for _, tc := range []struct {
		text, name string
		want       bool
	}{
		{"看看nitra的主题", "Nitra", true},
		{"application", "app", false},
		{"app-legacy", "app", false},
		{"check domain", "main", false},
		{"please check main", "main", true},
	} {
		if mentionsTarget(tc.text, tc.name) != tc.want {
			t.Fatal(tc)
		}
	}
}

func TestBotAccessConnectedHistory(t *testing.T) {
	ctx := t.Context()
	a, remote := testApp(t), testApp(t)
	dir := repo(t, "remote", "main")
	id := register(t, remote, "Remote", dir)
	if _, err := remote.Execution.Store.DB.Exec("INSERT INTO sessions(id,name,cwd,created_at,updated_at,source) VALUES('r','Remote entry',?,1,1,'test')", dir); err != nil {
		t.Fatal(err)
	}
	if _, err := remote.Execution.Store.BindSessionDirectory(model.SessionProjectBinding{SessionID: "r", ProjectID: id, Directory: dir, Role: "primary", Branch: "main", Access: "read"}); err != nil {
		t.Fatal(err)
	}
	oldHub, oldTarget := a.environments, a.delegations.target
	defer func() { a.environments = oldHub; a.delegations.target = oldTarget }()
	a.environments = &environmentHub{entries: []Environment{{ID: "other"}}, apps: map[string]*App{"other": remote}}
	a.delegations.target = func(env string) (*App, error) {
		if env == "other" {
			return remote, nil
		}
		return oldTarget(env)
	}
	for _, env := range []string{"other", "local"} {
		if err := a.Assistant.SetAccess(ctx, assistant.AccessPolicy{History: true, Projects: []string{env + "/" + id}}); err != nil {
			t.Fatal(err)
		}
		result, err := a.Assistant.Deps.ListSessions(ctx, "", "", 10)
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(result)
		if bytes.Contains(raw, []byte("Remote entry")) != (env == "other") {
			t.Fatalf("unexpected %s history: %s", env, raw)
		}
	}
}
