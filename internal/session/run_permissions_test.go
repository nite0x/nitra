package session

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/nite0x/nitra/internal/codex"
)

func TestRunControlsCheckAccessAtDecisionTime(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "s", "a")
	defer a.finishRun(r)
	a.Execution.ReadOnlySessions = true
	if _, err := a.StopTurn(context.Background(), "s", "a"); err == nil || r.snapshot().Status != "running" {
		t.Fatal("read-only session was stopped")
	}
	w := httptest.NewRecorder()
	a.AsyncQuestionHandler(w, httptest.NewRequest("POST", "/", strings.NewReader("{}")))
	if w.Code != 405 {
		t.Fatalf("read-only question returned %d", w.Code)
	}
}

func TestRunControlsRejectOpaqueGrants(t *testing.T) {
	a := testApp(t).Service
	r := monitoredTurn(t, a, "s", "a")
	defer a.finishRun(r)
	r.handle(codex.Event{ID: []byte("12"), Method: "item/commandExecution/requestApproval", Params: []byte(`{"threadId":"s","turnId":"turn-a","command":"tool --token DEMO_SECRET","availableDecisions":["accept","decline"]}`)})
	pending := r.snapshot().Approvals[0]
	// An untrusted caller cannot bypass a disabled approval button by posting the decision.
	_, err := a.ApproveTurn(t.Context(), "s", TurnApprovalInput{RunID: "a", ApprovalID: pending.ID, Decision: "accept"})
	if err == nil || !strings.Contains(err.Error(), "授权范围") || len(r.snapshot().Approvals) != 1 {
		t.Fatalf("opaque request consumed: %v", err)
	}
}
