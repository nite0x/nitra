package memory

import (
	"context"
	"testing"
	"time"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/store"
)

func TestAuthorizationRespectsDatabaseDeadlineAndRevocation(t *testing.T) {
	db, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	// Hold the sole metadata connection: authorization must be cancellable before
	// a provider can be launched, without bypassing the project binding check.
	conn, err := db.DB.Conn(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	service := New("missing-core", t.TempDir(), db.SessionBindingsContext)
	for _, revoke := range []bool{false, true} {
		grant := service.Issue(t.Context(), model.SessionProjectBinding{ProjectID: "p", Directory: t.TempDir()}, false)
		grant.Activate("session", "turn")
		ctx, cancel := context.WithTimeout(t.Context(), 80*time.Millisecond)
		if revoke {
			time.AfterFunc(10*time.Millisecond, grant.Close)
		}
		started := time.Now()
		_, problem := service.Call(ctx, grant.Token(), Call{Search: &SearchInput{Query: "marker"}})
		cancel()
		grant.Close()
		if problem == nil {
			t.Fatal("busy metadata store bypassed authorization")
		}
		if time.Since(started) > time.Second {
			t.Fatal("authorization exceeded caller budget")
		}
	}
}

func TestAuthorizationSharesProviderDeadline(t *testing.T) {
	var remaining time.Duration
	service := New("missing-core", t.TempDir(), func(ctx context.Context, _ string) ([]model.SessionProjectBinding, error) {
		deadline, ok := ctx.Deadline()
		if !ok {
			t.Fatal("authorization has no deadline")
		}
		remaining = time.Until(deadline)
		return nil, nil
	})
	grant := service.Issue(t.Context(), model.SessionProjectBinding{}, false)
	defer grant.Close()
	grant.Activate("session", "turn")
	service.Call(t.Context(), grant.Token(), Call{Search: &SearchInput{Query: "marker"}})
	if remaining <= 0 || remaining > 8*time.Second {
		t.Fatalf("invalid budget: %v", remaining)
	}
}
