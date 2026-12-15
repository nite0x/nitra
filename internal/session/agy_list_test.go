package session

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/model"
)

type blockedList struct {
	*trackedACPClient
	release chan struct{}
}

func (c *blockedList) Call(ctx context.Context, m string, p, out any) error {
	if m == "session/list" {
		select {
		case <-c.release:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return c.trackedACPClient.Call(ctx, m, p, out)
}
func TestAgyListReadersShareColdDiscovery(t *testing.T) {
	a := testApp(t)
	c := &blockedList{newTrackedACPClient(t.TempDir(), "seed"), make(chan struct{})}
	c.listSessions = []acp.SessionSummary{{SessionID: "remote", Cwd: c.cwd, Title: "From native list"}}
	var opens atomic.Int32
	a.openAgy = func(context.Context, ...string) (acp.Client, acp.InitializeResult, error) {
		opens.Add(1)
		return c, acp.InitializeResult{}, nil
	}
	if _, err := a.listAgy(t.Context(), sessionScope{}, false, true); !errors.Is(err, errAgyListPending) {
		t.Fatal(err)
	}
	if _, err := a.listAgy(t.Context(), sessionScope{}, true, true); !errors.Is(err, errAgyListPending) {
		t.Fatal(err)
	}
	close(c.release)
	rows, err := a.listAgy(t.Context(), sessionScope{}, false, false)
	if err != nil || rows["remote"].Provider != model.ProviderAgy || opens.Load() != 1 {
		t.Fatalf("discovery result: %+v, %v, opens=%d", rows, err, opens.Load())
	}
	if rows, err = a.listAgy(t.Context(), sessionScope{cwd: t.TempDir()}, false, true); err != nil || len(rows) != 0 || opens.Load() != 1 {
		t.Fatal("cached scope started a new scan or leaked a result")
	}
}
func TestAgyListShutdownClosesDetachedProcess(t *testing.T) {
	a := testApp(t)
	c := &blockedList{newTrackedACPClient(t.TempDir(), "seed"), make(chan struct{})}
	a.openAgy = func(context.Context, ...string) (acp.Client, acp.InitializeResult, error) {
		return c, acp.InitializeResult{}, nil
	}
	if _, err := a.listAgy(t.Context(), sessionScope{}, false, true); !errors.Is(err, errAgyListPending) {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() { a.closeAgyList(); close(done) }()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("shutdown blocked on list")
	}
	if !c.closed.Load() {
		t.Fatal("list process retained")
	}
}
