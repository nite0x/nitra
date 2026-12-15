package task

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/store"
)

type Service struct{ Store *store.Store }

func New(db *store.Store) *Service { return &Service{Store: db} }
func now() string                  { return time.Now().UTC().Format(time.RFC3339Nano) }
func jsonText(v any) string        { b, _ := json.Marshal(v); return string(b) }
func hash(v any) string            { return fmt.Sprintf("%x", sha256.Sum256([]byte(jsonText(v)))) }

type querier interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

const taskColumns = `id,COALESCE(parent_id,''),title,objective,acceptance_criteria,status,stage,archived,revision,created_at,updated_at,completed_at`

func scanTask(scan func(...any) error) (Task, error) {
	var t Task
	var criteria string
	err := scan(&t.ID, &t.ParentID, &t.Title, &t.Objective, &criteria, &t.Status, &t.Stage, &t.Archived, &t.Revision, &t.CreatedAt, &t.UpdatedAt, &t.CompletedAt)
	if err == nil {
		err = json.Unmarshal([]byte(criteria), &t.AcceptanceCriteria)
		if t.AcceptanceCriteria == nil {
			t.AcceptanceCriteria = []string{}
		}
	}
	return t, err
}
func getTask(ctx context.Context, q querier, id string) (Task, error) {
	t, err := scanTask(q.QueryRowContext(ctx, `SELECT `+taskColumns+` FROM tasks WHERE id=?`, id).Scan)
	if errors.Is(err, sql.ErrNoRows) {
		err = missing("Task")
	}
	return t, err
}
func (s *Service) Get(ctx context.Context, id string) (Task, error) {
	return getTask(ctx, s.Store.DB, id)
}

type Filter struct {
	Query           string
	Status          string
	ParentID        string
	IssueID         string
	ProjectID       string
	IncludeSubtasks bool
	Archived        bool
}

func (s *Service) List(ctx context.Context, f Filter) ([]Task, error) {
	where := ` WHERE archived=?`
	args := []any{f.Archived}
	if f.Query != "" {
		where += ` AND (instr(lower(title),lower(?))>0 OR instr(lower(objective),lower(?))>0)`
		args = append(args, f.Query, f.Query)
	}
	if f.Status != "" {
		where += ` AND status=?`
		args = append(args, f.Status)
	}
	if f.IssueID != "" {
		where += ` AND id IN(SELECT task_id FROM task_issue_links WHERE issue_id=?)`
		args = append(args, f.IssueID)
	}
	if f.ProjectID != "" {
		where += ` AND id IN(SELECT task_id FROM task_project_links WHERE project_id=?)`
		args = append(args, f.ProjectID)
	}
	if f.ParentID != "" {
		where += ` AND parent_id=?`
		args = append(args, f.ParentID)
	} else if !f.IncludeSubtasks {
		where += ` AND parent_id IS NULL`
	}
	return queryTasks(ctx, s.Store.DB, where+` ORDER BY updated_at DESC,id LIMIT 500`, args...)
}
func (s *Service) TasksForConversation(ctx context.Context, conversation string) ([]Task, error) {
	return queryTasks(ctx, s.Store.DB, ` WHERE id IN(SELECT task_id FROM task_conversation_links WHERE conversation_id=?) ORDER BY updated_at DESC,id`, conversation)
}
func queryTasks(ctx context.Context, q querier, where string, args ...any) ([]Task, error) {
	rows, err := q.QueryContext(ctx, `SELECT `+taskColumns+` FROM tasks`+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Task{}
	for rows.Next() {
		t, err := scanTask(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}
func validGoal(title, objective string, criteria []string) error {
	if strings.TrimSpace(title) == "" || len(title) > 500 {
		return invalid("Task title is required and must be at most 500 bytes")
	}
	if len(objective) > 64000 || len(criteria) > 100 {
		return invalid("Task objective or acceptance criteria are too large")
	}
	for _, c := range criteria {
		if strings.TrimSpace(c) == "" || len(c) > 2000 {
			return invalid("Acceptance criteria must be non-empty and at most 2000 bytes each")
		}
	}
	return nil
}
func addEvent(ctx context.Context, tx *sql.Tx, id, kind, message string) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO task_events(task_id,kind,message,created_at)VALUES(?,?,?,?)`, id, kind, message, now())
	return err
}
func (s *Service) Create(ctx context.Context, in CreateInput) (Task, error) {
	in.Title = strings.TrimSpace(in.Title)
	if in.AcceptanceCriteria == nil {
		in.AcceptanceCriteria = []string{}
	}
	if err := validGoal(in.Title, in.Objective, in.AcceptanceCriteria); err != nil {
		return Task{}, err
	}
	if len(in.RequestID) > 100 || len(in.IssueIDs) > 100 || len(in.ProjectIDs) > 50 {
		return Task{}, invalid("Too many task resources")
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return Task{}, err
	}
	defer tx.Rollback()
	fingerprint := hash(in)
	if in.RequestID != "" {
		var previous, oldHash string
		err = tx.QueryRowContext(ctx, `SELECT task_id,fingerprint FROM task_create_requests WHERE request_id=?`, in.RequestID).Scan(&previous, &oldHash)
		if err == nil {
			if oldHash != fingerprint {
				return Task{}, conflict("Request ID was already used for another task")
			}
			return getTask(ctx, tx, previous)
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return Task{}, err
		}
	}
	if in.ParentID != "" {
		p, e := getTask(ctx, tx, in.ParentID)
		if e != nil {
			return Task{}, e
		}
		if p.ParentID != "" {
			return Task{}, invalid("Only one subtask level is supported")
		}
		if p.Status == "completed" || p.Status == "canceled" || p.Archived {
			return Task{}, conflict("Cannot add subtasks to a finished or archived task")
		}
	}
	t := Task{ID: model.NewID(), ParentID: in.ParentID, Title: in.Title, Objective: in.Objective, AcceptanceCriteria: in.AcceptanceCriteria, Status: "pending", Stage: "planning", Revision: 1, CreatedAt: now(), UpdatedAt: now()}
	if err = insertTask(ctx, tx, t); err != nil {
		return Task{}, err
	}
	for _, id := range in.IssueIDs {
		if err = linkIssue(ctx, tx, t.ID, id, false); err != nil {
			return Task{}, err
		}
	}
	for _, id := range in.ProjectIDs {
		if err = linkProject(ctx, tx, t.ID, id); err != nil {
			return Task{}, err
		}
	}
	if in.ConversationID != "" {
		if err = linkConversation(ctx, tx, t.ID, in.ConversationID); err != nil {
			return Task{}, err
		}
	}
	if in.RequestID != "" {
		_, err = tx.ExecContext(ctx, `INSERT INTO task_create_requests VALUES(?,?,?)`, in.RequestID, fingerprint, t.ID)
		if err != nil {
			return Task{}, err
		}
	}
	if err = addEvent(ctx, tx, t.ID, "created", "Task created"); err != nil {
		return Task{}, err
	}
	if err = tx.Commit(); err != nil {
		return Task{}, err
	}
	return t, nil
}
func insertTask(ctx context.Context, tx *sql.Tx, t Task) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO tasks(id,parent_id,title,objective,acceptance_criteria,status,stage,archived,revision,created_at,updated_at,completed_at)VALUES(?,NULLIF(?,''),?,?,?,?,?,?,?,?,?,?)`, t.ID, t.ParentID, t.Title, t.Objective, jsonText(t.AcceptanceCriteria), t.Status, t.Stage, t.Archived, t.Revision, t.CreatedAt, t.UpdatedAt, t.CompletedAt)
	return err
}
func (s *Service) Update(ctx context.Context, id string, in UpdateInput) (Task, error) {
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return Task{}, err
	}
	defer tx.Rollback()
	t, err := getTask(ctx, tx, id)
	if err != nil {
		return Task{}, err
	}
	if in.Revision != 0 && in.Revision != t.Revision {
		return Task{}, conflict("Task changed; reload before saving")
	}
	if t.Archived {
		return Task{}, conflict("Restore the archived task before editing")
	}
	if (in.Objective != nil || in.AcceptanceCriteria != nil) && (t.Status == "running" || t.Status == "completed") {
		return Task{}, conflict("Stop execution or reopen the completed task before changing its objective")
	}
	if in.Title != nil {
		t.Title = strings.TrimSpace(*in.Title)
	}
	if in.Objective != nil {
		t.Objective = *in.Objective
	}
	if in.AcceptanceCriteria != nil {
		t.AcceptanceCriteria = *in.AcceptanceCriteria
		if t.AcceptanceCriteria == nil {
			t.AcceptanceCriteria = []string{}
		}
	}
	if err = validGoal(t.Title, t.Objective, t.AcceptanceCriteria); err != nil {
		return Task{}, err
	}
	if in.Status != nil && *in.Status != t.Status {
		next := *in.Status
		if next == "completed" {
			return Task{}, conflict("Complete tasks through explicit acceptance")
		}
		if next == "running" {
			return Task{}, conflict("Start execution to enter the running state")
		}
		if t.Status == "running" {
			return Task{}, conflict("Cancel the active run before changing task status")
		}
		if !canTransition(t.Status, next) {
			return Task{}, conflict("Invalid task status transition")
		}
		t.Status = next
		t.CompletedAt = ""
	}
	if in.Stage != nil {
		switch *in.Stage {
		case "planning", "preparing", "executing", "verifying", "delivering":
			t.Stage = *in.Stage
		default:
			return Task{}, invalid("Invalid execution stage")
		}
	}
	t.Revision++
	t.UpdatedAt = now()
	_, err = tx.ExecContext(ctx, `UPDATE tasks SET title=?,objective=?,acceptance_criteria=?,status=?,stage=?,completed_at=?,revision=?,updated_at=? WHERE id=?`, t.Title, t.Objective, jsonText(t.AcceptanceCriteria), t.Status, t.Stage, t.CompletedAt, t.Revision, t.UpdatedAt, id)
	if err != nil {
		return Task{}, err
	}
	if err = addEvent(ctx, tx, id, "updated", "Task updated"); err != nil {
		return Task{}, err
	}
	if err = tx.Commit(); err != nil {
		return Task{}, err
	}
	return t, nil
}
func canTransition(from, to string) bool {
	switch from {
	case "pending":
		return to == "waiting" || to == "canceled"
	case "waiting":
		return to == "pending" || to == "failed" || to == "canceled"
	case "failed":
		return to == "pending" || to == "canceled"
	case "canceled":
		return to == "pending"
	case "completed":
		return to == "pending"
	}
	return false
}
func (s *Service) Archive(ctx context.Context, id string, archived bool) error {
	t, err := s.Get(ctx, id)
	if err != nil {
		return err
	}
	if archived && t.Status == "running" {
		return conflict("Cancel active execution before archiving")
	}
	return store.MustAffected(s.Store.DB.ExecContext(ctx, `UPDATE tasks SET archived=?,revision=revision+1,updated_at=? WHERE id=? AND status<>'running'`, archived, now(), id))
}
