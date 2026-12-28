package session

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/store"
)

func TestRunVisibilityBoundaries(t *testing.T) {
	const end int64 = 1000000
	for _, tc := range []struct {
		name, status string
		receipt      store.RunReceipt
		expires      int64
	}{
		{"unread", "completed", store.RunReceipt{Unread: true}, end + 86400},
		{"first read", "completed", store.RunReceipt{ReadAt: end + 15}, end + 1815},
		{"manually unread", "completed", store.RunReceipt{Unread: true, ReadAt: end + 15}, end + 1815},
		{"late read", "completed", store.RunReceipt{ReadAt: end + 86399}, end + 86400},
		{"stop", "stopped", store.RunReceipt{Unread: true}, end + 600},
		{"late review", "completed", store.RunReceipt{Reviewed: true, ReadAt: end, ReviewedAt: end + 90000}, end + 91800},
		{"ignored", "failed", store.RunReceipt{Ignored: []string{"execution_error"}, ReadAt: end}, end + 1800},
	} {
		t.Run(tc.name, func(t *testing.T) {
			row := RunOverview{Status: tc.status, Ended: end}
			row.applyLifecycle(tc.receipt)
			if row.VisibleUntil != tc.expires || !row.visible(tc.expires-1) || row.visible(tc.expires) {
				t.Fatal(row)
			}
			pin := tc.receipt
			pin.PinnedAt = end
			row.applyLifecycle(pin)
			if !row.visible(tc.expires+1000) || row.Ended != end || row.Unread != tc.receipt.Unread {
				t.Fatal(row)
			}
			row.applyLifecycle(tc.receipt)
			if row.visible(tc.expires) {
				t.Fatal("expired after unpin", row)
			}
		})
	}
}

func TestRunAutoManualAndParentDecisions(t *testing.T) {
	if validateReviewPolicy("parent") == nil || requestedReviewPolicy(WithDelegation(t.Context(), DelegationScope{}), "") != "parent" {
		t.Fatal("untrusted parent ownership")
	}
	for _, policy := range []string{"", "auto", "manual", "parent"} {
		row := RunOverview{Review: "pending", ReviewPolicy: policy, Status: "completed", Ended: 10, Files: []HistoryFileChange{{Path: "changed.go"}}}
		row.applyLifecycle(store.RunReceipt{ReadAt: 20})
		if (row.Review == "pending") != (policy == "manual") || row.visible(100000) != (policy == "manual") {
			t.Fatal(row)
		}
		row.applyLifecycle(store.RunReceipt{Historical: true})
		if row.visible(20) || (row.Review == "changes_requested") != (policy == "manual") {
			t.Fatal(row)
		}
	}
}

func TestRunVerificationPerFinalTarget(t *testing.T) {
	command := func(id, cmd, cwd string, exit int) HistoryEntry {
		return HistoryEntry{Kind: "command", Status: "completed", ID: id, TurnID: "turn", Command: cmd, Cwd: cwd, ExitCode: &exit}
	}
	build := command("build", "npm run build", "/project", 1)
	retry := command("retry", "npm run build", "/project", 0)
	another := command("elsewhere", "npm run build", "/other", 0)
	skipped := command("skip", "go test ./...", "/project", 0)
	text := "no test files"
	skipped.Output = &text
	for _, tc := range []struct {
		name, want string
		entries    []HistoryEntry
		failures   []string
	}{
		{"recovered", "passed", []HistoryEntry{build, retry}, nil},
		{"independent targets", "partial", []HistoryEntry{build, another}, []string{"turn|build"}},
		{"unavailable", "unknown", []HistoryEntry{command("missing", "npm test", "", 127)}, nil},
		{"unknown", "unknown", []HistoryEntry{command("grep", "rg needle", "", 1), command("compound", "go test ./... | head", "", 0)}, nil},
		{"not run", "not_run", []HistoryEntry{skipped}, nil},
		{"failure", "failed", []HistoryEntry{retry, build}, []string{"turn|build"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			row := RunOverview{Status: "completed"}
			row.collectSteps(tc.entries, false, false)
			row.applyLifecycle(store.RunReceipt{})
			if row.Verification != tc.want || !slices.Equal(row.VerificationFailures, tc.failures) || row.Failures != len(tc.failures) || row.StepCount != len(tc.entries) || row.needsAttention() != (len(tc.failures) > 0) {
				t.Fatal(row)
			}
		})
	}
}

func TestRunAttentionActionsAndRestart(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "s", "error")
	r.change(func(s *ChatState) {
		code := 1
		s.Status, s.Busy = "failed", false
		s.Entries = []HistoryEntry{{Kind: "command", TurnID: s.TurnID, ID: "test", Command: "go test ./...", ExitCode: &code}}
	})
	a.finishRun(r)
	apply := func(id, action, attention string, want int) {
		t.Helper()
		w := httptest.NewRecorder()
		a.RunStateHandler(w, httptest.NewRequest("POST", "/api/runs/state", strings.NewReader(fmt.Sprintf(`{"session":"s","id":%q,"action":%q,"attention":%q}`, id, action, attention))))
		if w.Code != want {
			t.Fatalf("%s: %d %s", action, w.Code, w.Body.String())
		}
	}
	a.Execution.ReadOnlySessions = true
	apply("error", "read", "", 405)
	apply("error", "pin", "", 405)
	a.Execution.ReadOnlySessions = false
	apply("error", "read", "", 200)
	apply("error", "ignore", "execution_error", 200)
	apply("error", "dismiss", "", 409)
	row := snapshots(t, a, RunQuery{}, 1)[0]
	if row.Unread || !row.needsAttention() || row.Verification != "failed" || row.Status != "failed" {
		t.Fatal(row)
	}
	apply("error", "ignore", "verification_failed", 200)
	apply("error", "unread", "", 200)
	apply("error", "auto_read", "", 409)
	apply("error", "dismiss", "", 200)
	a.recordRun(r, false)
	b := New(a.Execution)
	defer b.Close()
	snapshots(t, b, RunQuery{}, 0)
	row = snapshots(t, b, RunQuery{History: true}, 1)[0]
	if row.Status != "failed" || !row.Unread || row.DismissedAt == 0 || len(row.Ignored) != 2 || row.Verification != "failed" {
		t.Fatal(row)
	}
	apply("error", "pin", "", 200)
	apply("error", "dismiss_read", "", 409)
	newer := turnWithPolicy(t, a, "s", "new", "manual")
	newer.change(func(s *ChatState) { s.Status, s.Busy = "completed", false })
	a.finishRun(newer)
	rows := snapshots(t, b, RunQuery{}, 2)
	if rows[1].PinnedAt == 0 || rows[1].DismissedAt != 0 || rows[1].ID != "error" || rows[0].Review != "pending" || rows[0].PinnedAt != 0 {
		t.Fatal(rows)
	}
	apply("new", "ignore", "manual_review", 409)
	apply("new", "dismiss", "", 409)
	apply("new", "read", "", 200)
	if reviewStatus(b, "new") != 200 {
		t.Fatal("manual review of plain answer")
	}
	entries := []HistoryEntry{{TurnID: "turn-error", Kind: "command"}, {TurnID: "turn-error", Kind: "assistant", Text: "text"}}
	if err := b.attachTurnHistory(t.Context(), "s", entries); err != nil || !slices.Equal(entries[0].TurnVerificationFailures, []string{"turn-error|test"}) || len(entries[1].TurnVerificationFailures) != 0 {
		t.Fatal(err, entries)
	}
	wire, _ := json.Marshal(r.snapshot())
	if !strings.Contains(string(wire), `"turn_verification_failures":["turn-error|test"]`) {
		t.Fatal(string(wire))
	}
}

func TestRunCompletionWaitsForReceipt(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "s", "r")
	finish := a.beginRunRecording(r)
	defer finish()
	r.change(func(s *ChatState) { s.Status, s.Busy = "completed", false })
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	query := RunQuery{Agent: "s", ID: "r", Summary: true}
	result := make(chan []RunOverview, 1)
	go func() { rows, _ := a.RunSnapshots(ctx, query); result <- rows }()
	select {
	case <-time.After(30 * time.Millisecond):
	case rows := <-result:
		t.Fatalf("observed an uncommitted result: %+v", rows)
	}
	a.recordRun(r, false)
	select {
	case rows := <-result:
		if len(rows) != 1 || !rows[0].Unread || rows[0].Status != "completed" {
			t.Fatal(rows)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("reader remained blocked after recording")
	}
}
