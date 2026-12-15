package task

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/platform"
)

func requireEditable(ctx context.Context, tx *sql.Tx, id string) error {
	t, err := getTask(ctx, tx, id)
	if err != nil {
		return err
	}
	if t.Archived || t.Status == "running" || t.Status == "completed" {
		return conflict("Task resources cannot change while running, completed or archived")
	}
	return nil
}
func (s *Service) LinkedIssueIDs(ctx context.Context, projectID string) ([]string, error) {
	query := `SELECT DISTINCT issue_id FROM task_issue_links`
	args := []any{}
	if projectID != "" {
		query += ` WHERE task_id IN(SELECT task_id FROM task_project_links WHERE project_id=?)`
		args = append(args, projectID)
	}
	query += ` ORDER BY issue_id`
	rows, err := s.Store.DB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}
func (s *Service) LinkMemory(ctx context.Context, id string, ref MemoryReference) error {
	if strings.TrimSpace(ref.MemoryID) == "" || len(ref.MemoryID) > 300 || len(ref.Title) > 500 {
		return invalid("A bounded memory reference is required")
	}
	return s.mutate(ctx, id, "memory_linked", "Relevant memory linked", func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO task_memory_refs VALUES(?,?,?) ON CONFLICT(task_id,memory_id) DO UPDATE SET title=excluded.title`, id, ref.MemoryID, ref.Title)
		return err
	})
}
func (s *Service) mutate(ctx context.Context, id, kind, message string, fn func(*sql.Tx) error) error {
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = requireEditable(ctx, tx, id); err != nil {
		return err
	}
	if err = fn(tx); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE tasks SET revision=revision+1,updated_at=? WHERE id=?`, now(), id); err != nil {
		return err
	}
	if err = addEvent(ctx, tx, id, kind, message); err != nil {
		return err
	}
	return tx.Commit()
}
func linkProject(ctx context.Context, tx *sql.Tx, id, projectID string) error {
	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM projects WHERE id=?`, projectID).Scan(&exists); errors.Is(err, sql.ErrNoRows) {
		return missing("Project")
	} else if err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO task_project_links(task_id,project_id,created_at)VALUES(?,?,?) ON CONFLICT DO NOTHING`, id, projectID, now())
	return err
}
func (s *Service) LinkProject(ctx context.Context, id, projectID string) error {
	return s.mutate(ctx, id, "project_linked", "Project linked", func(tx *sql.Tx) error { return linkProject(ctx, tx, id, projectID) })
}
func (s *Service) LinkWorktree(ctx context.Context, id string, ref WorktreeReference) error {
	if ref.Path == "" || !platform.AbsoluteWorkspacePath(ref.Path) || len(ref.Path) > 4096 {
		return invalid("An absolute worktree path is required")
	}
	ref.Path = platform.CleanWorkspacePath(ref.Path)
	if ref.Mode != "existing" && ref.Mode != "dedicated" && ref.Mode != "shared" {
		return invalid("Invalid worktree usage mode")
	}
	return s.mutate(ctx, id, "worktree_linked", "Worktree linked", func(tx *sql.Tx) error {
		if err := linkProject(ctx, tx, id, ref.ProjectID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO task_worktree_links(task_id,project_id,path,mode,created_at)VALUES(?,?,?,?,?) ON CONFLICT(task_id,path) DO UPDATE SET mode=excluded.mode`, id, ref.ProjectID, ref.Path, ref.Mode, now())
		return err
	})
}
func linkConversation(ctx context.Context, tx *sql.Tx, id, conversation string) error {
	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM sessions WHERE id=?`, conversation).Scan(&exists); errors.Is(err, sql.ErrNoRows) {
		return missing("Conversation")
	} else if err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO task_conversation_links(task_id,conversation_id,created_at)VALUES(?,?,?) ON CONFLICT DO NOTHING`, id, conversation, now())
	return err
}
func (s *Service) LinkConversation(ctx context.Context, id, conversation string) error {
	return s.mutate(ctx, id, "conversation_linked", "Conversation linked", func(tx *sql.Tx) error { return linkConversation(ctx, tx, id, conversation) })
}
func linkIssue(ctx context.Context, tx *sql.Tx, id, issueID string, refresh bool) error {
	var count int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM task_issue_links WHERE task_id=? AND issue_id<>?`, id, issueID).Scan(&count); err != nil {
		return err
	}
	if count >= 100 {
		return invalid("A task can link at most 100 issues")
	}
	var identifier, title, description, updated string
	err := tx.QueryRowContext(ctx, `SELECT identifier,title,description,updated_at FROM issues WHERE id=?`, issueID).Scan(&identifier, &title, &description, &updated)
	if errors.Is(err, sql.ErrNoRows) {
		return missing("Issue")
	}
	if err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `INSERT INTO task_issue_links(task_id,issue_id,created_at)VALUES(?,?,?) ON CONFLICT DO NOTHING`, id, issueID, now())
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 && !refresh {
		return nil
	}
	contentHash := hash([]string{title, description})
	var previous string
	err = tx.QueryRowContext(ctx, `SELECT content_hash FROM task_issue_snapshots WHERE task_id=? AND issue_id=? ORDER BY rowid DESC LIMIT 1`, id, issueID).Scan(&previous)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if previous == contentHash {
		return nil
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO task_issue_snapshots(id,task_id,issue_id,identifier,title,description,source_updated_at,content_hash,created_at)VALUES(?,?,?,?,?,?,?,?,?)`, model.NewID(), id, issueID, identifier, title, description, updated, contentHash, now())
	return err
}
func (s *Service) LinkIssue(ctx context.Context, id, issueID string, refresh bool) error {
	return s.mutate(ctx, id, "requirements_updated", "Issue linked or requirement snapshot explicitly refreshed", func(tx *sql.Tx) error { return linkIssue(ctx, tx, id, issueID, refresh) })
}
func (s *Service) SetAssignment(ctx context.Context, id string, a Assignment) error {
	if !model.SupportedProvider(a.Provider) {
		return invalid("Unsupported agent provider")
	}
	a.Provider = model.NormalizeProvider(a.Provider)
	if a.Permission == "" {
		a.Permission = "ask"
	}
	if a.Permission != "ask" && a.Permission != "auto" && a.Permission != "full" {
		return invalid("Invalid execution permission")
	}
	if len(a.Model) > 200 || len(a.Profile) > 300 {
		return invalid("Agent configuration is too large")
	}
	return s.mutate(ctx, id, "agent_assigned", "Agent assignment updated", func(tx *sql.Tx) error {
		if a.WorktreePath != "" {
			var n int
			if err := tx.QueryRowContext(ctx, `SELECT 1 FROM task_worktree_links WHERE task_id=? AND path=?`, id, platform.CleanWorkspacePath(a.WorktreePath)).Scan(&n); errors.Is(err, sql.ErrNoRows) {
				return invalid("Assignment must reference a worktree linked to this task")
			} else if err != nil {
				return err
			}
			a.WorktreePath = platform.CleanWorkspacePath(a.WorktreePath)
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO task_agent_assignments(task_id,provider,profile,model,permission,worktree_path,updated_at)VALUES(?,?,?,?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET provider=excluded.provider,profile=excluded.profile,model=excluded.model,permission=excluded.permission,worktree_path=excluded.worktree_path,updated_at=excluded.updated_at`, id, a.Provider, a.Profile, a.Model, a.Permission, a.WorktreePath, now())
		return err
	})
}
func (s *Service) AddDependency(ctx context.Context, id, depends string) error {
	return s.mutate(ctx, id, "dependency_added", "Prerequisite task linked", func(tx *sql.Tx) error {
		t, err := getTask(ctx, tx, id)
		if err != nil {
			return err
		}
		d, err := getTask(ctx, tx, depends)
		if err != nil {
			return err
		}
		if id == depends || d.ParentID == id || t.ParentID == depends {
			return invalid("Tasks cannot depend on themselves, parents or children")
		}
		var n int
		err = tx.QueryRowContext(ctx, `WITH RECURSIVE edges(task_id,depends_on) AS (SELECT task_id,depends_on FROM task_dependencies UNION SELECT parent_id,id FROM tasks WHERE parent_id IS NOT NULL), chain(id) AS (SELECT depends_on FROM edges WHERE task_id=? UNION SELECT d.depends_on FROM edges d JOIN chain c ON d.task_id=c.id) SELECT COUNT(*) FROM chain WHERE id=?`, depends, id).Scan(&n)
		if err != nil {
			return err
		}
		if n > 0 {
			return conflict("Dependency would create a cycle")
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO task_dependencies(task_id,depends_on,created_at)VALUES(?,?,?) ON CONFLICT DO NOTHING`, id, depends, now())
		return err
	})
}
func (s *Service) RemoveDependency(ctx context.Context, id, depends string) error {
	return s.mutate(ctx, id, "dependency_removed", "Prerequisite removed", func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `DELETE FROM task_dependencies WHERE task_id=? AND depends_on=?`, id, depends)
		return err
	})
}
func ValidatePlanInput(in PlanInput) error {
	if len(in.Text) > 64000 || len(in.Subtasks) > 50 {
		return invalid("Plan is too large")
	}
	for i, sub := range in.Subtasks {
		if err := validGoal(sub.Title, sub.Objective, sub.AcceptanceCriteria); err != nil {
			return err
		}
		seen := map[int]bool{}
		for _, dep := range sub.DependsOn {
			if dep < 0 || dep >= len(in.Subtasks) || dep == i {
				return invalid("Invalid subtask dependency index")
			}
			if seen[dep] {
				return invalid("Duplicate subtask dependency index")
			}
			seen[dep] = true
		}
	}
	// Validate the proposed graph before persisting any plan or child task.
	marks := make([]int, len(in.Subtasks))
	var visit func(int) bool
	visit = func(i int) bool {
		if marks[i] == 1 {
			return false
		}
		if marks[i] == 2 {
			return true
		}
		marks[i] = 1
		for _, d := range in.Subtasks[i].DependsOn {
			if !visit(d) {
				return false
			}
		}
		marks[i] = 2
		return true
	}
	for i := range in.Subtasks {
		if !visit(i) {
			return conflict("Subtask dependencies contain a cycle")
		}
	}
	return nil
}
func (s *Service) PutPlan(ctx context.Context, id string, in PlanInput) (Plan, error) {
	if err := ValidatePlanInput(in); err != nil {
		return Plan{}, err
	}
	if in.Subtasks == nil {
		in.Subtasks = []SubtaskInput{}
	}
	var out Plan
	err := s.mutate(ctx, id, "plan_updated", "Execution plan saved", func(tx *sql.Tx) error {
		t, err := getTask(ctx, tx, id)
		if err != nil {
			return err
		}
		if len(in.Subtasks) > 0 && t.ParentID != "" {
			return invalid("Nested subtasks are not supported")
		}
		if in.Confirmed && len(in.Subtasks) > 0 {
			var n int
			if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM tasks WHERE parent_id=?`, id).Scan(&n); err != nil {
				return err
			}
			if n > 0 {
				return conflict("This task already has subtasks; edit them directly instead of creating duplicates")
			}
		}
		var version int
		if err = tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(version),0)+1 FROM task_plans WHERE task_id=?`, id).Scan(&version); err != nil {
			return err
		}
		out = Plan{ID: model.NewID(), TaskID: id, Version: version, Text: in.Text, Subtasks: in.Subtasks, Confirmed: in.Confirmed, CreatedAt: now()}
		_, err = tx.ExecContext(ctx, `INSERT INTO task_plans(id,task_id,version,text,subtasks,confirmed,created_at) VALUES(?,?,?,?,?,?,?)`, out.ID, id, version, in.Text, jsonText(in.Subtasks), in.Confirmed, out.CreatedAt)
		if err != nil {
			return err
		}
		if in.Confirmed {
			ids := make([]string, len(in.Subtasks))
			for i, sub := range in.Subtasks {
				criteria := sub.AcceptanceCriteria
				if criteria == nil {
					criteria = []string{}
				}
				child := Task{ID: model.NewID(), ParentID: id, Title: strings.TrimSpace(sub.Title), Objective: sub.Objective, AcceptanceCriteria: criteria, Status: "pending", Stage: "planning", Revision: 1, CreatedAt: now(), UpdatedAt: now()}
				ids[i] = child.ID
				if err = insertTask(ctx, tx, child); err != nil {
					return err
				}
				if err = addEvent(ctx, tx, child.ID, "created", "Created from confirmed parent plan"); err != nil {
					return err
				}
			}
			for i, sub := range in.Subtasks {
				for _, d := range sub.DependsOn {
					if _, err = tx.ExecContext(ctx, `INSERT INTO task_dependencies VALUES(?,?,?)`, ids[i], ids[d], now()); err != nil {
						return err
					}
				}
			}
		}
		return nil
	})
	return out, err
}
func (s *Service) AddArtifact(ctx context.Context, id string, a Artifact) (Artifact, error) {
	if strings.TrimSpace(a.Title) == "" || len(a.Title) > 500 || len(a.URI) > 4096 || len(a.Summary) > 64000 {
		return Artifact{}, invalid("Artifact title is required; artifact data is too large")
	}
	switch a.Kind {
	case "commit", "pull_request", "file", "change", "test", "test_result", "command_result", "review", "summary", "document", "other":
	default:
		return Artifact{}, invalid("Unsupported artifact kind")
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return Artifact{}, err
	}
	defer tx.Rollback()
	if _, err = getTask(ctx, tx, id); err != nil {
		return Artifact{}, err
	}
	if a.RunID != "" {
		var owner string
		err = tx.QueryRowContext(ctx, `SELECT task_id FROM task_runs WHERE id=?`, a.RunID).Scan(&owner)
		if errors.Is(err, sql.ErrNoRows) {
			return Artifact{}, missing("Run")
		}
		if err != nil {
			return Artifact{}, err
		}
		if owner != id {
			return Artifact{}, invalid("Artifact run belongs to another task")
		}
	}
	// Agent declarations are references, never independent verification evidence.
	a.ID = model.NewID()
	a.TaskID = id
	a.Verified = false
	a.CreatedAt = now()
	_, err = tx.ExecContext(ctx, `INSERT INTO task_artifacts VALUES(?,?,NULLIF(?,''),?,?,?,?,?,?)`, a.ID, id, a.RunID, a.Kind, a.Title, a.URI, a.Summary, a.Verified, a.CreatedAt)
	if err != nil {
		return Artifact{}, err
	}
	if err = addEvent(ctx, tx, id, "artifact_added", a.Title); err != nil {
		return Artifact{}, err
	}
	if err = tx.Commit(); err != nil {
		return Artifact{}, err
	}
	return a, nil
}
func (s *Service) Accept(ctx context.Context, id string, accepted bool, summary string) (Task, error) {
	if len(summary) > 64000 {
		return Task{}, invalid("Acceptance summary is too large")
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return Task{}, err
	}
	defer tx.Rollback()
	t, err := getTask(ctx, tx, id)
	if err != nil {
		return Task{}, err
	}
	if t.Archived || t.Status == "running" || t.Status == "canceled" {
		return Task{}, conflict("A running, canceled or archived task cannot be accepted")
	}
	var active int
	if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM task_runs WHERE task_id=? AND status IN('reserved','starting','running','uncertain')`, id).Scan(&active); err != nil {
		return Task{}, err
	}
	if active > 0 {
		return Task{}, conflict("Resolve the active or uncertain execution before accepting this task")
	}
	if accepted && t.Status == "completed" {
		return t, nil
	}
	if accepted {
		var n int
		err = tx.QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM tasks WHERE parent_id=? AND status<>'completed')+(SELECT COUNT(*) FROM task_dependencies d JOIN tasks t ON t.id=d.depends_on WHERE d.task_id=? AND t.status<>'completed')`, id, id).Scan(&n)
		if err != nil {
			return Task{}, err
		}
		if n > 0 {
			return Task{}, conflict("Complete subtasks and prerequisites before accepting this task")
		}
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO task_acceptance_results VALUES(?,?,?,?,?,?)`, model.NewID(), id, accepted, summary, jsonText(t.AcceptanceCriteria), now())
	if err != nil {
		return Task{}, err
	}
	if accepted {
		t.Status = "completed"
		t.CompletedAt = now()
		t.Stage = "delivering"
	} else {
		t.Status = "waiting"
		t.CompletedAt = ""
		t.Stage = "verifying"
	}
	t.UpdatedAt = now()
	t.Revision++
	_, err = tx.ExecContext(ctx, `UPDATE tasks SET status=?,stage=?,completed_at=?,updated_at=?,revision=? WHERE id=?`, t.Status, t.Stage, t.CompletedAt, t.UpdatedAt, t.Revision, id)
	if err != nil {
		return Task{}, err
	}
	if err = addEvent(ctx, tx, id, "acceptance", summary); err != nil {
		return Task{}, err
	}
	if err = tx.Commit(); err != nil {
		return Task{}, err
	}
	return t, nil
}
