package app

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/session"
	"github.com/nite0x/nitra/internal/store"
)

type simulatedDelegation struct {
	*App
	created, continued atomic.Int32
}

func (f *simulatedDelegation) ResolveDelegation(_ context.Context, d *assistant.DispatchState, _ string) error {
	d.Directory = d.WorktreeID
	return nil
}
func (f *simulatedDelegation) CreateDelegation(_ context.Context, d assistant.DispatchState, _, _, id string) (string, error) {
	f.created.Add(1)
	return "session-" + id, nil
}
func (f *simulatedDelegation) StartDelegation(_ context.Context, d assistant.DispatchState, _, _, id string) (session.ChatState, error) {
	f.continued.Add(1)
	return session.ChatState{ID: id}, nil
}

func dispatchReply(t *testing.T, a *App, text string) int64 {
	t.Helper()
	for _, kind := range []string{assistant.KindUserMessage, assistant.KindAssistantReply} {
		item, err := a.Assistant.AppendTimeline(t.Context(), "seg", kind, text, assistant.TimelinePayload{})
		if err != nil {
			t.Fatal(err)
		}
		if kind == assistant.KindAssistantReply {
			return item.ID
		}
	}
	panic("missing reply")
}

func TestDelegationParallelRetryAndContinue(t *testing.T) {
	a := testApp(t)
	s := a.delegations
	f := &simulatedDelegation{App: a}
	s.runtime = f
	release := make(chan struct{})
	s.observe = func(ctx context.Context, r assistant.DispatchRound, emit func(session.ChatState) error) error {
		if err := emit(session.ChatState{ID: r.Request, Busy: true, Approvals: []session.ChatApproval{{Title: "access"}}}); err != nil {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-release:
		}
		return emit(session.ChatState{ID: r.Request, Status: "completed", Entries: []session.HistoryEntry{{Kind: "assistant", Text: fmt.Sprintf("result %d", r.State.Round)}}})
	}
	ctx := t.Context()
	reply := dispatchReply(t, a, "让 Codex 看一下，不要修复")
	delegate := func(project, mode string) (any, error) {
		return s.call(ctx, reply, "", "agent_delegate", []byte(fmt.Sprintf(`{"agent":"codex","project_id":%q,"worktree_id":"/one","environment_id":"local","instruction":"check","mode":%q}`, project, mode)))
	}
	if _, err := delegate("a", "edit"); err == nil {
		t.Fatal("model escalated read-only")
	}
	var requests sync.WaitGroup
	for i := range 12 {
		requests.Go(func() {
			if _, err := delegate(fmt.Sprint(i%2), "investigate"); err != nil {
				t.Error(err)
			}
		})
	}
	requests.Wait()
	rows, err := s.bot.Dispatches(ctx, 0, "", 0, "")
	if err != nil || len(rows) != 2 {
		t.Fatal(rows, err)
	}
	id := rows[0].State.DelegationID
	next := dispatchReply(t, a, "修复一下 "+id)
	follow := []byte(fmt.Sprintf(`{"delegation_id":%q,"mode":"edit","instruction":"fix"}`, id))
	if _, err = s.call(ctx, next, "", "agent_continue", follow); err == nil {
		t.Fatal("busy continuation")
	}
	close(release)
	s.wg.Wait()
	if _, err = s.call(ctx, dispatchReply(t, a, "修复一下"), "", "agent_continue", follow); err == nil {
		t.Fatal("ambiguous follow-up")
	}
	if f.created.Load() != 2 {
		t.Fatal(f.created.Load())
	}
	if _, err = s.call(ctx, next, "", "agent_status", []byte("{}")); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err = s.call(ctx, next, "", "agent_continue", follow); err != nil {
			t.Fatal(err)
		}
		s.wg.Wait()
	}
	if f.continued.Load() != 1 {
		t.Fatal("duplicate turn")
	}
	rows, err = s.bot.Dispatches(ctx, 0, id, 0, "")
	if err != nil || len(rows) != 2 || rows[0].State.SessionID != rows[1].State.SessionID || rows[0].State.RunID == rows[1].State.RunID {
		t.Fatal(rows, err)
	}
	for _, late := range []bool{true, false} {
		if err = s.bot.SaveDispatch(ctx, rows[1], late); err != nil {
			t.Fatal(err)
		}
	}
	var cards int
	if err = a.Execution.Store.DB.QueryRow("SELECT COUNT(*) FROM yolu_assistant_timeline WHERE kind='dispatch_card'").Scan(&cards); err != nil || cards != 6 {
		t.Fatal(cards, err)
	}
	result := []byte(fmt.Sprintf(`{"delegation_id":%q,"round":1}`, id))
	v, err := s.call(ctx, next, "", "agent_result", result)
	if err != nil || v.(assistant.DispatchState).Summary != "result 1" {
		t.Fatal(v, err)
	}
	if _, err = s.bot.NewTopic(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err = s.call(ctx, dispatchReply(t, a, "修复一下"), "", "agent_continue", follow); err == nil {
		t.Fatal("cross-topic access")
	}
}

func TestDelegationRecovery(t *testing.T) {
	a := testApp(t)
	ctx := t.Context()
	data := a.Execution.DataDir
	st := a.Execution.Store
	for _, id := range []string{"uncertain", "complete"} {
		r, err := a.Assistant.ReserveDispatch(ctx, assistant.DispatchSource{Text: "check"}, id, assistant.DispatchState{DelegationID: id, Round: 1, Status: "starting", EnvironmentID: "local"})
		if err != nil {
			t.Fatal(err)
		}
		if err = st.ReserveCreation(ctx, r.Request, "fingerprint"); err != nil {
			t.Fatal(err)
		}
		if id == "complete" {
			if err = st.SaveCreatedSession(ctx, r.Request, model.Session{ID: "target", Provider: "codex", Cwd: t.TempDir()}, nil); err != nil {
				t.Fatal(err)
			}
			raw, _ := json.Marshal(session.RunOverview{ID: r.Request, Session: "target", Summary: "verified", Status: "completed"})
			if err = st.SaveRunReceipt(ctx, store.RunReceipt{Session: "target", ID: r.Request, Snapshot: raw, Admitted: 1}); err != nil {
				t.Fatal(err)
			}
		}
	}
	a.Close()
	for range 2 {
		b, err := openApp(data, t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		b.delegations.wg.Wait()
		rows, err := b.Assistant.Dispatches(ctx, 0, "", 0, "")
		items, _, e := b.Assistant.ListTimeline(ctx, 0, 20)
		b.Close()
		if err != nil || e != nil || len(items) != 6 || len(rows) != 2 || rows[0].State.Summary != "verified" || rows[1].State.Status != "unknown" {
			t.Fatal(rows, items, err, e)
		}
	}
}

func TestDispatchStatusProjection(t *testing.T) {
	q := []session.ChatQuestion{{Question: "Which file?"}}
	for _, tc := range []struct {
		state           session.ChatState
		status, summary string
	}{
		{session.ChatState{Busy: true, Status: "starting"}, "starting", ""},
		{session.ChatState{Busy: true, Approvals: []session.ChatApproval{{Title: "Allow?"}}}, "approval", "Allow?"},
		{session.ChatState{Busy: true, Approvals: []session.ChatApproval{{Questions: q}}}, "question", "Which file?"},
		{session.ChatState{Busy: true, Entries: []session.HistoryEntry{{Delivery: "async", Questions: q}}}, "question", "Which file?"},
		{session.ChatState{Busy: true, Entries: []session.HistoryEntry{{Delivery: "async", Questions: q, QuestionStatus: "accepted"}}}, "running", ""},
		{session.ChatState{Status: "interrupted"}, "stopped", ""},
		{session.ChatState{Status: "failed", Error: "denied"}, "failed", "denied"},
		{session.ChatState{Status: "completed", TurnID: "new", Entries: []session.HistoryEntry{{Kind: "assistant", Text: "old", TurnID: "previous"}}}, "completed", ""},
	} {
		d := assistant.DispatchState{}
		projectDispatch(&d, tc.state)
		if d.Status != tc.status || d.Summary != tc.summary {
			t.Errorf("%+v: got %+v", tc, d)
		}
	}
}

func TestDispatchDeletedSourceCannotDeliver(t *testing.T) {
	a := testApp(t)
	ctx := t.Context()
	src, err := a.Assistant.DispatchOrigin(ctx, dispatchReply(t, a, "inspect"))
	if err != nil {
		t.Fatal(err)
	}
	r, err := a.Assistant.ReserveDispatch(ctx, src, "op", assistant.DispatchState{DelegationID: "id", Round: 1})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = a.Execution.Store.DB.Exec("DELETE FROM yolu_assistant_timeline WHERE id=?", src.ID); err != nil {
		t.Fatal(err)
	}
	r.State.Summary = "late reply"
	if err = a.Assistant.SaveDispatch(ctx, r, true); err != nil {
		t.Fatal(err)
	}
	items, _, err := a.Assistant.ListTimeline(ctx, 0, 20)
	if err != nil || len(items) != 2 || items[1].Payload.Dispatch.Summary != "" {
		t.Fatal(items, err)
	}
}
