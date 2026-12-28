package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/session"
	"github.com/nite0x/nitra/internal/store"
)

func runOriginForTest(t *testing.T, a *App) assistant.DispatchSource {
	t.Helper()
	src, err := a.Assistant.DispatchOrigin(t.Context(), dispatchReply(t, a, "private prompt"))
	if err != nil {
		t.Fatal(err)
	}
	return src
}

func runDispatchForTest(t *testing.T, a *App, src assistant.DispatchSource, d assistant.DispatchState) assistant.DispatchRound {
	t.Helper()
	d.Title, d.Round, d.DelegationID = "Review changes", 1, model.NewID()
	r, err := a.Assistant.ReserveDispatch(t.Context(), src, "op/"+d.DelegationID, d)
	if err != nil {
		t.Fatal(err)
	}
	r.State.RunID = r.Request
	if err = a.Assistant.SaveDispatch(t.Context(), r, true); err != nil {
		t.Fatal(err)
	}
	return r
}

func runReceiptForTest(t *testing.T, a *App, sid, id string, admitted int64) {
	t.Helper()
	if err := a.Execution.Store.SaveSession(model.Session{ID: sid, Name: "Duplicate title", Cwd: t.TempDir()}); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(session.RunOverview{ID: id, Session: sid, Provider: "codex", ReviewPolicy: "parent", Status: "failed"})
	if err != nil {
		t.Fatal(err)
	}
	if err = a.Execution.Store.SaveRunReceipt(t.Context(), store.RunReceipt{ID: id, Session: sid, Admitted: admitted, Snapshot: raw}); err != nil {
		t.Fatal(err)
	}
}

func runCardsForTest(t *testing.T, a *App, environment, path string) map[string]liveRun {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "http://localhost/api/runs"+path, nil)
	req.Header.Set("X-CSRF-Token", a.token)
	req.Header.Set("X-Environment-ID", environment)
	w := httptest.NewRecorder()
	a.handler().ServeHTTP(w, req)
	var rows []liveRun
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &rows) != nil ||
		strings.Contains(w.Body.String(), "private prompt") || strings.Contains(w.Body.String(), "DispatchRequest") {
		t.Fatalf("runs: %d %s", w.Code, w.Body.String())
	}
	out := map[string]liveRun{}
	for _, row := range rows {
		if _, exists := out[row.Session]; exists {
			t.Fatal("duplicate target", row.Session)
		}
		out[row.Session] = row
	}
	return out
}

func TestRunCenterDispatchBatchesAndContinuation(t *testing.T) {
	a := testApp(t)
	one, two := runOriginForTest(t, a), runOriginForTest(t, a)
	for _, sid := range []string{"a", "b", "c", "linked"} {
		src := one
		if sid == "c" {
			src = two
		}
		r := runDispatchForTest(t, a, src, assistant.DispatchState{SessionID: sid, EnvironmentID: "local", Linked: sid == "linked"})
		runReceiptForTest(t, a, sid, r.Request, 5)
		if sid == "a" {
			// Even a delayed first turn cannot replace the continuation.
			runReceiptForTest(t, a, sid, "user-resume", 10)
			runReceiptForTest(t, a, sid, r.Request, 5)
			runReceiptForTest(t, a, "impostor", r.Request, 6)
		}
	}
	runReceiptForTest(t, a, "linked", "user-turn", 9)
	runReceiptForTest(t, a, "missing", "bot-missing", 9)
	for _, path := range []string{"", "?cards=1&desk=1"} {
		rows := runCardsForTest(t, a, "local", path)
		first, other, later := rows["a"].Delegation, rows["b"].Delegation, rows["c"].Delegation
		if len(rows) != 6 || rows["a"].ID != "user-resume" || first == nil || other == nil || later == nil ||
			first.BatchID != other.BatchID || first.BatchID == later.BatchID || first.Source != "Nitra Bot" ||
			rows["impostor"].Delegation != nil || rows["missing"].Delegation != nil || rows["linked"].Delegation != nil {
			t.Fatalf("bad relations: %#v", rows)
		}
	}
	if _, err := a.Execution.Store.DB.Exec("DELETE FROM yolu_assistant_timeline WHERE id=?", one.ID); err != nil {
		t.Fatal(err)
	}
	rows := runCardsForTest(t, a, "local", "")
	if len(rows) != 6 || rows["a"].Delegation != nil || rows["b"].Delegation != nil || rows["c"].Delegation == nil {
		t.Fatal("deleted or missing source must only remove grouping")
	}
}

func TestRunCenterDispatchGroupAcrossEnvironments(t *testing.T) {
	a := testApp(t)
	remote, err := openAppForExecution(t.TempDir(), t.TempDir(), testExecutionClient(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { remote.Close() })
	remote.token = a.token
	a.environments = &environmentHub{local: a, apps: map[string]*App{"wsl-test": remote}}
	group := assistant.GroupRecord{ID: "g", Operation: "manual/plan", Origin: runOriginForTest(t, a), State: []byte("{}")}
	if err = a.Assistant.SaveGroup(t.Context(), &group, "Check workspaces", false, nil); err != nil {
		t.Fatal(err)
	}
	view := groupView{ID: group.ID}
	for _, env := range []string{"local", "wsl-test"} {
		r := runDispatchForTest(t, a, group.Origin, assistant.DispatchState{SessionID: "shared", EnvironmentID: env, GroupID: "g", StepID: env})
		view.Steps = append(view.Steps, groupStepView{ID: env, Dispatch: &r.State})
		target := a
		if env == "wsl-test" {
			target = remote
		}
		runReceiptForTest(t, target, "shared", r.Request, 1)
	}
	if err = a.Assistant.SaveGroup(t.Context(), &group, "Check workspaces", false, view); err != nil {
		t.Fatal(err)
	}
	local := runCardsForTest(t, a, "local", "")["shared"].Delegation
	other := runCardsForTest(t, a, "wsl-test", "?desk=1")["shared"].Delegation
	if local == nil || other == nil || *local != *other || local.Title != "Check workspaces" || local.BatchID != "local:group:g" || local.Source != "Nitra" {
		t.Fatal(local, other)
	}
	// Replacing a failed step with a new execution session must not
	// turn the original failed conversation into a batch recipient.
	retry := runDispatchForTest(t, a, group.Origin, assistant.DispatchState{SessionID: "replacement", EnvironmentID: "local", GroupID: "g", StepID: "local"})
	view.Steps[0].Dispatch = &retry.State
	if err = a.Assistant.SaveGroup(t.Context(), &group, "Check workspaces", false, view); err != nil {
		t.Fatal(err)
	}
	runReceiptForTest(t, a, "replacement", retry.Request, 3)
	now := runCardsForTest(t, a, "local", "")
	if len(now) != 2 || now["shared"].Delegation != nil || now["replacement"].Delegation == nil {
		t.Fatal("retry kept a stale group member", now)
	}
	r := runDispatchForTest(t, a, group.Origin, assistant.DispatchState{SessionID: "shared", EnvironmentID: "local"})
	runReceiptForTest(t, remote, "shared", r.Request, 2)
	if got := runCardsForTest(t, a, "wsl-test", "")["shared"].Delegation; got != nil {
		t.Fatal("cross-environment session collision", got)
	}
}

func TestRunCenterDispatchRestartAndHistory(t *testing.T) {
	a := testApp(t)
	d := assistant.DispatchState{SessionID: "s", EnvironmentID: "local"}
	first := runDispatchForTest(t, a, runOriginForTest(t, a), d)
	runReceiptForTest(t, a, "s", first.Request, 1)
	older := runCardsForTest(t, a, "local", "")["s"].Delegation
	next := runDispatchForTest(t, a, runOriginForTest(t, a), d)
	runReceiptForTest(t, a, "s", next.Request, 2)
	data, root := a.Execution.DataDir, a.Execution.Root
	if err := a.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := openApp(data, root)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	reopened.Execution.ReadOnlySessions = true
	code, raw := call(t, reopened, "GET", "/api/runs?desk=1&history=1", nil)
	var rows []liveRun
	if code != 200 || json.Unmarshal(raw, &rows) != nil || len(rows) != 2 ||
		rows[0].ID != next.Request || rows[0].Delegation == nil || older == nil || rows[0].Delegation.BatchID == older.BatchID ||
		!rows[0].ReadOnly || rows[0].CanStop || rows[0].CanRetry ||
		!rows[1].Historical || rows[1].Delegation != nil || rows[1].ID != first.Request {
		t.Fatalf("unexpected restored list: %d %s", code, raw)
	}
}
