package issue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/store"
)

type fixtureSource struct {
	sync          func(context.Context, SyncRequest) (SyncPage, error)
	comments      []Comment
	writes        int
	transitions   int
	writeErr      error
	transitionErr error
}

func (f *fixtureSource) Describe() Descriptor {
	return Descriptor{ID: "fixture", Name: "Fixture source", Version: "1", ProtocolVersion: 1, Capabilities: []string{Read, IncrementalSync, CommentsRead, CommentsWrite, Transition}}
}
func (f *fixtureSource) ValidateConnection(context.Context, Connection) (Validation, error) {
	return Validation{Account: UserRef{ID: "user"}}, nil
}
func (f *fixtureSource) ListScopes(context.Context, Connection) ([]Scope, error) {
	return []Scope{{ExternalID: "repo", Kind: "repository", Name: "Repository"}}, nil
}
func (f *fixtureSource) SyncIssues(ctx context.Context, _ Connection, r SyncRequest) (SyncPage, error) {
	return f.sync(ctx, r)
}
func (f *fixtureSource) GetIssue(context.Context, Connection, string) (Issue, error) {
	return Issue{}, &ProviderError{Status: 404}
}
func (f *fixtureSource) ListComments(context.Context, Connection, string) ([]Comment, error) {
	return f.comments, nil
}
func (f *fixtureSource) CreateComment(_ context.Context, _ Connection, _ string, body string) (Comment, error) {
	f.writes++
	if f.writeErr != nil {
		return Comment{}, f.writeErr
	}
	v := Comment{ID: "comment", Body: body, CreatedAt: "2026-01-01T00:00:00Z"}
	f.comments = append(f.comments, v)
	return v, nil
}
func (f *fixtureSource) TransitionIssue(_ context.Context, _ Connection, _ string, status string) (Issue, error) {
	f.transitions++
	return Issue{Status: status}, f.transitionErr
}
func testIssue(id string) Issue {
	return Issue{ExternalID: id, Identifier: id, Title: "Issue " + id, Description: "Requirement", Status: "open", RemoteStatus: "Todo", CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-02T00:00:00Z"}
}
func issueTestService(t *testing.T, provider *fixtureSource) (*Service, Connection, Scope) {
	t.Helper()
	db, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	tx, err := db.DB.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err = store.MigrateIssues(tx); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	s := New(db, t.TempDir())
	t.Cleanup(s.Close)
	if err = s.Registry.Register(provider); err != nil {
		t.Fatal(err)
	}
	c, err := s.SaveConnection(context.Background(), Connection{ProviderID: "fixture", Name: "Source", Enabled: true, Config: map[string]any{}}, "")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := s.SaveScope(context.Background(), Scope{ConnectionID: c.ID, ExternalID: "repo", Kind: "repository", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	return s, c, scope
}
func TestSyncCommitsCursorWithDataAndResumesInterruptedPage(t *testing.T) {
	ctx := context.Background()
	attempt := 0
	provider := &fixtureSource{}
	provider.sync = func(_ context.Context, r SyncRequest) (SyncPage, error) {
		attempt++
		switch r.Cursor {
		case "":
			return SyncPage{Issues: []Issue{testIssue("A")}, NextCursor: "page2"}, nil
		case "page2":
			if attempt == 2 {
				return SyncPage{Issues: []Issue{testIssue("B"), {ExternalID: "bad", Title: ""}}}, nil
			}
			return SyncPage{Issues: []Issue{testIssue("A"), testIssue("B")}}, nil
		}
		return SyncPage{}, errors.New("unexpected cursor")
	}
	s, c, scope := issueTestService(t, provider)
	if err := s.Sync(ctx, c.ID); err == nil {
		t.Fatal("invalid page should fail")
	}
	records, err := s.Search(ctx, Filter{})
	if err != nil || len(records) != 1 {
		t.Fatalf("failed page was partially saved: %v %v", records, err)
	}
	states, _ := s.SyncStates(ctx)
	if states[0].Cursor != "page2" || states[0].Status != "error" {
		t.Fatalf("cursor did not retain committed page: %+v", states[0])
	}
	if err = s.Sync(ctx, c.ID); err != nil {
		t.Fatal(err)
	}
	records, _ = s.Search(ctx, Filter{})
	if len(records) != 2 || attempt != 3 {
		t.Fatalf("resume duplicated or restarted data: %d records %d calls", len(records), attempt)
	}
	states, _ = s.SyncStates(ctx)
	if states[0].Cursor != "" || states[0].Since == "" || states[0].Status != "idle" {
		t.Fatalf("final state %+v", states[0])
	}
	// A periodic complete reconciliation marks disappeared records unavailable,
	// while keeping their durable identity and cached requirements.
	_, err = s.Store.DB.Exec("UPDATE issue_sync_states SET last_full_sync_at='' WHERE scope_id=?", scope.ID)
	if err != nil {
		t.Fatal(err)
	}
	provider.sync = func(_ context.Context, r SyncRequest) (SyncPage, error) {
		if r.Since != "" {
			t.Fatal("full reconciliation used incremental filter")
		}
		return SyncPage{Issues: []Issue{testIssue("B")}}, nil
	}
	if err = s.Sync(ctx, c.ID); err != nil {
		t.Fatal(err)
	}
	a, err := s.Get(ctx, issueID(c.ID, "A"))
	if err != nil || a.Available {
		t.Fatalf("missing record was destroyed or remained available: %+v %v", a, err)
	}
}
func TestScopeOverlapAndSearchAreIdempotent(t *testing.T) {
	provider := &fixtureSource{sync: func(context.Context, SyncRequest) (SyncPage, error) {
		i := testIssue("shared")
		i.Title = "literal 100%_done"
		return SyncPage{Issues: []Issue{i}}, nil
	}}
	s, c, _ := issueTestService(t, provider)
	_, err := s.SaveScope(context.Background(), Scope{ConnectionID: c.ID, ExternalID: "second", Kind: "repository", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err = s.Sync(context.Background(), c.ID); err != nil {
			t.Fatal(err)
		}
	}
	issues, err := s.Search(context.Background(), Filter{Search: "%_"})
	if err != nil || len(issues) != 1 {
		t.Fatalf("overlap dedupe/literal search failed: %+v %v", issues, err)
	}
	var links int
	if err = s.Store.DB.QueryRow("SELECT count(*) FROM issue_scope_links").Scan(&links); err != nil || links != 2 {
		t.Fatalf("scope memberships %d %v", links, err)
	}
}
func TestSyncCancellationPreservesCheckpoint(t *testing.T) {
	started := make(chan struct{})
	provider := &fixtureSource{}
	provider.sync = func(ctx context.Context, r SyncRequest) (SyncPage, error) {
		if r.Cursor == "" {
			return SyncPage{Issues: []Issue{testIssue("saved")}, NextCursor: "next"}, nil
		}
		close(started)
		<-ctx.Done()
		return SyncPage{}, ctx.Err()
	}
	s, c, _ := issueTestService(t, provider)
	done := make(chan error, 1)
	go func() { done <- s.Sync(context.Background(), c.ID) }()
	<-started
	s.CancelSync(c.ID)
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel error %v", err)
	}
	states, _ := s.SyncStates(context.Background())
	if states[0].Cursor != "next" || states[0].Status != "canceled" {
		t.Fatalf("lost cancellation checkpoint: %+v", states[0])
	}
}
func TestWritebackRequiresExplicitConnectionPermissionAndDeduplicates(t *testing.T) {
	provider := &fixtureSource{sync: func(context.Context, SyncRequest) (SyncPage, error) {
		return SyncPage{Issues: []Issue{testIssue("A")}}, nil
	}}
	s, c, _ := issueTestService(t, provider)
	if err := s.Sync(context.Background(), c.ID); err != nil {
		t.Fatal(err)
	}
	id := issueID(c.ID, "A")
	if _, err := s.Writeback(context.Background(), id, "Result", ""); err == nil || provider.writes != 0 {
		t.Fatal("write permission was bypassed")
	}
	c.AllowWrite = true
	if _, err := s.SaveConnection(context.Background(), c, ""); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := s.Writeback(context.Background(), id, "Result\n<!-- yolu-delivery:1 -->", "completed"); err != nil {
			t.Fatal(err)
		}
	}
	if provider.writes != 1 {
		t.Fatalf("duplicate comment writes %d", provider.writes)
	}
	if _, err := s.Comments(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	provider.comments = nil
	cached, err := s.CachedComments(context.Background(), id)
	if err != nil || len(cached) != 1 {
		t.Fatalf("offline comments unavailable %v %v", cached, err)
	}
}
func TestCredentialsNeverPersistOrAppearInResponses(t *testing.T) {
	provider := &fixtureSource{sync: func(context.Context, SyncRequest) (SyncPage, error) { return SyncPage{}, nil }}
	s, c, _ := issueTestService(t, provider)
	t.Setenv("NITRA_ISSUE_TEST_SECRET", "do-not-persist-me")
	c.CredentialRef = "env:NITRA_ISSUE_TEST_SECRET"
	if _, err := s.SaveConnection(context.Background(), c, ""); err != nil {
		t.Fatal(err)
	}
	withSecret, _, err := s.credentialConnection(context.Background(), c.ID)
	if err != nil || withSecret.Token != "do-not-persist-me" {
		t.Fatal("environment reference did not resolve")
	}
	raw, _ := json.Marshal(withSecret)
	if strings.Contains(string(raw), "do-not-persist-me") {
		t.Fatal("ephemeral credential leaked in JSON")
	}
	var config, ref string
	if err = s.Store.DB.QueryRow("SELECT config,credential_ref FROM issue_source_connections WHERE id=?", c.ID).Scan(&config, &ref); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(config+ref, "do-not-persist-me") {
		t.Fatal("secret was persisted")
	}
	c.Config = map[string]any{"nested": map[string]any{"api_token": "bad"}}
	if _, err = s.SaveConnection(context.Background(), c, ""); err == nil {
		t.Fatal("plaintext configuration secret accepted")
	}
	mux := http.NewServeMux()
	s.RegisterRoutes(mux)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/issue-connections", nil))
	if rec.Code != 200 || strings.Contains(rec.Body.String(), "do-not-persist-me") {
		t.Fatalf("credential leaked: %d %s", rec.Code, rec.Body.String())
	}
}
func TestIssueMigrationRollbackAndReopen(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	tx, _ := db.Begin()
	if err = store.MigrateIssues(tx); err != nil {
		t.Fatal(err)
	}
	tx.Rollback()
	var count int
	if err = db.QueryRow("SELECT count(*) FROM sqlite_master WHERE name='issues'").Scan(&count); err != nil || count != 0 {
		t.Fatal("migration rollback left partial schema")
	}
	for range 2 {
		tx, _ = db.Begin()
		if err = store.MigrateIssues(tx); err != nil {
			t.Fatal(err)
		}
		if err = tx.Commit(); err != nil {
			t.Fatal(err)
		}
	}
}
func TestRepeatedCursorFailsWithoutInfinitePagination(t *testing.T) {
	var calls atomic.Int32
	provider := &fixtureSource{sync: func(context.Context, SyncRequest) (SyncPage, error) {
		calls.Add(1)
		return SyncPage{Issues: []Issue{testIssue("A")}, NextCursor: "same"}, nil
	}}
	s, c, _ := issueTestService(t, provider)
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := s.Sync(ctx, c.ID); err == nil || calls.Load() != 2 {
		t.Fatalf("cursor loop not rejected: %v %d", err, calls.Load())
	}
}

func TestWritebackPreservesAcknowledgedCommentAndMarksUncertainMutation(t *testing.T) {
	provider := &fixtureSource{sync: func(context.Context, SyncRequest) (SyncPage, error) {
		return SyncPage{Issues: []Issue{testIssue("A")}}, nil
	}}
	s, c, _ := issueTestService(t, provider)
	c.AllowWrite = true
	if _, err := s.SaveConnection(context.Background(), c, ""); err != nil {
		t.Fatal(err)
	}
	if err := s.Sync(context.Background(), c.ID); err != nil {
		t.Fatal(err)
	}
	provider.transitionErr = &ProviderError{Status: 500}
	result, err := s.Writeback(context.Background(), issueID(c.ID, "A"), "Acknowledged comment", "closed")
	var uncertain *UncertainWriteError
	if result.Comment == nil || result.Comment.ID != "comment" || !errors.As(err, &uncertain) {
		t.Fatalf("partial result/uncertainty lost: %+v %v", result, err)
	}
	if err = mutationError(&ProviderError{Status: 403}, ""); errors.As(err, &uncertain) {
		t.Fatal("proven authorization rejection marked uncertain")
	}
	if err = mutationError(errors.New("network lost secret-token"), "secret-token"); !errors.As(err, &uncertain) || strings.Contains(err.Error(), "secret-token") {
		t.Fatal("uncertain network outcome not safely reported")
	}
}

func TestScheduledSyncHonorsEachScopesBackoff(t *testing.T) {
	seen := []string{}
	provider := &fixtureSource{sync: func(_ context.Context, r SyncRequest) (SyncPage, error) {
		seen = append(seen, r.Scope.ExternalID)
		return SyncPage{Issues: []Issue{testIssue(r.Scope.ExternalID)}}, nil
	}}
	s, c, scope := issueTestService(t, provider)
	c.SyncIntervalSeconds = 60
	if _, err := s.SaveConnection(context.Background(), c, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SaveScope(context.Background(), Scope{ConnectionID: c.ID, ExternalID: "due", Kind: "repository", Enabled: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.DB.Exec("UPDATE issue_sync_states SET status='error',next_retry_at=? WHERE scope_id=?", time.Now().Add(time.Hour).UTC().Format(time.RFC3339), scope.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.syncConnection(context.Background(), c.ID, true); err != nil {
		t.Fatal(err)
	}
	if len(seen) != 1 || seen[0] != "due" {
		t.Fatalf("scheduled sync ignored scope backoff: %v", seen)
	}
	// Manual refresh is an explicit retry and can bypass the scheduled wait.
	if err := s.Sync(context.Background(), c.ID); err != nil {
		t.Fatal(err)
	}
	if len(seen) != 3 {
		t.Fatalf("manual retry did not include all scopes: %v", seen)
	}
}

func TestIssueUpdateComparisonKeepsExactSubsecondChronology(t *testing.T) {
	current := testIssue("A")
	provider := &fixtureSource{sync: func(context.Context, SyncRequest) (SyncPage, error) { return SyncPage{Issues: []Issue{current}}, nil }}
	s, c, _ := issueTestService(t, provider)
	for _, step := range []struct{ timestamp, title, want string }{
		{"2026-01-02T00:00:00Z", "whole", "whole"},
		{"2026-01-02T00:00:00.000000001Z", "nanosecond newer", "nanosecond newer"},
		{"2026-01-02T00:00:00.000000000Z", "older fractional", "nanosecond newer"},
		{"2026-01-02T08:00:00.000000002+08:00", "offset newer", "offset newer"},
		{"2026-01-02T00:00:00Z", "stale whole", "offset newer"},
	} {
		current.UpdatedAt, current.Title = step.timestamp, step.title
		if err := s.Sync(context.Background(), c.ID); err != nil {
			t.Fatal(err)
		}
		cached, err := s.Get(context.Background(), issueID(c.ID, "A"))
		if err != nil || cached.Title != step.want {
			t.Fatalf("timestamp %s overwrote chronological state: %q want %q (%v)", step.timestamp, cached.Title, step.want, err)
		}
	}
}

func TestConnectionRemovalHidesTombstoneAndPreservesIssueHistory(t *testing.T) {
	provider := &fixtureSource{sync: func(context.Context, SyncRequest) (SyncPage, error) {
		return SyncPage{Issues: []Issue{testIssue("A")}}, nil
	}}
	s, c, _ := issueTestService(t, provider)
	ctx := context.Background()
	if err := s.Sync(ctx, c.ID); err != nil {
		t.Fatal(err)
	}
	c.Enabled = false
	if _, err := s.SaveConnection(ctx, c, ""); err != nil {
		t.Fatal(err)
	}
	connections, err := s.Connections(ctx)
	if err != nil || len(connections) != 1 || connections[0].Enabled {
		t.Fatal("disable should retain a configurable connection", err)
	}
	for range 2 {
		if err = s.RemoveConnection(ctx, c.ID); err != nil {
			t.Fatal("removal must be idempotent", err)
		}
	}
	connections, err = s.Connections(ctx)
	if err != nil || len(connections) != 0 {
		t.Fatalf("removed connection remains visible: %+v %v", connections, err)
	}
	cached, err := s.Get(ctx, issueID(c.ID, "A"))
	if err != nil || cached.Title != "Issue A" {
		t.Fatal("removing a source destroyed cached history", err)
	}
	c.Enabled = true
	if _, err = s.SaveConnection(ctx, c, ""); err == nil {
		t.Fatal("removed source was silently resurrected")
	}
	if _, err = s.Validate(ctx, c.ID); err == nil {
		t.Fatal("removed source performed a remote operation")
	}
	if _, err = s.SaveScope(ctx, Scope{ConnectionID: c.ID, ExternalID: "another", Kind: "repository", Enabled: true}); err == nil {
		t.Fatal("removed source accepted a new synchronization scope")
	}
}

func TestIssueMigrationUpgradesExistingConnectionsWithTombstoneColumn(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`CREATE TABLE issue_source_connections(id TEXT PRIMARY KEY,provider_id TEXT NOT NULL,name TEXT NOT NULL,credential_ref TEXT NOT NULL DEFAULT '',enabled INTEGER NOT NULL DEFAULT 1,allow_write INTEGER NOT NULL DEFAULT 0,sync_interval_seconds INTEGER NOT NULL DEFAULT 300,config TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);INSERT INTO issue_source_connections(id,provider_id,name,created_at,updated_at)VALUES('old','github','Existing','2026-01-01','2026-01-01')`)
	if err != nil {
		t.Fatal(err)
	}
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err = store.MigrateIssues(tx); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	var removed string
	if err = db.QueryRow("SELECT removed_at FROM issue_source_connections WHERE id='old'").Scan(&removed); err != nil || removed != "" {
		t.Fatal("existing source identity was not preserved", err)
	}
}
