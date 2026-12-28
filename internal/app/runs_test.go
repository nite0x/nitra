package app

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/session"
	"github.com/nite0x/nitra/internal/store"
)

func saveReviewableTurn(t *testing.T, a *App, id, title string) {
	t.Helper()
	if err := a.Execution.Store.SaveSession(model.Session{ID: "s", Name: title, Cwd: t.TempDir()}); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(session.RunOverview{ID: id, Session: "s", Status: "completed", ReviewPolicy: "manual", Review: "pending", TurnID: "native-turn", Files: []session.HistoryFileChange{{Path: "edited.go", Additions: 1}}, Provider: "codex", Started: 100, Ended: 130})
	if err != nil {
		t.Fatal(err)
	}
	if err = a.Execution.Store.SaveRunReceipt(t.Context(), store.RunReceipt{ID: id, Session: "s", Admitted: 1, Snapshot: raw}); err != nil {
		t.Fatal(err)
	}
}

func TestRunCenterSidebarAgreesWithRestoredDesk(t *testing.T) {
	a, _, _ := executionTaskFixture(t)
	saveReviewableTurn(t, a, "restored", "Restored turn")
	for _, path := range []string{"/api/runs", "/api/runs?desk=1"} {
		if code, raw := call(t, a, "GET", path, nil); code != 200 || !strings.Contains(string(raw), `"review":"pending"`) {
			t.Fatalf("%s: %d %s", path, code, raw)
		}
	}
	if code, raw := call(t, a, "POST", "/api/runs/review", map[string]string{"session": "s", "id": "restored"}); code != 200 {
		t.Fatalf("%d %s", code, raw)
	}
	if code, raw := call(t, a, "GET", "/api/runs", nil); code != 200 || !strings.Contains(string(raw), `"review":"accepted"`) {
		t.Fatalf("recent acceptance missing from sidebar: %d %s", code, raw)
	}
}

func TestRunCenterKeepsTaskAcceptanceSeparate(t *testing.T) {
	a, goal, _ := executionTaskFixture(t)
	run, _, err := a.Tasks.BeginRun(t.Context(), goal.ID, "execute-test", "execute")
	if err != nil {
		t.Fatal(err)
	}
	id := taskRuntimeRequest(run)
	saveReviewableTurn(t, a, id, "conversation")
	if err = a.Tasks.AttachRunConversation(t.Context(), run.ID, "s"); err != nil {
		t.Fatal(err)
	}
	list := func(history bool, want int) []liveRun {
		query := "/api/runs?desk=1"
		if history {
			query += "&history=1"
		}
		code, raw := call(t, a, "GET", query, nil)
		var rows []liveRun
		if code != 200 || json.Unmarshal(raw, &rows) != nil || len(rows) != want {
			t.Fatalf("runs: %d %s", code, raw)
		}
		return rows
	}
	if row := list(false, 1)[0]; row.Task != goal.ID || row.ID != id || row.Session != "s" {
		t.Fatal(row)
	}
	if err = a.Tasks.FinishRun(t.Context(), run.ID, "succeeded", "done"); err != nil {
		t.Fatal(err)
	}
	if code, raw := call(t, a, "POST", "/api/runs/review", map[string]string{"session": "s", "id": id}); code != 200 {
		t.Fatalf("%d %s", code, raw)
	}
	list(false, 1)
	if row := list(true, 1)[0]; row.Task != goal.ID || row.Review != "accepted" || row.Historical {
		t.Fatal(row)
	}
	state, err := a.Tasks.Context(t.Context(), goal.ID)
	if err != nil || state.Task.Stage != "verifying" || len(state.Acceptance) != 0 {
		t.Fatal("turn review changed task acceptance", state, err)
	}
}

func TestRunCenterEnvironmentRouting(t *testing.T) {
	local := testApp(t)
	remote, err := openAppForExecution(t.TempDir(), t.TempDir(), testExecutionClient(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { remote.Close() })
	remote.token = local.token
	local.environments = &environmentHub{local: local, apps: map[string]*App{"wsl-test": remote}}
	saveReviewableTurn(t, local, "shared", "local context")
	saveReviewableTurn(t, remote, "shared", "remote context")
	server := httptest.NewServer(local.handler())
	defer server.Close()
	request := func(method, path string) *http.Request {
		ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
		t.Cleanup(cancel)
		req, err := http.NewRequestWithContext(ctx, method, server.URL+path, strings.NewReader(`{"session":"s","id":"shared"}`))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("X-Environment-ID", "wsl-test")
		req.Header.Set("X-CSRF-Token", local.token)
		req.Header.Set("Content-Type", "application/json")
		return req
	}
	load := func(path string) *http.Response {
		method := "GET"
		if path == "/api/runs/review" {
			method = "POST"
		}
		response, err := server.Client().Do(request(method, path))
		if err != nil {
			t.Fatal(err)
		}
		if response.StatusCode != 200 {
			response.Body.Close()
			t.Fatal(path, response.StatusCode)
		}
		return response
	}
	stream := load("/api/runs/events")
	defer stream.Body.Close()
	reader := bufio.NewReader(stream.Body)
	read := func() {
		line, err := reader.ReadString('\n')
		if err != nil || line != "data: 1\n" {
			t.Fatal(line, err)
		}
		if _, err = reader.ReadString('\n'); err != nil {
			t.Fatal(err)
		}
	}
	read()
	response := load("/api/runs?desk=1&ports=1")
	defer response.Body.Close()
	var rows []liveRun
	if err = json.NewDecoder(response.Body).Decode(&rows); err != nil || len(rows) != 1 || rows[0].Title != "remote context" {
		t.Fatal(rows, err)
	}
	load("/api/runs/review").Body.Close()
	read()
	if code, raw := call(t, local, "GET", "/api/runs?desk=1", nil); code != 200 || !strings.Contains(string(raw), "local context") || !strings.Contains(string(raw), `"review":"pending"`) {
		t.Fatalf("wrong environment: %d %s", code, raw)
	}
}

func TestRunSummarySelectsOnlyOneReceipt(t *testing.T) {
	a, _, _ := executionTaskFixture(t)
	saveReviewableTurn(t, a, "review", "title")
	if err := a.Execution.Store.SaveSession(model.Session{ID: "other", Name: "other conversation", Cwd: t.TempDir()}); err != nil {
		t.Fatal(err)
	}
	if err := a.Execution.Store.SaveRunReceipt(t.Context(), store.RunReceipt{ID: "review", Session: "other", Admitted: 2, Snapshot: []byte(`{"session":"other","id":"review","status":"running"}`)}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Execution.Store.DB.ExecContext(t.Context(), `UPDATE conversation_runs SET preview=? WHERE session_id='s'`, []byte(`[{"kind":"assistant","text":"private review body"}]`)); err != nil {
		t.Fatal(err)
	}
	code, raw := call(t, a, "GET", "/api/runs?desk=1&summary=1&history=1&cards=1&agent=s&run=review", nil)
	var rows []liveRun
	if code != 200 || json.Unmarshal(raw, &rows) != nil || len(rows) != 1 || rows[0].Session != "s" || len(rows[0].Files) != 1 || rows[0].Review != "pending" || len(rows[0].Entries) != 0 || strings.Contains(string(raw), "private review body") {
		t.Fatalf("unexpected summary: %d %s", code, raw)
	}
	for _, body := range []map[string]string{
		{"id": "review", "session": "s", "turn_id": "other-turn", "kind": "agent"},
		{"id": "review", "session": "s", "turn_id": "native-turn", "kind": "process"},
	} {
		if code, raw := call(t, a, "POST", "/api/runs/review", body); code != 409 {
			t.Fatalf("stale acceptance returned %d %s", code, raw)
		}
	}
	if code, raw := call(t, a, "POST", "/api/runs/review", map[string]string{"id": "review", "session": "s", "turn_id": "native-turn", "kind": "agent"}); code != 200 {
		t.Fatalf("current acceptance returned %d %s", code, raw)
	}
}
