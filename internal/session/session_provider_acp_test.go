package session

import (
	"context"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/model"
)

type slowACPCreateClient struct {
	*fakeACPClient
	delay    time.Duration
	attempts atomic.Int32
	closed   atomic.Bool
	started  chan struct{}
}

func (c *slowACPCreateClient) Call(ctx context.Context, method string, params, out any) error {
	if method == "session/new" {
		c.attempts.Add(1)
		if c.started != nil {
			select {
			case c.started <- struct{}{}:
			default:
			}
		}
		timer := time.NewTimer(c.delay)
		defer timer.Stop()
		select {
		case <-timer.C:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return c.fakeACPClient.Call(ctx, method, params, out)
}

func (c *slowACPCreateClient) Close() { c.closed.Store(true) }

func TestACPColdCreationSurvivesTwentySeconds(t *testing.T) {
	for _, provider := range []string{model.ProviderAgy, model.ProviderCursor} {
		t.Run(provider, func(t *testing.T) {
			t.Parallel()
			a, q, _, _ := chatFixture(t)
			client := &slowACPCreateClient{fakeACPClient: newFakeACPClient(q.Path), delay: 21 * time.Second}
			open := func(context.Context, ...string) (acp.Client, acp.InitializeResult, error) {
				return client, acp.InitializeResult{}, nil
			}
			a.openAgy, a.openCursor = open, open
			input := CreateSessionInput{Provider: provider, Cwd: q.Path, Project: q.ProjectID, Text: "hello", RequestID: "cold-create"}
			result, err := a.CreateSession(context.Background(), input)
			if err != nil || result.Status != 202 || result.SessionID != client.sessionID {
				t.Fatalf("cold creation failed: %+v %v", result, err)
			}
			awaitSessionRun(t, a, result.SessionID, func(s ChatState) bool { return s.Status == "running" })
			if client.closed.Load() {
				t.Fatal("creating connection was closed before the first turn finished")
			}
			retry, err := a.CreateSession(context.Background(), input)
			if err != nil || retry.Status != 200 || retry.SessionID != result.SessionID || client.attempts.Load() != 1 {
				t.Fatalf("creation retry was not idempotent: %+v %v; attempts=%d", retry, err, client.attempts.Load())
			}
			client.promptGate <- acp.PromptResult{StopReason: "end_turn"}
			awaitSessionRun(t, a, result.SessionID, func(s ChatState) bool { return !s.Busy })
			client.mu.Lock()
			defer client.mu.Unlock()
			if strings.Count(strings.Join(client.calls, ","), "session/prompt") != 1 {
				t.Fatalf("first prompt was not sent exactly once: %v", client.calls)
			}
		})
	}
}

func TestACPCreationDeadlineRecordsUnsentMessageAndPreventsReplay(t *testing.T) {
	a, q, _, _ := chatFixture(t)
	client := &slowACPCreateClient{fakeACPClient: newFakeACPClient(q.Path), delay: time.Hour}
	a.openAgy = func(context.Context, ...string) (acp.Client, acp.InitializeResult, error) {
		return client, acp.InitializeResult{}, nil
	}
	input := CreateSessionInput{Provider: model.ProviderAgy, Cwd: q.Path, Text: "hello", RequestID: "timed-out-create"}
	startup, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	run, status, err := a.startACPSession(startup, input.Provider, input.RequestID, creationFingerprint(input), input, executionContext{plan: model.LaunchPlan{Cwd: q.Path}})
	if run != nil || status != 503 || err == nil || !strings.Contains(err.Error(), "首条消息尚未发送") {
		t.Fatalf("unexpected startup timeout: run=%v status=%d error=%v", run, status, err)
	}
	if !client.closed.Load() {
		t.Fatal("timed-out creating connection was not closed")
	}
	if _, err := a.CreateSession(context.Background(), input); err == nil || !strings.Contains(err.Error(), errAgyCreationTimeout.Error()) {
		t.Fatalf("uncertain creation was retried: %v", err)
	}
	if status, raw := call(t, a, "GET", "/api/session-creations/"+input.RequestID, nil); status != 503 || !strings.Contains(string(raw), agyCreationTimeoutCode) {
		t.Fatalf("lost timeout response: %d %s", status, raw)
	}
	if status, raw := call(t, a, "GET", "/api/session-creations/unknown", nil); status != 409 || !strings.Contains(string(raw), "creation_uncertain") {
		t.Fatalf("unknown receipt: %d %s", status, raw)
	}
	if client.attempts.Load() != 1 {
		t.Fatalf("duplicate creation: %d attempts", client.attempts.Load())
	}
	client.mu.Lock()
	defer client.mu.Unlock()
	if len(client.calls) != 0 {
		t.Fatalf("timed-out creation sent more requests: %v", client.calls)
	}
}

func TestACPColdCreationCanceledOnShutdown(t *testing.T) {
	a, q, _, _ := chatFixture(t)
	client := &slowACPCreateClient{
		fakeACPClient: newFakeACPClient(q.Path), delay: time.Hour, started: make(chan struct{}, 1),
	}
	a.openAgy = func(context.Context, ...string) (acp.Client, acp.InitializeResult, error) {
		return client, acp.InitializeResult{}, nil
	}
	input := CreateSessionInput{Provider: model.ProviderAgy, Cwd: q.Path, Project: q.ProjectID, Text: "hello", RequestID: "shutdown-create"}
	done := make(chan error, 1)
	go func() {
		_, err := a.CreateSession(context.Background(), input)
		done <- err
	}()
	select {
	case <-client.started:
	case <-time.After(5 * time.Second):
		t.Fatal("creation did not reach the provider")
	}
	a.CloseChats()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("shutdown did not cancel pending creation")
		}
	case <-time.After(time.Second):
		t.Fatal("creation did not stop after shutdown")
	}
	if !client.closed.Load() || client.attempts.Load() != 1 {
		t.Fatalf("shutdown did not close the single creating connection: closed=%v attempts=%d", client.closed.Load(), client.attempts.Load())
	}
	if _, err := a.CreateSession(context.Background(), input); err == nil || !strings.Contains(err.Error(), errCreationUncertain.Error()) {
		t.Fatalf("shutdown lost the uncertain creation receipt: %v", err)
	}
}

type deadlineRecordingACPClient struct {
	*fakeACPClient
	loadDeadline chan time.Duration
}

func (c *deadlineRecordingACPClient) Call(ctx context.Context, method string, params, out any) error {
	if method == "session/load" {
		var remaining time.Duration
		if deadline, ok := ctx.Deadline(); ok {
			remaining = time.Until(deadline)
		}
		select {
		case c.loadDeadline <- remaining:
		default:
		}
	}
	return c.fakeACPClient.Call(ctx, method, params, out)
}

func TestAgySessionLoadUsesColdBootTimeoutBudget(t *testing.T) {
	a, q, _, _ := chatFixture(t)
	record := model.Session{ID: "agy-cold-load", Provider: model.ProviderAgy, Name: "Cold load", Cwd: q.Path, Source: model.ProviderAgy}
	if err := a.Execution.Store.SaveSession(record); err != nil {
		t.Fatal(err)
	}
	client := &deadlineRecordingACPClient{
		fakeACPClient: newFakeACPClient(q.Path),
		loadDeadline:  make(chan time.Duration, 2),
	}
	client.sessionID = record.ID
	a.openAgy = func(context.Context, ...string) (acp.Client, acp.InitializeResult, error) {
		return client, acp.InitializeResult{}, nil
	}

	if _, err := a.readACPSessionHistory(context.Background(), record); err != nil {
		t.Fatalf("readACPSessionHistory failed: %v", err)
	}
	historyBudget := <-client.loadDeadline
	if historyBudget < 40*time.Second || historyBudget > agyHistoryLoadTimeout+time.Second {
		t.Fatalf("expected Antigravity history load budget near %v, got %v", agyHistoryLoadTimeout, historyBudget)
	}
	// Evict the connection warmed by history load so StartTurn exercises cold session/load.
	a.acpIdle.evict(record.ID)

	state, status, err := a.StartTurn(context.Background(), record.ID, StartTurnInput{
		Text:      "follow up",
		RequestID: "agy-follow-up",
	})
	if err != nil || status != 202 || state.ID != "agy-follow-up" {
		t.Fatalf("StartTurn failed: status=%d state=%+v err=%v", status, state, err)
	}
	select {
	case resumeBudget := <-client.loadDeadline:
		if resumeBudget < 60*time.Second || resumeBudget > agySessionLoadTimeout+time.Second {
			t.Fatalf("expected Antigravity resume load budget near %v, got %v", agySessionLoadTimeout, resumeBudget)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("StartTurn did not invoke session/load")
	}
	client.promptGate <- acp.PromptResult{StopReason: "end_turn"}
	awaitSessionRun(t, a, record.ID, func(s ChatState) bool { return !s.Busy })
}
