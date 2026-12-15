package issue

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/store"
)

type Service struct {
	Store       *store.Store
	Registry    *Registry
	Credentials Credentials
	Plugins     *PluginHost
	ctx         context.Context
	cancel      context.CancelFunc
	mu          sync.Mutex
	running     map[string]context.CancelFunc
	closed      bool
	wg          sync.WaitGroup
}

func New(db *store.Store, dataDir string) *Service {
	ctx, cancel := context.WithCancel(context.Background())
	s := &Service{Store: db, Registry: NewRegistry(), Credentials: SystemCredentials{}, ctx: ctx, cancel: cancel, running: map[string]context.CancelFunc{}}
	_ = s.Registry.Register(NewGitHubProvider(nil))
	_ = s.Registry.Register(NewLinearProvider(nil))
	s.Plugins = NewPluginHost(s.Registry, dataDir)
	_ = s.Plugins.Discover()
	// No provider is contacted until an enabled connection and scope exist.
	_, _ = db.DB.Exec("UPDATE issue_sync_states SET status='interrupted',error='Synchronization interrupted; retry to continue' WHERE status='running'")
	s.wg.Add(1)
	go s.schedule()
	return s
}
func (s *Service) Close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	s.cancel()
	for _, cancel := range s.running {
		cancel()
	}
	s.mu.Unlock()
	s.wg.Wait()
	if s.Plugins != nil {
		s.Plugins.Close()
	}
}
func (s *Service) schedule() {
	defer s.wg.Done()
	timer := time.NewTimer(time.Second)
	defer timer.Stop()
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-timer.C:
			s.checkScheduled()
			timer.Reset(30 * time.Second)
		}
	}
}
func (s *Service) checkScheduled() {
	connections, err := s.Connections(s.ctx)
	if err != nil {
		return
	}
	states, err := s.SyncStates(s.ctx)
	if err != nil {
		return
	}
	scopes, err := s.Scopes(s.ctx, "")
	if err != nil {
		return
	}
	enabledScopes := map[string]bool{}
	for _, scope := range scopes {
		if scope.Enabled {
			enabledScopes[scope.ID] = true
		}
	}
	for _, c := range connections {
		if !c.Enabled || c.SyncIntervalSeconds == 0 {
			continue
		}
		due := false
		found := false
		for _, state := range states {
			if state.ConnectionID != c.ID || !enabledScopes[state.ScopeID] {
				continue
			}
			retryAt, _ := time.Parse(time.RFC3339, state.NextRetryAt)
			if time.Now().Before(retryAt) {
				continue
			}
			found = true
			last, _ := time.Parse(time.RFC3339, state.LastSyncedAt)
			if time.Since(last) >= time.Duration(c.SyncIntervalSeconds)*time.Second {
				due = true
			}
		}
		if !found {
			continue
		}
		if due {
			_, _ = s.startSync(c.ID, true)
		}
	}
}
func (s *Service) credentialConnection(ctx context.Context, id string) (Connection, Provider, error) {
	c, err := s.Connection(ctx, id)
	if err != nil {
		return c, nil, err
	}
	if c.removedAt != "" {
		return c, nil, errors.New("connection has been removed")
	}
	p, err := s.Registry.Get(c.ProviderID)
	if err != nil {
		return c, nil, err
	}
	if c.CredentialRef != "" {
		c.Token, err = s.Credentials.Resolve(ctx, c.CredentialRef)
	}
	return c, p, err
}
func (s *Service) Validate(ctx context.Context, id string) (Validation, error) {
	c, p, err := s.credentialConnection(ctx, id)
	if err != nil {
		return Validation{}, err
	}
	v, err := p.ValidateConnection(ctx, c)
	return v, redactError(err, c.Token)
}
func (s *Service) RemoteScopes(ctx context.Context, id string) ([]Scope, error) {
	c, p, err := s.credentialConnection(ctx, id)
	if err != nil {
		return nil, err
	}
	scopes, err := p.ListScopes(ctx, c)
	for i := range scopes {
		scopes[i].ConnectionID = id
	}
	return scopes, redactError(err, c.Token)
}
func validateConfig(value any) bool {
	switch v := value.(type) {
	case map[string]any:
		for key, child := range v {
			k := strings.ToLower(key)
			if strings.Contains(k, "token") || strings.Contains(k, "password") || strings.Contains(k, "secret") || strings.Contains(k, "authorization") || k == "api_key" || k == "apikey" || strings.Contains(k, "credential") {
				return false
			}
			if !validateConfig(child) {
				return false
			}
		}
	case []any:
		for _, child := range v {
			if !validateConfig(child) {
				return false
			}
		}
	}
	return true
}
func (s *Service) SaveConnection(ctx context.Context, c Connection, token string) (Connection, error) {
	if strings.TrimSpace(c.Name) == "" || len(c.Name) > 200 {
		return c, errors.New("connection name is required (maximum 200 characters)")
	}
	if _, err := s.Registry.Get(c.ProviderID); err != nil {
		return c, err
	}
	if c.SyncIntervalSeconds != 0 && (c.SyncIntervalSeconds < 30 || c.SyncIntervalSeconds > 86400) {
		return c, errors.New("sync interval must be 0 (manual) or 30–86400 seconds")
	}
	if c.Config == nil {
		c.Config = map[string]any{}
	}
	if !validateConfig(c.Config) {
		return c, errors.New("secrets belong in the credential store, not connection configuration")
	}
	if c.ID == "" {
		c.ID = model.NewID()
		c.CreatedAt = model.Now()
	} else {
		previous, err := s.Connection(ctx, c.ID)
		if err != nil {
			return c, err
		}
		if previous.removedAt != "" {
			return c, errors.New("removed connections cannot be edited; create a new connection")
		}
		if previous.ProviderID != c.ProviderID {
			return c, errors.New("a connection cannot change provider")
		}
		c.CreatedAt = previous.CreatedAt
		if c.CredentialRef == "" {
			c.CredentialRef = previous.CredentialRef
		}
	}
	if token != "" {
		ref, err := s.Credentials.Store(ctx, c.ID, token)
		if err != nil {
			return c, err
		}
		c.CredentialRef = ref
	}
	if c.CredentialRef != "" && !strings.HasPrefix(c.CredentialRef, "env:") && c.CredentialRef != "keychain:"+c.ID {
		return c, errors.New("invalid credential reference")
	}
	if strings.HasPrefix(c.CredentialRef, "env:") && !envName.MatchString(strings.TrimPrefix(c.CredentialRef, "env:")) {
		return c, errors.New("invalid environment credential reference")
	}
	c.UpdatedAt = model.Now()
	_, err := s.Store.DB.ExecContext(ctx, `INSERT INTO issue_source_connections(`+connectionColumns+`) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,credential_ref=excluded.credential_ref,enabled=excluded.enabled,allow_write=excluded.allow_write,sync_interval_seconds=excluded.sync_interval_seconds,config=excluded.config,updated_at=excluded.updated_at`, c.ID, c.ProviderID, c.Name, c.CredentialRef, c.Enabled, c.AllowWrite, c.SyncIntervalSeconds, encode(c.Config), c.CreatedAt, c.UpdatedAt, "")
	if err == nil && !c.Enabled {
		s.CancelSync(c.ID)
	}
	return c, err
}

// RemoveConnection hides a tombstone from connection management while preserving
// source identity, cached requirements, task links and delivery history. Native
// credentials remain under the user's OS keychain/environment ownership.
func (s *Service) RemoveConnection(ctx context.Context, id string) error {
	c, err := s.Connection(ctx, id)
	if err != nil {
		return err
	}
	if c.removedAt != "" {
		return nil
	}
	s.CancelSync(id)
	_, err = s.Store.DB.ExecContext(ctx, "UPDATE issue_source_connections SET enabled=0,allow_write=0,removed_at=?,updated_at=? WHERE id=? AND removed_at=''", model.Now(), model.Now(), id)
	return err
}
func (s *Service) SaveScope(ctx context.Context, v Scope) (Scope, error) {
	connection, err := s.Connection(ctx, v.ConnectionID)
	if err != nil {
		return v, err
	}
	if connection.removedAt != "" {
		return v, errors.New("connection has been removed")
	}
	if v.ExternalID == "" || v.Kind == "" || len(v.ExternalID) > 500 {
		return v, errors.New("scope identity and kind are required")
	}
	if v.ID == "" {
		v.ID = model.NewID()
	}
	if v.Name == "" {
		v.Name = v.ExternalID
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return v, err
	}
	defer tx.Rollback()
	_, err = tx.ExecContext(ctx, `INSERT INTO issue_source_scopes(id,connection_id,external_id,name,kind,enabled) VALUES(?,?,?,?,?,?) ON CONFLICT(connection_id,kind,external_id) DO UPDATE SET name=excluded.name,enabled=excluded.enabled`, v.ID, v.ConnectionID, v.ExternalID, v.Name, v.Kind, v.Enabled)
	if err != nil {
		return v, err
	}
	err = tx.QueryRowContext(ctx, "SELECT id FROM issue_source_scopes WHERE connection_id=? AND kind=? AND external_id=?", v.ConnectionID, v.Kind, v.ExternalID).Scan(&v.ID)
	if err != nil {
		return v, err
	}
	_, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO issue_sync_states(scope_id,connection_id) VALUES(?,?)", v.ID, v.ConnectionID)
	if err != nil {
		return v, err
	}
	if err = tx.Commit(); err != nil {
		return v, err
	}
	if !v.Enabled {
		s.CancelSync(v.ConnectionID)
	}
	return v, nil
}
func (s *Service) StartSync(id string) (bool, error) { return s.startSync(id, false) }
func (s *Service) startSync(id string, scheduled bool) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false, errors.New("issue service is closed")
	}
	if _, ok := s.running[id]; ok {
		return false, nil
	}
	c, err := s.Connection(s.ctx, id)
	if err != nil {
		return false, err
	}
	if !c.Enabled {
		return false, errors.New("connection is disabled")
	}
	ctx, cancel := context.WithCancel(s.ctx)
	s.running[id] = cancel
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		defer cancel()
		defer func() { s.mu.Lock(); delete(s.running, id); s.mu.Unlock() }()
		_ = s.syncConnection(ctx, id, scheduled)
	}()
	return true, nil
}
func (s *Service) CancelSync(id string) {
	s.mu.Lock()
	if cancel := s.running[id]; cancel != nil {
		cancel()
	}
	s.mu.Unlock()
}

// Sync synchronizes immediately for application/tests and shares the admission lock.
func (s *Service) Sync(ctx context.Context, id string) error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return errors.New("issue service is closed")
	}
	if _, ok := s.running[id]; ok {
		s.mu.Unlock()
		return errors.New("connection synchronization is already running")
	}
	ctx, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(s.ctx, cancel)
	s.running[id] = cancel
	s.wg.Add(1)
	s.mu.Unlock()
	defer s.wg.Done()
	defer cancel()
	defer stop()
	defer func() { s.mu.Lock(); delete(s.running, id); s.mu.Unlock() }()
	return s.syncConnection(ctx, id, false)
}
func (s *Service) syncConnection(ctx context.Context, id string, scheduled bool) error {
	c, p, err := s.credentialConnection(ctx, id)
	if err != nil {
		s.recordConnectionError(id, err)
		return err
	}
	if !c.Enabled {
		return errors.New("connection is disabled")
	}
	scopes, err := s.Scopes(ctx, id)
	if err != nil {
		return err
	}
	states := map[string]SyncState{}
	if scheduled {
		cached, err := s.SyncStates(ctx)
		if err != nil {
			return err
		}
		for _, state := range cached {
			states[state.ScopeID] = state
		}
	}
	var first error
	for _, scope := range scopes {
		if !scope.Enabled {
			continue
		}
		if scheduled {
			state := states[scope.ID]
			retryAt, _ := time.Parse(time.RFC3339, state.NextRetryAt)
			last, _ := time.Parse(time.RFC3339, state.LastSyncedAt)
			if time.Now().Before(retryAt) || time.Since(last) < time.Duration(c.SyncIntervalSeconds)*time.Second {
				continue
			}
		}
		if err = s.syncScope(ctx, c, p, scope); err != nil {
			err = redactError(err, c.Token)
			if first == nil {
				first = err
			}
			status := "error"
			if ctx.Err() != nil {
				status = "canceled"
			}
			var failures int
			_ = s.Store.DB.QueryRowContext(context.Background(), "SELECT failure_count FROM issue_sync_states WHERE scope_id=?", scope.ID).Scan(&failures)
			failures++
			shift := failures
			if shift > 7 {
				shift = 7
			}
			delay := time.Duration(1<<shift) * 15 * time.Second
			var pe *ProviderError
			if errors.As(err, &pe) && pe.RetryAfter > delay {
				delay = pe.RetryAfter
			}
			if delay > 24*time.Hour {
				delay = 24 * time.Hour
			}
			retryAt := time.Now().Add(delay).UTC().Format(time.RFC3339)
			_, _ = s.Store.DB.ExecContext(context.Background(), "UPDATE issue_sync_states SET status=?,error=?,failure_count=?,next_retry_at=? WHERE scope_id=?", status, safeError(err), failures, retryAt, scope.ID)
			if ctx.Err() != nil {
				break
			}
		}
	}
	return first
}
func redactError(err error, secret string) error {
	if err == nil || secret == "" {
		return err
	}
	if strings.Contains(err.Error(), secret) {
		return errors.New(strings.ReplaceAll(err.Error(), secret, "[redacted]"))
	}
	return err
}
func safeError(err error) string {
	if err == nil {
		return ""
	}
	message := err.Error()
	if len(message) > 500 {
		message = message[:500]
	}
	return message
}
func (s *Service) recordConnectionError(id string, err error) {
	_, _ = s.Store.DB.ExecContext(context.Background(), "UPDATE issue_sync_states SET status='error',error=? WHERE connection_id=?", safeError(err), id)
}
func (s *Service) syncScope(ctx context.Context, c Connection, p Provider, scope Scope) error {
	var state SyncState
	err := s.Store.DB.QueryRowContext(ctx, "SELECT cursor,since,window_started_at,last_full_sync_at FROM issue_sync_states WHERE scope_id=?", scope.ID).Scan(&state.Cursor, &state.Since, &state.WindowStartedAt, &state.LastFullSyncAt)
	if err != nil {
		return err
	}
	if state.Cursor == "" {
		state.WindowStartedAt = time.Now().UTC().Format(time.RFC3339Nano)
		lastFull, _ := time.Parse(time.RFC3339, state.LastFullSyncAt)
		if time.Since(lastFull) > 7*24*time.Hour {
			state.Since = ""
		}
	}
	_, err = s.Store.DB.ExecContext(ctx, "UPDATE issue_sync_states SET status='running',error='',since=?,window_started_at=? WHERE scope_id=?", state.Since, state.WindowStartedAt, scope.ID)
	if err != nil {
		return err
	}
	seen := map[string]bool{}
	for pages := 0; pages < 100000; pages++ {
		if err := ctx.Err(); err != nil {
			return err
		}
		if seen[state.Cursor] {
			return errors.New("source returned a repeated pagination cursor")
		}
		seen[state.Cursor] = true
		page, err := p.SyncIssues(ctx, c, SyncRequest{Scope: scope, Cursor: state.Cursor, Since: state.Since})
		if err != nil {
			return err
		}
		tx, err := s.Store.DB.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		for _, i := range page.Issues {
			if err = upsertIssue(ctx, tx, i, c.ID, scope.ID, state.WindowStartedAt); err != nil {
				break
			}
		}
		if err == nil {
			if page.NextCursor != "" {
				_, err = tx.ExecContext(ctx, "UPDATE issue_sync_states SET cursor=? WHERE scope_id=?", page.NextCursor, scope.ID)
			} else {
				started, e := time.Parse(time.RFC3339, state.WindowStartedAt)
				if e != nil {
					err = e
				} else {
					full := state.LastFullSyncAt
					if state.Since == "" {
						full = model.Now()
						// Reconcile only after every full-sync page is durable. Removed
						// records remain cached so task links/history keep their identity.
						if _, err = tx.ExecContext(ctx, "UPDATE issue_scope_links SET active=0 WHERE scope_id=? AND last_seen_at<>?", scope.ID, state.WindowStartedAt); err != nil {
							tx.Rollback()
							return err
						}
						if _, err = tx.ExecContext(ctx, "UPDATE issues SET available=EXISTS(SELECT 1 FROM issue_scope_links l WHERE l.issue_id=issues.id AND l.active=1) WHERE connection_id=?", c.ID); err != nil {
							tx.Rollback()
							return err
						}
					}
					_, err = tx.ExecContext(ctx, "UPDATE issue_sync_states SET cursor='',since=?,window_started_at='',status='idle',last_synced_at=?,last_full_sync_at=?,error='',failure_count=0,next_retry_at='' WHERE scope_id=?", started.Add(-time.Minute).UTC().Format(time.RFC3339), model.Now(), full, scope.ID)
				}
			}
		}
		if err != nil {
			tx.Rollback()
			return err
		}
		if err = tx.Commit(); err != nil {
			return err
		}
		if page.NextCursor == "" {
			return nil
		}
		state.Cursor = page.NextCursor
	}
	return errors.New("source pagination limit exceeded")
}
func (s *Service) Refresh(ctx context.Context, id string) (Issue, error) {
	cached, err := s.Get(ctx, id)
	if err != nil {
		return Issue{}, err
	}
	c, p, err := s.credentialConnection(ctx, cached.ConnectionID)
	if err != nil {
		return cached, err
	}
	current, err := p.GetIssue(ctx, c, cached.ExternalID)
	if err != nil {
		var pe *ProviderError
		if errors.As(err, &pe) && (pe.Status == 404 || pe.Status == 410) {
			_, _ = s.Store.DB.ExecContext(ctx, "UPDATE issues SET available=0 WHERE id=?", id)
		}
		return cached, redactError(err, c.Token)
	}
	if current.ExternalID != cached.ExternalID {
		return cached, errors.New("source returned a different issue identity")
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return cached, err
	}
	defer tx.Rollback()
	if err = upsertIssue(ctx, tx, current, c.ID, "", ""); err != nil {
		return cached, err
	}
	if err = tx.Commit(); err != nil {
		return cached, err
	}
	return s.Get(ctx, id)
}
func (s *Service) CachedComments(ctx context.Context, id string) ([]Comment, error) {
	if _, err := s.Get(ctx, id); err != nil {
		return nil, err
	}
	rows, err := s.Store.DB.QueryContext(ctx, "SELECT external_id,body,author,created_at,url FROM issue_comments WHERE issue_id=? ORDER BY created_at,external_id", id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Comment{}
	for rows.Next() {
		var c Comment
		var author string
		if err = rows.Scan(&c.ID, &c.Body, &author, &c.CreatedAt, &c.URL); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(author), &c.Author)
		out = append(out, c)
	}
	return out, rows.Err()
}
func (s *Service) Comments(ctx context.Context, id string) ([]Comment, error) {
	i, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	c, p, err := s.credentialConnection(ctx, i.ConnectionID)
	if err != nil {
		return nil, err
	}
	reader, ok := p.(CommentReader)
	if !ok || !HasCapability(p.Describe(), CommentsRead) {
		return nil, errors.New("source does not support comments")
	}
	comments, err := reader.ListComments(ctx, c, i.ExternalID)
	if err != nil {
		return nil, redactError(err, c.Token)
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	for _, comment := range comments {
		_, err = tx.ExecContext(ctx, `INSERT INTO issue_comments(issue_id,external_id,body,author,created_at,url) VALUES(?,?,?,?,?,?) ON CONFLICT(issue_id,external_id) DO UPDATE SET body=excluded.body,author=excluded.author,url=excluded.url`, id, comment.ID, comment.Body, encode(comment.Author), comment.CreatedAt, comment.URL)
		if err != nil {
			return nil, err
		}
	}
	return comments, tx.Commit()
}
func (s *Service) DeliveryCapabilities(ctx context.Context, id string) ([]string, error) {
	i, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	c, err := s.Connection(ctx, i.ConnectionID)
	if err != nil {
		return nil, err
	}
	p, err := s.Registry.Get(c.ProviderID)
	if err != nil {
		return nil, err
	}
	out := []string{}
	if !c.Enabled || !c.AllowWrite {
		return out, nil
	}
	for _, cap := range p.Describe().Capabilities {
		if cap == CommentsWrite || cap == Transition {
			out = append(out, cap)
		}
	}
	return out, nil
}

// UncertainWriteError means a remote mutation may have succeeded. It must not
// be resent without reconciliation or explicit review of the remote record.
type UncertainWriteError struct{ Cause error }

func (e *UncertainWriteError) Error() string {
	return "remote write outcome is uncertain; inspect the source before retrying"
}
func (e *UncertainWriteError) Unwrap() error { return e.Cause }
func mutationError(err error, secret string) error {
	if err == nil {
		return nil
	}
	err = redactError(err, secret)
	var pe *ProviderError
	if errors.As(err, &pe) && pe.Status >= 400 && pe.Status < 500 && pe.Status != 408 {
		return err
	}
	return &UncertainWriteError{Cause: err}
}

type WritebackResult struct {
	Comment *Comment `json:"comment,omitempty"`
	Issue   *Issue   `json:"issue,omitempty"`
}

// Writeback is an application-layer capability: callers must hold explicit user
// approval and a durable delivery reservation. No direct agent HTTP write route exists.
func (s *Service) Writeback(ctx context.Context, id, body, status string) (WritebackResult, error) {
	var result WritebackResult
	i, err := s.Get(ctx, id)
	if err != nil {
		return result, err
	}
	c, p, err := s.credentialConnection(ctx, i.ConnectionID)
	if err != nil {
		return result, err
	}
	if !c.Enabled || !c.AllowWrite {
		return result, errors.New("remote writes are disabled for this connection")
	}
	if body != "" {
		writer, ok := p.(CommentWriter)
		if !ok || !HasCapability(p.Describe(), CommentsWrite) {
			return result, errors.New("source does not support comment writeback")
		}
		if reader, ok := p.(CommentReader); ok {
			comments, err := reader.ListComments(ctx, c, i.ExternalID)
			if err != nil {
				return result, redactError(err, c.Token)
			}
			for _, comment := range comments {
				if comment.Body == body {
					result.Comment = &comment
					break
				}
			}
		}
		if result.Comment == nil {
			comment, err := writer.CreateComment(ctx, c, i.ExternalID, body)
			if err != nil {
				return result, mutationError(err, c.Token)
			}
			result.Comment = &comment
		}
	}
	if status != "" {
		writer, ok := p.(StateWriter)
		if !ok || !HasCapability(p.Describe(), Transition) {
			return result, errors.New("source does not support state writeback")
		}
		updated, err := writer.TransitionIssue(ctx, c, i.ExternalID, status)
		if err != nil {
			return result, mutationError(err, c.Token)
		}
		result.Issue = &updated
	}
	return result, nil
}
