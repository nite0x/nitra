package app

import (
	"context"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/task"
)

func taskMCPFixture(t *testing.T) (*App, task.Task, *mcp.ClientSession) {
	t.Helper()
	a := testApp(t)
	item, err := a.Tasks.Create(t.Context(), task.CreateInput{Title: "Task tool boundary", Objective: "Check scoped reads", AcceptanceCriteria: []string{"No cross-task reads"}})
	if err != nil {
		t.Fatal(err)
	}
	if err = a.Execution.Store.SaveSession(model.Session{ID: "task-reader", Cwd: t.TempDir()}); err != nil {
		t.Fatal(err)
	}
	if err = a.Tasks.LinkConversation(t.Context(), item.ID, "task-reader"); err != nil {
		t.Fatal(err)
	}
	_, err = a.Execution.Store.DB.Exec(`INSERT INTO task_runs(id,task_id,request_id,fingerprint,purpose,conversation_id,provider,cwd,context_hash,context_json,status,started_at) VALUES('mcp-run',?,'mcp-request','fingerprint','execute','task-reader','codex','','context','{"hash":"context","instruction":"Frozen execution input"}','running',?)`, item.ID, model.Now())
	if err != nil {
		t.Fatal(err)
	}
	a.taskTools.grants = map[string]taskToolGrant{"test-token": {item.ID, "mcp-run"}}
	backend := httptest.NewServer(a.handler())
	t.Cleanup(backend.Close)
	if err = writeDesktopService(a.Execution.DataDir, a.desktopInfo(backend.URL)); err != nil {
		t.Fatal(err)
	}
	client := desktopHTTPClient(5 * time.Second)
	t.Cleanup(client.CloseIdleConnections)
	serverTransport, clientTransport := mcp.NewInMemoryTransports()
	serving, err := newTaskMCP(a.Execution.DataDir, client, "test-token").Connect(t.Context(), serverTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = serving.Close() })
	connected, err := mcp.NewClient(&mcp.Implementation{Name: "task-tools-test"}, nil).Connect(t.Context(), clientTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = connected.Close() })
	return a, item, connected
}

func TestTaskMCPRestrictsQueriesToCurrentExecution(t *testing.T) {
	a, item, connected := taskMCPFixture(t)
	tools, err := connected.ListTools(t.Context(), nil)
	if err != nil || len(tools.Tools) != 9 {
		t.Fatalf("tools: %+v %v", tools, err)
	}
	for _, tool := range tools.Tools {
		if tool.Annotations == nil || !tool.Annotations.ReadOnlyHint {
			t.Fatalf("non-read-only task tool: %+v", tool)
		}
	}
	var found taskToolResult
	callTestMCP(t, connected, "task_get", taskToolInput{}, &found)
	if found.Task == nil || found.Task.ID != item.ID {
		t.Fatalf("wrong current task: %+v", found)
	}
	var captured taskToolResult
	callTestMCP(t, connected, "task_get_context", taskToolInput{}, &captured)
	if captured.Run == nil || captured.Run.ID != "mcp-run" || captured.RunContext == nil || captured.RunContext.Hash != captured.Run.ContextHash || captured.RunContext.Instruction != "Frozen execution input" {
		t.Fatalf("missing immutable execution context: %+v", captured)
	}
	other, err := a.Tasks.Create(t.Context(), task.CreateInput{Title: "Private other task"})
	if err != nil {
		t.Fatal(err)
	}
	for _, attempt := range []struct {
		tool  string
		input taskToolInput
	}{
		{"task_get_context", taskToolInput{TaskID: other.ID}},
		{"issue_get", taskToolInput{IssueID: "not-linked"}},
		{"issue_get_comments", taskToolInput{IssueID: "not-linked"}},
	} {
		result, err := connected.CallTool(t.Context(), &mcp.CallToolParams{Name: attempt.tool, Arguments: attempt.input})
		if err != nil || !result.IsError {
			t.Fatalf("cross-scope query accepted: %+v %v", result, err)
		}
	}
	if _, err = a.Execution.Store.DB.Exec("UPDATE task_runs SET status='succeeded' WHERE id='mcp-run'"); err != nil {
		t.Fatal(err)
	}
	result, err := connected.CallTool(t.Context(), &mcp.CallToolParams{Name: "task_get"})
	if err != nil || !result.IsError {
		t.Fatalf("completed execution retained authorization: %+v %v", result, err)
	}
}

func TestTaskGrantRevocationAndConversationAssociation(t *testing.T) {
	a, item, _ := taskMCPFixture(t)
	if _, err := a.Execution.Store.DB.Exec("DELETE FROM task_conversation_links WHERE task_id=?", item.ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := a.taskToolScope(context.Background(), "test-token", ""); err == nil {
		t.Fatal("detached conversation retained its task capability")
	}
	a.closeTaskToolContext("mcp-run")
	if _, _, err := a.taskToolScope(context.Background(), "test-token", ""); err == nil {
		t.Fatal("revoked capability remained usable")
	}
}

func TestTaskMCPRejectsBrowserAndUnscopedClients(t *testing.T) {
	a, _, _ := taskMCPFixture(t)
	for _, scenario := range []string{"missing", "origin", "remote"} {
		r := httptest.NewRequest("POST", "http://localhost"+taskCallPath, nil)
		r.RemoteAddr = "127.0.0.1:3456"
		r.Header.Set(taskGrantHeader, "test-token")
		switch scenario {
		case "missing":
			r.Header.Del(taskGrantHeader)
		case "origin":
			r.Header.Set("Origin", "http://localhost")
		case "remote":
			r.RemoteAddr = "192.0.2.1:3456"
		}
		w := httptest.NewRecorder()
		a.handler().ServeHTTP(w, r)
		if w.Code != 403 {
			t.Fatalf("accepted %s client: HTTP %d", scenario, w.Code)
		}
	}
}
