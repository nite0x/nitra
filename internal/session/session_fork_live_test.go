package session

import (
	"context"
	"encoding/json"
	"os"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/codex"
)

// Exercise the real fork handler and then resume its result through the runtime
// used for chat. The installed-CLI check uses only a local shell item; the
// separate model-turn opt-in also submits a tool-free continuation.
func TestInstalledCodexForkCanResumeWithMetadataPoolOpen(t *testing.T) {
	if os.Getenv("WORKTREE_HUB_TEST_INSTALLED_CODEX") != "1" {
		t.Skip("opt-in installed fork ownership check")
	}
	a := testApp(t)
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	client, err := codex.OpenLive(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	var started struct {
		Thread codex.Session `json:"thread"`
	}
	if err := client.Call(ctx, "thread/start", map[string]any{"cwd": t.TempDir(), "sandbox": "read-only", "approvalPolicy": "never"}, &started); err != nil {
		t.Fatal(err)
	}
	ids := []string{started.Thread.ID}
	defer func() {
		// Close the metadata owner before deleting only these test threads,
		// including when the regression reproduces an exclusive writer lock.
		a.Service.Close()
		cleanup, end := context.WithTimeout(context.Background(), 5*time.Second)
		defer end()
		for i := len(ids) - 1; i >= 0; i-- {
			if err := client.Call(cleanup, "thread/delete", map[string]any{"threadId": ids[i]}, nil); err != nil {
				t.Errorf("delete test thread: %v", err)
			}
		}
	}()
	command := "printf NITRA_FORK_PROBE"
	if runtime.GOOS == "windows" {
		command = "Write-Output NITRA_FORK_PROBE"
	}
	if err := client.Call(ctx, "thread/shellCommand", map[string]any{"threadId": started.Thread.ID, "command": command, "timeoutMs": 5000}, nil); err != nil {
		t.Fatal(err)
	}
	for {
		select {
		case event := <-client.Events():
			if event.Method == "turn/completed" {
				goto persisted
			}
		case <-ctx.Done():
			t.Fatal("seed item did not complete")
		}
	}
persisted:
	if err := a.SaveSession(started.Thread, "manual"); err != nil {
		t.Fatal(err)
	}
	code, raw := call(t, a, "POST", "/api/sessions/"+started.Thread.ID+"/manage", map[string]any{"action": "fork", "request_id": "fork-ownership-probe"})
	var result struct {
		Session codex.Session `json:"session"`
	}
	if code != 200 || json.Unmarshal(raw, &result) != nil || result.Session.ID == "" {
		t.Fatalf("fork failed: %d %s", code, raw)
	}
	ids = append(ids, result.Session.ID)
	if err := client.Call(ctx, "thread/resume", map[string]any{"threadId": result.Session.ID, "excludeTurns": true}, nil); err != nil {
		t.Fatalf("fork cannot continue while metadata pool remains open: %v", err)
	}
	if os.Getenv("WORKTREE_HUB_TEST_CODEX_TURN") != "1" {
		return
	}
	code, raw = call(t, a, "POST", "/api/sessions/"+result.Session.ID+"/chat", map[string]any{
		"request_id": "fork-continuation-probe", "text": "Only reply NITRA_FORK_OK. Do not call tools or read files.",
	})
	if code != 202 {
		t.Fatalf("continue fork: %d %s", code, raw)
	}
	run := a.ChatFor(result.Session.ID)
	select {
	case <-run.finished:
	case <-ctx.Done():
		t.Fatal("fork continuation did not finish")
	}
	state := run.snapshot()
	if state.Status != "completed" {
		t.Fatalf("fork continuation failed: %s %s", state.Status, state.Error)
	}
	var reply string
	for _, entry := range state.Entries {
		if entry.Kind == "assistant" {
			reply += entry.Text
		}
	}
	if !strings.Contains(reply, "NITRA_FORK_OK") {
		t.Fatalf("fork continuation reply missing: %q", reply)
	}
}
