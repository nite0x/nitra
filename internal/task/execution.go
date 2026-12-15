package task

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/nite0x/nitra/internal/model"
)

const runColumns = `id,task_id,request_id,fingerprint,purpose,COALESCE(conversation_id,''),provider,cwd,context_hash,requirements,status,error,started_at,ended_at,turn_id,runtime_status`

func scanRun(scan func(...any) error) (Run, error) {
	var r Run
	var raw string
	err := scan(&r.ID, &r.TaskID, &r.RequestID, &r.Fingerprint, &r.Purpose, &r.ConversationID, &r.Provider, &r.Cwd, &r.ContextHash, &raw, &r.Status, &r.Error, &r.StartedAt, &r.EndedAt, &r.TurnID, &r.RuntimeStatus)
	if err == nil {
		err = json.Unmarshal([]byte(raw), &r.Requirements)
	}
	return r, err
}
func (s *Service) Run(ctx context.Context, id string) (Run, error) {
	r, err := scanRun(s.Store.DB.QueryRowContext(ctx, `SELECT `+runColumns+` FROM task_runs WHERE id=?`, id).Scan)
	if errors.Is(err, sql.ErrNoRows) {
		err = missing("Run")
	}
	return r, err
}
func (s *Service) RunningRuns(ctx context.Context) ([]Run, error) {
	rows, err := s.Store.DB.QueryContext(ctx, `SELECT `+runColumns+` FROM task_runs WHERE status IN('reserved','starting','running') ORDER BY started_at,id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Run{}
	for rows.Next() {
		r, e := scanRun(rows.Scan)
		if e != nil {
			return nil, e
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// BeginRun reserves durable ownership before the application starts a provider
// or creates a conversation. Replaying a request always returns its original run.
func (s *Service) BeginRun(ctx context.Context, taskID, requestID, purpose string) (Run, bool, error) {
	if requestID == "" || len(requestID) > 100 {
		return Run{}, false, invalid("A run request ID of at most 100 bytes is required")
	}
	if purpose != "execute" && purpose != "plan" {
		return Run{}, false, invalid("Invalid task run purpose")
	}
	old, err := scanRun(s.Store.DB.QueryRowContext(ctx, `SELECT `+runColumns+` FROM task_runs WHERE request_id=?`, requestID).Scan)
	if err == nil {
		if old.TaskID != taskID || old.Purpose != purpose {
			return Run{}, false, conflict("Run request ID was already used for another execution")
		}
		return old, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return Run{}, false, err
	}
	resolved, err := s.ResolveContext(ctx, taskID)
	if err != nil {
		return Run{}, false, err
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return Run{}, false, err
	}
	defer tx.Rollback()
	old, err = scanRun(tx.QueryRowContext(ctx, `SELECT `+runColumns+` FROM task_runs WHERE request_id=?`, requestID).Scan)
	if err == nil {
		if old.TaskID != taskID || old.Purpose != purpose {
			return Run{}, false, conflict("Run request ID was already used for another execution")
		}
		return old, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return Run{}, false, err
	}
	t, err := getTask(ctx, tx, taskID)
	if err != nil {
		return Run{}, false, err
	}
	if t.Archived || t.Status == "completed" || t.Status == "canceled" {
		return Run{}, false, conflict("Restore or reopen the task before starting execution")
	}
	if t.Revision != resolved.TaskRevision {
		return Run{}, false, conflict("Task changed while resolving execution context; reload and start again")
	}
	var active int
	if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM task_runs WHERE task_id=? AND status IN('reserved','starting','running','uncertain')`, taskID).Scan(&active); err != nil {
		return Run{}, false, err
	}
	if active > 0 {
		return Run{}, false, conflict("Task already has an active or uncertain run; inspect it before starting again")
	}
	var preparing int
	if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM task_worktree_preparations WHERE task_id=? AND status='starting'`, taskID).Scan(&preparing); err != nil {
		return Run{}, false, err
	}
	if preparing > 0 {
		return Run{}, false, conflict("Wait for the task's worktree preparation to finish before executing")
	}
	if purpose == "execute" {
		var waiting int
		if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM task_dependencies d JOIN tasks t ON t.id=d.depends_on WHERE d.task_id=? AND t.status<>'completed'`, taskID).Scan(&waiting); err != nil {
			return Run{}, false, err
		}
		if waiting > 0 {
			return Run{}, false, conflict("Prerequisite tasks have not completed")
		}
	}
	r := Run{ID: model.NewID(), TaskID: taskID, RequestID: requestID, Purpose: purpose, Provider: resolved.Assignment.Provider, Cwd: resolved.Cwd, ContextHash: resolved.Hash, Requirements: resolved.RequirementIDs, Status: "reserved", StartedAt: now()}
	r.Fingerprint = hash(struct {
		Purpose string
		Context ResolvedContext
	}{purpose, resolved})
	_, err = tx.ExecContext(ctx, `INSERT INTO task_runs(id,task_id,request_id,fingerprint,purpose,provider,cwd,context_hash,context_json,requirements,status,started_at)VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, r.ID, taskID, requestID, r.Fingerprint, purpose, r.Provider, r.Cwd, r.ContextHash, jsonText(resolved), jsonText(r.Requirements), r.Status, r.StartedAt)
	if err != nil {
		return Run{}, false, err
	}
	stage := "executing"
	if purpose == "plan" {
		stage = "planning"
	}
	_, err = tx.ExecContext(ctx, `UPDATE tasks SET status='running',stage=?,revision=revision+1,updated_at=? WHERE id=?`, stage, now(), taskID)
	if err != nil {
		return Run{}, false, err
	}
	if err = addEvent(ctx, tx, taskID, "run_reserved", r.ID); err != nil {
		return Run{}, false, err
	}
	if err = tx.Commit(); err != nil {
		return Run{}, false, err
	}
	return r, true, nil
}
func (s *Service) RecordRuntimeProgress(ctx context.Context, id, turnID, status string) error {
	if len(turnID) > 300 || len(status) > 100 {
		return invalid("Runtime progress is too large")
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	r, err := scanRun(tx.QueryRowContext(ctx, `SELECT `+runColumns+` FROM task_runs WHERE id=?`, id).Scan)
	if err != nil {
		return err
	}
	if r.Status != "reserved" && r.Status != "starting" && r.Status != "running" {
		return nil
	}
	if turnID == "" {
		turnID = r.TurnID
	}
	if r.TurnID == turnID && r.RuntimeStatus == status {
		return nil
	}
	_, err = tx.ExecContext(ctx, `UPDATE task_runs SET turn_id=?,runtime_status=? WHERE id=?`, turnID, status, id)
	if err != nil {
		return err
	}
	if err = addEvent(ctx, tx, r.TaskID, "runtime_progress", status); err != nil {
		return err
	}
	return tx.Commit()
}
func (s *Service) RunContext(ctx context.Context, runID string) (ResolvedContext, error) {
	var raw string
	err := s.Store.DB.QueryRowContext(ctx, `SELECT context_json FROM task_runs WHERE id=?`, runID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return ResolvedContext{}, missing("Run")
	}
	var out ResolvedContext
	if err == nil {
		err = json.Unmarshal([]byte(raw), &out)
	}
	return out, err
}

// RunRequirements reads the immutable versions captured at admission, including
// inherited parent requirements that may no longer appear in bounded UI history.
func (s *Service) RunRequirements(ctx context.Context, runID string) ([]Snapshot, error) {
	r, err := s.Run(ctx, runID)
	if err != nil {
		return nil, err
	}
	rows, err := s.Store.DB.QueryContext(ctx, `SELECT id,task_id,issue_id,identifier,title,description,source_updated_at,content_hash,created_at FROM task_issue_snapshots WHERE id IN(SELECT value FROM json_each(?)) ORDER BY rowid DESC`, jsonText(r.Requirements))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Snapshot{}
	for rows.Next() {
		var v Snapshot
		if err = rows.Scan(&v.ID, &v.TaskID, &v.IssueID, &v.Identifier, &v.Title, &v.Description, &v.SourceUpdatedAt, &v.ContentHash, &v.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if len(out) != len(r.Requirements) {
		return nil, conflict("A captured run requirement is unavailable")
	}
	return out, nil
}
func (s *Service) AttachRunConversation(ctx context.Context, runID, conversationID string) error {
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	r, err := scanRun(tx.QueryRowContext(ctx, `SELECT `+runColumns+` FROM task_runs WHERE id=?`, runID).Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return missing("Run")
	}
	if err != nil {
		return err
	}
	if r.ConversationID != "" && r.ConversationID != conversationID {
		return conflict("Run is already associated with another conversation")
	}
	if r.Status != "reserved" && r.Status != "starting" && r.Status != "running" {
		return conflict("Run is no longer active")
	}
	if err = linkConversation(ctx, tx, r.TaskID, conversationID); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE task_runs SET conversation_id=?,status='running' WHERE id=?`, conversationID, runID)
	if err != nil {
		return err
	}
	if err = addEvent(ctx, tx, r.TaskID, "run_started", runID); err != nil {
		return err
	}
	return tx.Commit()
}
func (s *Service) FinishRun(ctx context.Context, id, status, message string) error {
	switch status {
	case "succeeded", "failed", "interrupted", "canceled", "uncertain":
	default:
		return invalid("Invalid final run status")
	}
	message = bounded(message, 8000)
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	r, err := scanRun(tx.QueryRowContext(ctx, `SELECT `+runColumns+` FROM task_runs WHERE id=?`, id).Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return missing("Run")
	}
	if err != nil {
		return err
	}
	if r.Status != "reserved" && r.Status != "starting" && r.Status != "running" {
		if r.Status == status {
			return nil
		}
		return conflict("Run has already finished")
	}
	_, err = tx.ExecContext(ctx, `UPDATE task_runs SET status=?,error=?,ended_at=? WHERE id=?`, status, message, now(), id)
	if err != nil {
		return err
	}
	stage := "executing"
	if r.Purpose == "plan" {
		stage = "planning"
	} else if status == "succeeded" {
		stage = "verifying"
	}
	_, err = tx.ExecContext(ctx, `UPDATE tasks SET status='waiting',stage=?,revision=revision+1,updated_at=? WHERE id=? AND status='running'`, stage, now(), r.TaskID)
	if err != nil {
		return err
	}
	if err = addEvent(ctx, tx, r.TaskID, "run_"+status, strings.TrimSpace(id+" "+message)); err != nil {
		return err
	}
	return tx.Commit()
}

// RecoverInterrupted never invents runtime recovery or retries external side
// effects. The user can start a new run after inspecting the interrupted record.
func (s *Service) RecoverInterrupted(ctx context.Context) error {
	runs, err := s.RunningRuns(ctx)
	if err != nil {
		return err
	}
	for _, r := range runs {
		status := "interrupted"
		message := "Application restarted; runtime ownership was lost. Inspect the conversation before starting another execution."
		if r.ConversationID == "" {
			var sessionID string
			receiptErr := s.Store.DB.QueryRowContext(ctx, `SELECT session_id FROM conversation_create_requests WHERE request_id=?`, "task-"+r.ID).Scan(&sessionID)
			if receiptErr == nil && sessionID != "" {
				if err = s.AttachRunConversation(ctx, r.ID, sessionID); err != nil {
					return err
				}
			} else if receiptErr == nil || !errors.Is(receiptErr, sql.ErrNoRows) {
				status = "uncertain"
				message = "Application restarted during provider startup. Inspect the native provider before resolving this uncertain execution."
			}
		}
		if err = s.FinishRun(ctx, r.ID, status, message); err != nil {
			return err
		}
	}
	_, err = s.Store.DB.ExecContext(ctx, `UPDATE task_deliveries SET status='uncertain',error='Application restarted during writeback; inspect the remote issue before retrying.',updated_at=? WHERE status IN('pending','sending')`, now())
	return err
}
func (s *Service) ResolveUncertainRun(ctx context.Context, taskID, runID string, confirmed bool) error {
	if !confirmed {
		return invalid("Confirm that the native provider was inspected")
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	r, err := scanRun(tx.QueryRowContext(ctx, `SELECT `+runColumns+` FROM task_runs WHERE id=?`, runID).Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return missing("Run")
	}
	if err != nil {
		return err
	}
	if r.TaskID != taskID {
		return missing("Run")
	}
	if r.Status != "uncertain" {
		return conflict("Only uncertain runs need explicit resolution")
	}
	_, err = tx.ExecContext(ctx, `UPDATE task_runs SET status='interrupted',error='User inspected and resolved uncertain startup',ended_at=? WHERE id=? AND status='uncertain'`, now(), runID)
	if err != nil {
		return err
	}
	if err = addEvent(ctx, tx, taskID, "run_uncertainty_resolved", runID); err != nil {
		return err
	}
	return tx.Commit()
}
