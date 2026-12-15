package issue

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/model"
)

func encode(v any) string { b, _ := json.Marshal(v); return string(b) }

const connectionColumns = "id,provider_id,name,credential_ref,enabled,allow_write,sync_interval_seconds,config,created_at,updated_at,removed_at"

func scanConnection(scan func(...any) error) (Connection, error) {
	var c Connection
	var config string
	err := scan(&c.ID, &c.ProviderID, &c.Name, &c.CredentialRef, &c.Enabled, &c.AllowWrite, &c.SyncIntervalSeconds, &config, &c.CreatedAt, &c.UpdatedAt, &c.removedAt)
	if err == nil {
		err = json.Unmarshal([]byte(config), &c.Config)
	}
	return c, err
}
func (s *Service) Connections(ctx context.Context) ([]Connection, error) {
	rows, err := s.Store.DB.QueryContext(ctx, "SELECT "+connectionColumns+" FROM issue_source_connections WHERE removed_at='' ORDER BY name,id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Connection{}
	for rows.Next() {
		c, err := scanConnection(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}
func (s *Service) Connection(ctx context.Context, id string) (Connection, error) {
	return scanConnection(s.Store.DB.QueryRowContext(ctx, "SELECT "+connectionColumns+" FROM issue_source_connections WHERE id=?", id).Scan)
}
func (s *Service) Scopes(ctx context.Context, connectionID string) ([]Scope, error) {
	query := "SELECT id,connection_id,external_id,name,kind,enabled FROM issue_source_scopes"
	args := []any{}
	if connectionID != "" {
		query += " WHERE connection_id=?"
		args = append(args, connectionID)
	}
	query += " ORDER BY name,id"
	rows, err := s.Store.DB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Scope{}
	for rows.Next() {
		var scope Scope
		if err = rows.Scan(&scope.ID, &scope.ConnectionID, &scope.ExternalID, &scope.Name, &scope.Kind, &scope.Enabled); err != nil {
			return nil, err
		}
		out = append(out, scope)
	}
	return out, rows.Err()
}

const issueColumns = "i.id,i.connection_id,i.external_id,i.identifier,i.title,i.description,i.url,i.status,i.remote_status,i.priority,i.assignees,i.labels,i.created_at,i.updated_at,i.synced_at,i.available,i.metadata"

func scanIssue(scan func(...any) error) (Issue, error) {
	var i Issue
	var a, l, m string
	err := scan(&i.ID, &i.ConnectionID, &i.ExternalID, &i.Identifier, &i.Title, &i.Description, &i.URL, &i.Status, &i.RemoteStatus, &i.Priority, &a, &l, &i.CreatedAt, &i.UpdatedAt, &i.SyncedAt, &i.Available, &m)
	if err != nil {
		return i, err
	}
	for _, v := range []struct {
		raw    string
		target any
	}{{a, &i.Assignees}, {l, &i.Labels}, {m, &i.Metadata}} {
		if err = json.Unmarshal([]byte(v.raw), v.target); err != nil {
			return i, err
		}
	}
	return i, nil
}
func (s *Service) Get(ctx context.Context, id string) (Issue, error) {
	return scanIssue(s.Store.DB.QueryRowContext(ctx, "SELECT "+issueColumns+" FROM issues i WHERE i.id=?", id).Scan)
}

type Filter struct {
	Search, Provider, Status, Assignee, Priority, Scope, Project, Linked string
	Limit                                                                int
}

func (s *Service) Search(ctx context.Context, f Filter) ([]Issue, error) {
	query := "SELECT " + issueColumns + " FROM issues i JOIN issue_source_connections c ON c.id=i.connection_id WHERE 1=1"
	args := []any{}
	if f.Search != "" {
		query += " AND (i.title LIKE ? ESCAPE '\\' OR i.identifier LIKE ? ESCAPE '\\' OR i.description LIKE ? ESCAPE '\\')"
		q := "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(f.Search) + "%"
		args = append(args, q, q, q)
	}
	for _, v := range []struct{ column, value string }{{"c.provider_id", f.Provider}, {"i.status", f.Status}, {"i.priority", f.Priority}} {
		if v.value != "" {
			query += " AND " + v.column + "=?"
			args = append(args, v.value)
		}
	}
	if f.Assignee != "" {
		query += " AND EXISTS(SELECT 1 FROM json_each(i.assignees) a WHERE json_extract(a.value,'$.id')=? OR json_extract(a.value,'$.name')=?)"
		args = append(args, f.Assignee, f.Assignee)
	}
	if f.Scope != "" {
		query += " AND EXISTS(SELECT 1 FROM issue_scope_links l WHERE l.issue_id=i.id AND l.scope_id=? AND l.active=1)"
		args = append(args, f.Scope)
	}
	if f.Linked == "true" || f.Linked == "false" {
		if f.Linked == "false" {
			query += " AND NOT"
		} else {
			query += " AND"
		}
		query += " EXISTS(SELECT 1 FROM task_issue_links tl WHERE tl.issue_id=i.id)"
	}
	if f.Project != "" {
		query += " AND EXISTS(SELECT 1 FROM task_issue_links tl JOIN task_project_links pl ON pl.task_id=tl.task_id WHERE tl.issue_id=i.id AND pl.project_id=?)"
		args = append(args, f.Project)
	}
	limit := f.Limit
	if limit <= 0 || limit > 1000 {
		limit = 500
	}
	query += " ORDER BY i.updated_at DESC,i.id LIMIT ?"
	args = append(args, limit)
	rows, err := s.Store.DB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Issue{}
	for rows.Next() {
		i, err := scanIssue(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, i)
	}
	return out, rows.Err()
}
func issueID(connection, external string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(connection+"\x00"+external)))[:24]
}
func upsertIssue(ctx context.Context, tx *sql.Tx, i Issue, connection, scope, window string) error {
	if strings.TrimSpace(i.ExternalID) == "" || strings.TrimSpace(i.Title) == "" || i.UpdatedAt == "" {
		return fmt.Errorf("source returned an invalid issue")
	}
	updated, err := time.Parse(time.RFC3339Nano, i.UpdatedAt)
	if err != nil {
		return fmt.Errorf("source returned an invalid update timestamp")
	}
	i.UpdatedAt = updated.UTC().Format("2006-01-02T15:04:05.000000000Z")
	if i.URL != "" {
		parsed, err := url.Parse(i.URL)
		if err != nil || parsed.Host == "" || (parsed.Scheme != "https" && parsed.Scheme != "http") {
			return fmt.Errorf("source returned an invalid issue URL")
		}
	}
	i.ID = issueID(connection, i.ExternalID)
	i.ConnectionID = connection
	i.SyncedAt = model.Now()
	i.Available = true
	if i.Assignees == nil {
		i.Assignees = []UserRef{}
	}
	if i.Labels == nil {
		i.Labels = []LabelRef{}
	}
	if i.Metadata == nil {
		i.Metadata = map[string]any{}
	}
	if i.CreatedAt == "" {
		i.CreatedAt = i.UpdatedAt
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO issues(id,connection_id,external_id,identifier,title,description,url,status,remote_status,priority,assignees,labels,created_at,updated_at,synced_at,available,metadata) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(connection_id,external_id) DO UPDATE SET identifier=excluded.identifier,title=excluded.title,description=excluded.description,url=excluded.url,status=excluded.status,remote_status=excluded.remote_status,priority=excluded.priority,assignees=excluded.assignees,labels=excluded.labels,updated_at=excluded.updated_at,synced_at=excluded.synced_at,available=1,metadata=excluded.metadata WHERE excluded.updated_at>=issues.updated_at`, i.ID, i.ConnectionID, i.ExternalID, i.Identifier, i.Title, i.Description, i.URL, i.Status, i.RemoteStatus, i.Priority, encode(i.Assignees), encode(i.Labels), i.CreatedAt, i.UpdatedAt, i.SyncedAt, i.Available, encode(i.Metadata))
	if err != nil {
		return err
	}
	if scope != "" {
		_, err = tx.ExecContext(ctx, "INSERT INTO issue_scope_links(issue_id,scope_id,last_seen_at,active) VALUES(?,?,?,1) ON CONFLICT(issue_id,scope_id) DO UPDATE SET last_seen_at=excluded.last_seen_at,active=1", i.ID, scope, window)
	}
	return err
}
func (s *Service) SyncStates(ctx context.Context) ([]SyncState, error) {
	rows, err := s.Store.DB.QueryContext(ctx, "SELECT connection_id,scope_id,status,cursor,since,window_started_at,last_synced_at,last_full_sync_at,error,next_retry_at,failure_count FROM issue_sync_states ORDER BY connection_id,scope_id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SyncState{}
	for rows.Next() {
		var v SyncState
		if err = rows.Scan(&v.ConnectionID, &v.ScopeID, &v.Status, &v.Cursor, &v.Since, &v.WindowStartedAt, &v.LastSyncedAt, &v.LastFullSyncAt, &v.Error, &v.NextRetryAt, &v.FailureCount); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
