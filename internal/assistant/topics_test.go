package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/codex"
)

type topicProvider struct {
	*fakeCodexClient
	expired bool
	ready   chan struct{}
}

func (f *topicProvider) Call(ctx context.Context, method string, params, out any) error {
	if f.expired && method == "thread/resume" {
		return errors.New("expired")
	}
	err := f.fakeCodexClient.Call(ctx, method, params, out)
	if method == "turn/start" {
		close(f.ready)
	}
	return err
}
func beginTopic(t *testing.T, s *Service, text string, expired bool) *topicProvider {
	t.Helper()
	f := &topicProvider{&fakeCodexClient{events: make(chan codex.Event, 8)}, expired, make(chan struct{})}
	s.openCodex = func(context.Context) (codex.LiveClient, error) { return f, nil }
	if _, _, err := s.SendMessage(t.Context(), text); err != nil {
		t.Fatal(err)
	}
	select {
	case <-f.ready:
	case <-time.After(4 * time.Second):
		t.Fatal("provider did not start", s.LiveSnapshot())
	}
	return f
}
func finishTopic(t *testing.T, s *Service, f *topicProvider) {
	t.Helper()
	f.events <- codex.Event{Method: "turn/completed", Params: json.RawMessage(`{"turn":{"id":"turn-1","status":"completed"}}`)}
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	for st := s.LiveSnapshot(); st.Busy; st = s.LiveSnapshot() {
		if _, ok := s.WaitChange(ctx, st.Revision); !ok {
			t.Fatal("timed out")
		}
	}
	if st := s.LiveSnapshot(); st.Status != "completed" {
		t.Fatal(st)
	}
}
func TestTopicProviderContextAndRecovery(t *testing.T) {
	root := newTestService(t)
	ctx := t.Context()
	a, b := root.ForTopic(WithTopic(ctx, 41)), root.ForTopic(WithTopic(ctx, 42))
	if _, _, err := root.UpsertMemory(ctx, MemoryUpsertInput{Title: "style", Content: "shared-preference", Source: "manual", Category: "preference"}); err != nil {
		t.Fatal(err)
	}
	fa := beginTopic(t, a, "temporary-A-775", false)
	fa.events <- codex.Event{Method: "item/agentMessage/delta", Params: json.RawMessage(`{"delta":"alpha-only"}`)}
	fa.events <- codex.Event{Method: "item/started", Params: json.RawMessage(`{"item":{"type":"mcpToolCall","id":"t1","tool":"list_projects","arguments":{"password":"private-data"}}}`)}
	fb := beginTopic(t, b, "temporary-B-661", false)
	if fa.startParams["cwd"] == fb.startParams["cwd"] {
		t.Fatal("shared work directory")
	}
	instructions := fb.startParams["developerInstructions"].(string)
	file, err := os.ReadFile(filepath.Join(fb.startParams["cwd"].(string), "AGENTS.md"))
	if err != nil || strings.Contains(instructions+string(file), "temporary-A-775") || !strings.Contains(instructions, "shared-preference") {
		t.Fatal("unexpected B request", err)
	}
	if err := root.EditTopic(WithTopic(ctx, 41), "delete", ""); err == nil {
		t.Fatal("deleted a busy topic")
	}
	if err := root.EditTopic(WithTopic(ctx, 41), "rename", "Personal"); err != nil {
		t.Fatal(err)
	}
	fb.events <- codex.Event{Method: "item/agentMessage/delta", Params: json.RawMessage(`{"delta":"bravo-only"}`)}
	finishTopic(t, b, fb)
	finishTopic(t, a, fa)
	if strings.Contains(root.BuildSystemPrompt(ctx, true), "temporary-") {
		t.Fatal("legacy provider inherited a named topic")
	}
	if b.LiveSnapshot().StreamText != "bravo-only" || a.LiveSnapshot().StreamText != "alpha-only" || len(b.LiveSnapshot().Tools) != 0 || len(a.LiveSnapshot().Tools) != 1 || strings.Contains(a.LiveSnapshot().Tools[0].Input, "private-data") {
		t.Fatal("incorrect tool/stream routing")
	}
	if _, err = b.MarkRead(ctx, 0); err != nil {
		t.Fatal(err)
	}
	list, err := root.Topics(ctx, "775", 0, nil)
	if err != nil || len(list) != 1 || !list[0].Unread || list[0].Title != "Personal" {
		t.Fatal(list, err)
	}
	again := beginTopic(t, a, "continue", true)
	rebuilt := again.startParams["developerInstructions"].(string)
	if !strings.Contains(rebuilt, "temporary-A-775") || strings.Contains(rebuilt, "temporary-B-661") {
		t.Fatal("wrong context on expired session")
	}
	finishTopic(t, a, again)
	if err := root.EditTopic(WithTopic(ctx, 41), "clear", ""); err != nil {
		t.Fatal(err)
	}
	if rows, _, err := a.ListTimeline(ctx, 0, 60); err != nil || len(rows) != 0 {
		t.Fatal(rows, err)
	}
	if rows, _, err := b.ListTimeline(ctx, 0, 60); err != nil || len(rows) != 2 {
		t.Fatal(rows, err)
	}
	if p, err := a.GetProfile(ctx); err != nil || p.ActiveSegmentID != "" || p.MemoryCount != 1 {
		t.Fatal(p, err)
	}
}

func TestTopicDispatchLifecycle(t *testing.T) {
	s := newTestService(t)
	a, b := WithTopic(t.Context(), 101), WithTopic(t.Context(), 102)
	reserve := func(ctx context.Context, key string) DispatchRound {
		src, err := s.DispatchOrigin(ctx, 0)
		if err != nil {
			t.Fatal(err)
		}
		src.Text = "inspect " + key
		r, err := s.ReserveDispatch(ctx, src, "manual/"+key, DispatchState{DelegationID: key, Round: 1, Status: "starting", Title: key, SessionID: key})
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	first := reserve(a, "one")
	second := reserve(b, "two")
	if err := s.EditTopic(a, "clear", ""); err == nil {
		t.Fatal("removed live dispatch")
	}
	if err := s.EditTopic(a, "pin", ""); err != nil {
		t.Fatal(err)
	}
	first.State.Status = "completed"
	first.State.Summary = "summary-A"
	for range 2 {
		if err := s.SaveDispatch(t.Context(), first, true); err != nil {
			t.Fatal(err)
		}
	}
	rows, _, err := s.ListTimeline(a, 0, 20)
	if err != nil || len(rows) != 2 || rows[1].ID != first.Card || rows[1].Payload.Dispatch.Summary != "summary-A" {
		t.Fatal(rows, err)
	}
	if topics, err := s.Topics(t.Context(), "", 0, nil); err != nil || len(topics) != 2 || !topics[0].Pinned || !topics[1].Busy {
		t.Fatal(topics, err)
	}
	if err = s.EditTopic(a, "unpin", ""); err != nil {
		t.Fatal(err)
	}
	if err = s.EditTopic(a, "delete", ""); err != nil {
		t.Fatal(err)
	}
	if rows, _, err = s.ListTimeline(b, 0, 20); err != nil || len(rows) != 2 || rows[1].ID != second.Card || rows[1].Payload.Dispatch.Summary != "" {
		t.Fatal(rows, err)
	}
}

func TestTopicLateTitleAndRelease(t *testing.T) {
	root := newTestService(t)
	ctx := WithTopic(t.Context(), 700)
	release := root.HoldTopic(ctx)
	started, finish := make(chan struct{}), make(chan struct{})
	root.Deps.Title = func(ctx context.Context, _, _, _ string) (string, error) {
		close(started)
		select {
		case <-finish:
			return "generated", nil
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}
	child := root.ForTopic(ctx)
	child.Deps.Title = root.Deps.Title
	f := beginTopic(t, child, "first message", false)
	<-started
	if err := root.EditTopic(ctx, "rename", "chosen"); err != nil {
		t.Fatal(err)
	}
	release()
	if root.ForTopic(ctx) != child {
		t.Fatal("orphaned live session")
	}
	close(finish)
	child.titles.Wait()
	child.mu.Lock()
	done := child.run.finished
	child.mu.Unlock()
	finishTopic(t, child, f)
	<-done
	topics, err := root.Topics(ctx, "", 0, nil)
	if err != nil || len(topics) != 1 || topics[0].Title != "chosen" {
		t.Fatal(topics, err)
	}
}

func TestTopicPageAndRestart(t *testing.T) {
	s := newTestService(t)
	ctx := t.Context()
	for id := int64(1); id <= 43; id++ {
		r, err := s.ReserveDispatch(ctx, DispatchSource{Topic: id, Text: "query " + time.Unix(id, 0).String()}, "manual/"+time.Unix(id, 0).String(), DispatchState{DelegationID: time.Unix(id, 0).String(), Round: 1})
		if err != nil {
			t.Fatal(err)
		}
		if err = s.SaveDispatch(ctx, r, true); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.EditTopic(WithTopic(ctx, 1), "pin", ""); err != nil {
		t.Fatal(err)
	}
	s.Close()
	restored := New(s.Store, s.DataDir, s.MCPCommand, s.Deps)
	defer restored.Close()
	first, err := restored.Topics(ctx, "", 0, nil)
	if err != nil || len(first) != 40 || first[0].ID != 1 {
		t.Fatal(err, len(first))
	}
	next, err := restored.Topics(ctx, "", 40, nil)
	if err != nil || len(next) != 3 {
		t.Fatal(err, len(next))
	}
	seen := map[int64]bool{}
	for _, row := range append(first, next...) {
		if seen[row.ID] {
			t.Fatal("duplicate topic")
		}
		seen[row.ID] = true
	}
}
