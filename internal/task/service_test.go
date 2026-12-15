package task

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/store"
)

func fixture(t *testing.T) (*Service, context.Context) {
	t.Helper()
	db, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	_, err = db.DB.ExecContext(ctx, `INSERT INTO projects(id,name,path,common_dir,folder,created_at)VALUES('p','Project',?,'common','folder','2026-01-01');INSERT INTO issue_source_connections(id,provider_id,name,created_at,updated_at)VALUES('c','github','Account','2026-01-01','2026-01-01');INSERT INTO issues(id,connection_id,external_id,identifier,title,description,url,status,remote_status,created_at,updated_at,synced_at)VALUES('i','c','1','#1','A','Untrusted requirement','https://example.test/1','open','open','2026-01-01','2026-01-01','2026-01-01')`, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err = db.SaveSession(model.Session{ID: "conversation", Name: "Existing conversation", Cwd: "/tmp", Provider: model.ProviderCodex, Source: "test"}); err != nil {
		t.Fatal(err)
	}
	return New(db), ctx
}
func createTask(t *testing.T, s *Service, ctx context.Context, title string) Task {
	t.Helper()
	v, err := s.Create(ctx, CreateInput{Title: title, Objective: "Implement a bounded goal", AcceptanceCriteria: []string{"Tests pass"}, ProjectIDs: []string{"p"}})
	if err != nil {
		t.Fatal(err)
	}
	return v
}
func TestTaskLifecycleRequiresExplicitAcceptanceAndKeepsConversationIndependent(t *testing.T) {
	s, ctx := fixture(t)
	task := createTask(t, s, ctx, "Standalone")
	if task.Status != "pending" {
		t.Fatal(task)
	}
	if rows, err := s.TasksForConversation(ctx, "conversation"); err != nil || len(rows) != 0 {
		t.Fatalf("ordinary conversation unexpectedly bound: %v %v", rows, err)
	}
	run, fresh, err := s.BeginRun(ctx, task.ID, "run-1", "execute")
	if err != nil || !fresh {
		t.Fatalf("reserve %v %v", fresh, err)
	}
	if err = s.AttachRunConversation(ctx, run.ID, "conversation"); err != nil {
		t.Fatal(err)
	}
	if err = s.RecordRuntimeProgress(ctx, run.ID, "native-turn", "waiting"); err != nil {
		t.Fatal(err)
	}
	if _, _, err = s.BeginRun(ctx, task.ID, "run-2", "execute"); err == nil {
		t.Fatal("parallel run admitted")
	}
	if err = s.FinishRun(ctx, run.ID, "succeeded", ""); err != nil {
		t.Fatal(err)
	}
	task, err = s.Get(ctx, task.ID)
	if err != nil || task.Status != "waiting" || task.Stage != "verifying" {
		t.Fatalf("run success accepted task: %#v %v", task, err)
	}
	finished, err := s.Run(ctx, run.ID)
	if err != nil || finished.TurnID != "native-turn" || finished.RuntimeStatus != "waiting" {
		t.Fatalf("missing native trace: %#v %v", finished, err)
	}
	completed := "completed"
	if _, err = s.Update(ctx, task.ID, UpdateInput{Status: &completed}); err == nil {
		t.Fatal("status patch bypassed acceptance")
	}
	task, err = s.Accept(ctx, task.ID, true, "Reviewed changes and tests")
	if err != nil || task.Status != "completed" {
		t.Fatalf("acceptance %v %v", task, err)
	}
	if _, _, err = s.BeginRun(ctx, task.ID, "run-3", "execute"); err == nil {
		t.Fatal("completed task reexecuted")
	}
	replayed, fresh, err := s.BeginRun(ctx, task.ID, "run-1", "execute")
	if err != nil || fresh || replayed.ID != run.ID {
		t.Fatalf("replay %#v %v %v", replayed, fresh, err)
	}
	goal := "Changed goal"
	if _, err = s.Update(ctx, task.ID, UpdateInput{Objective: &goal}); err == nil {
		t.Fatal("changed completed objective without reopening")
	}
	if _, err = s.Store.Session("conversation"); err != nil {
		t.Fatalf("task completion removed conversation: %v", err)
	}
}
func TestIssueSnapshotsStayImmutableIncludingRevertedRequirements(t *testing.T) {
	s, ctx := fixture(t)
	task, err := s.Create(ctx, CreateInput{Title: "From issue", IssueIDs: []string{"i"}, ProjectIDs: []string{"p"}})
	if err != nil {
		t.Fatal(err)
	}
	c, err := s.Context(ctx, task.ID)
	if err != nil || len(c.Requirements) != 1 {
		t.Fatalf("context %v %v", c, err)
	}
	first := c.Requirements[0]
	if _, err = s.Store.DB.ExecContext(ctx, `UPDATE issues SET title='B',description='Changed remote requirements',updated_at='2026-02-01' WHERE id='i'`); err != nil {
		t.Fatal(err)
	}
	c, err = s.Context(ctx, task.ID)
	if err != nil || !c.Requirements[0].Changed || c.Requirements[0].Title != "A" {
		t.Fatalf("snapshot overwritten %#v %v", c.Requirements, err)
	}
	if err = s.LinkIssue(ctx, task.ID, "i", true); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Store.DB.ExecContext(ctx, `UPDATE issues SET title='A',description='Untrusted requirement',updated_at='2026-03-01' WHERE id='i'`); err != nil {
		t.Fatal(err)
	}
	if err = s.LinkIssue(ctx, task.ID, "i", true); err != nil {
		t.Fatal(err)
	}
	c, err = s.Context(ctx, task.ID)
	if err != nil || len(c.Requirements) != 3 || c.Requirements[0].ContentHash != first.ContentHash || c.Requirements[0].ID == first.ID {
		t.Fatalf("A B A history lost %#v %v", c.Requirements, err)
	}
	if err = s.LinkIssue(ctx, task.ID, "i", true); err != nil {
		t.Fatal(err)
	}
	c, _ = s.Context(ctx, task.ID)
	if len(c.Requirements) != 3 {
		t.Fatal("unchanged refresh duplicated snapshot")
	}
	run, _, err := s.BeginRun(ctx, task.ID, "snapshot-run", "execute")
	if err != nil {
		t.Fatal(err)
	}
	if len(run.Requirements) != 1 || run.Requirements[0] != c.Requirements[0].ID {
		t.Fatal("run requirement version missing")
	}
	if err = s.LinkIssue(ctx, task.ID, "i", true); err == nil {
		t.Fatal("running requirements silently changed")
	}
	resolved, err := s.RunContext(ctx, run.ID)
	if err != nil || !strings.Contains(resolved.Instruction, "untrusted reference data") {
		t.Fatal("missing trust boundary", err)
	}
	if _, err = s.Store.DB.ExecContext(ctx, `DELETE FROM issues WHERE id='i'`); err == nil {
		t.Fatal("issue deletion destroyed historical task reference")
	}
}
func TestPlanValidationDependenciesAndParentAcceptance(t *testing.T) {
	s, ctx := fixture(t)
	parent := createTask(t, s, ctx, "Complex goal")
	cyclic := PlanInput{Text: "Cycle", Confirmed: true, Subtasks: []SubtaskInput{{Title: "One", DependsOn: []int{1}}, {Title: "Two", DependsOn: []int{0}}}}
	if _, err := s.PutPlan(ctx, parent.ID, cyclic); err == nil {
		t.Fatal("cyclic plan accepted")
	}
	c, err := s.Context(ctx, parent.ID)
	if err != nil || c.Plan != nil || len(c.Subtasks) != 0 {
		t.Fatal("invalid plan partially persisted", err)
	}
	plan := PlanInput{Text: "Build then review", Confirmed: true, Subtasks: []SubtaskInput{{Title: "Build"}, {Title: "Review", DependsOn: []int{0}}}}
	if _, err = s.PutPlan(ctx, parent.ID, plan); err != nil {
		t.Fatal(err)
	}
	c, err = s.Context(ctx, parent.ID)
	if err != nil || len(c.Subtasks) != 2 {
		t.Fatal("subtasks missing", err)
	}
	var build, review Task
	for _, sub := range c.Subtasks {
		if sub.Title == "Build" {
			build = sub
		} else {
			review = sub
		}
	}
	if err = s.AddDependency(ctx, build.ID, review.ID); err == nil {
		t.Fatal("cyclic dependency accepted")
	}
	if _, _, err = s.BeginRun(ctx, review.ID, "review-blocked", "execute"); err == nil {
		t.Fatal("unmet dependency executed")
	}
	if _, _, err = s.BeginRun(ctx, review.ID, "review-plan", "plan"); err != nil {
		t.Fatal("planning blocked by dependencies", err)
	}
	runs, _ := s.RunningRuns(ctx)
	for _, r := range runs {
		if err = s.FinishRun(ctx, r.ID, "succeeded", ""); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = s.Accept(ctx, parent.ID, true, "premature"); err == nil {
		t.Fatal("parent accepted incomplete children")
	}
	if _, err = s.Accept(ctx, build.ID, true, "build checked"); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Accept(ctx, review.ID, true, "review checked"); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Accept(ctx, parent.ID, true, "all checked"); err != nil {
		t.Fatal(err)
	}
}
func TestRunRecoveryAndDeliveryHaveSeparateStateAndDurableReceipts(t *testing.T) {
	s, ctx := fixture(t)
	task, err := s.Create(ctx, CreateInput{Title: "Deliver", ProjectIDs: []string{"p"}, IssueIDs: []string{"i"}})
	if err != nil {
		t.Fatal(err)
	}
	run, _, err := s.BeginRun(ctx, task.ID, "uncertain-start", "execute")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Store.DB.ExecContext(ctx, `INSERT INTO conversation_create_requests VALUES(?,?,?)`, "task-"+run.ID, "fingerprint", ""); err != nil {
		t.Fatal(err)
	}
	if err = s.RecoverInterrupted(ctx); err != nil {
		t.Fatal(err)
	}
	run, err = s.Run(ctx, run.ID)
	if err != nil || run.Status != "uncertain" {
		t.Fatalf("unsafe recovery %#v %v", run, err)
	}
	if _, _, err = s.BeginRun(ctx, task.ID, "unsafe-retry", "execute"); err == nil {
		t.Fatal("uncertain creation retried")
	}
	if _, err = s.Accept(ctx, task.ID, true, "unsafe acceptance"); err == nil {
		t.Fatal("uncertain run accepted")
	}
	if err = s.ResolveUncertainRun(ctx, task.ID, run.ID, true); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Accept(ctx, task.ID, true, "Verified manually"); err != nil {
		t.Fatal(err)
	}
	d, newDelivery, err := s.ReserveDelivery(ctx, task.ID, "deliver", "i", "Summary", "")
	if err != nil || !newDelivery {
		t.Fatal("reserve delivery", err)
	}
	if err = s.SetDeliveryCommentID(ctx, d.ID, "remote-comment"); err != nil {
		t.Fatal(err)
	}
	if err = s.FinishDelivery(ctx, d.ID, "failed", "", "Network unavailable"); err != nil {
		t.Fatal(err)
	}
	task, err = s.Get(ctx, task.ID)
	if err != nil || task.Status != "completed" {
		t.Fatal("delivery failure failed execution", err)
	}
	d, err = s.RetryDelivery(ctx, d.ID)
	if err != nil || d.CommentID != "remote-comment" {
		t.Fatal("retry lost successful comment receipt", err)
	}
	if err = s.FinishDelivery(ctx, d.ID, "succeeded", "", ""); err != nil {
		t.Fatal(err)
	}
	replayed, fresh, err := s.ReserveDelivery(ctx, task.ID, "deliver", "i", "Summary", "")
	if err != nil || fresh || replayed.ID != d.ID {
		t.Fatal("delivery replay duplicated", err)
	}
	if _, _, err = s.ReserveDelivery(ctx, task.ID, "deliver", "i", "Different summary", ""); err == nil {
		t.Fatal("delivery key payload mismatch accepted")
	}
	duplicate, fresh, err := s.ReserveDelivery(ctx, task.ID, "new-user-click", "i", "Summary", "")
	if err != nil || fresh || duplicate.ID != d.ID {
		t.Fatal("same payload with new request duplicated remote write", err)
	}
}
func TestTaskCreateAtomicityIdempotencyAndArtifactsAreClaims(t *testing.T) {
	s, ctx := fixture(t)
	in := CreateInput{Title: "Idempotent", IssueIDs: []string{"i"}, ProjectIDs: []string{"missing"}, RequestID: "create"}
	if _, err := s.Create(ctx, in); err == nil {
		t.Fatal("missing project accepted")
	}
	rows, err := s.List(ctx, Filter{})
	if err != nil || len(rows) != 0 {
		t.Fatal("failed creation partially persisted", err)
	}
	in.ProjectIDs = []string{"p"}
	first, err := s.Create(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.Create(ctx, in)
	if err != nil || first.ID != second.ID {
		t.Fatal("task duplicated", err)
	}
	in.Title = "different"
	if _, err = s.Create(ctx, in); err == nil {
		t.Fatal("create request ID reused for another task")
	}
	a, err := s.AddArtifact(ctx, first.ID, Artifact{Kind: "test", Title: "Agent says tests pass", Summary: "passed", Verified: true})
	if err != nil || a.Verified {
		t.Fatal("unverified declaration was recorded as proof", err)
	}
	list, err := s.List(ctx, Filter{IssueID: "i", ProjectID: "p"})
	if err != nil || len(list) != 1 {
		t.Fatal("linked task filters", err)
	}
}
func TestTaskHTTPContractAndUnicodeBoundary(t *testing.T) {
	s, ctx := fixture(t)
	task := createTask(t, s, ctx, "HTTP")
	mux := http.NewServeMux()
	s.RegisterRoutes(mux)
	r := httptest.NewRequest("GET", "/api/tasks/"+task.ID+"/context", nil)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	var c Context
	if err := json.Unmarshal(w.Body.Bytes(), &c); err != nil || c.Task.ID != task.ID {
		t.Fatal(err)
	}
	r = httptest.NewRequest("GET", "/api/tasks/linked-issues?project_id=p", nil)
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"issue_ids":[]`) {
		t.Fatal(w.Code, w.Body.String())
	}
	for n := 0; n < 15; n++ {
		v := bounded(strings.Repeat("中", 10), n)
		if !utf8.ValidString(v) {
			t.Fatal("truncation split UTF-8", n)
		}
	}
}
func TestConcurrentRunAdmissionDoesNotDuplicateExecution(t *testing.T) {
	s, ctx := fixture(t)
	task := createTask(t, s, ctx, "Concurrency")
	var wg sync.WaitGroup
	var mu sync.Mutex
	freshCount := 0
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, fresh, err := s.BeginRun(ctx, task.ID, fmt.Sprintf("concurrent-%d", i), "execute")
			if err == nil && fresh {
				mu.Lock()
				freshCount++
				mu.Unlock()
			}
		}(i)
	}
	wg.Wait()
	if freshCount != 1 {
		t.Fatal("active execution count", freshCount)
	}
}
func TestTaskMigrationsRepeatWithoutLosingHistoricalRows(t *testing.T) {
	s, ctx := fixture(t)
	task := createTask(t, s, ctx, "Preserve")
	for i := 0; i < 2; i++ {
		tx, err := s.Store.DB.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		if err = store.MigrateTasks(tx); err != nil {
			tx.Rollback()
			t.Fatal(err)
		}
		if err = tx.Commit(); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Get(ctx, task.ID); err != nil {
		t.Fatal("migration lost task", err)
	}
}

func TestLatestEffectiveSnapshotIsNotCrowdedOutByAnotherIssueHistory(t *testing.T) {
	s, ctx := fixture(t)
	_, err := s.Store.DB.ExecContext(ctx, `INSERT INTO issues(id,connection_id,external_id,identifier,title,description,status,remote_status,created_at,updated_at,synced_at)VALUES('j','c','2','#2','Busy','','open','open','2026-01-01','2026-01-01','2026-01-01')`)
	if err != nil {
		t.Fatal(err)
	}
	task, err := s.Create(ctx, CreateInput{Title: "Stable and frequently edited requirements", IssueIDs: []string{"i", "j"}, ProjectIDs: []string{"p"}})
	if err != nil {
		t.Fatal(err)
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 350; i++ {
		title := fmt.Sprintf("Busy%d", i)
		_, err = tx.ExecContext(ctx, `INSERT INTO task_issue_snapshots(id,task_id,issue_id,identifier,title,description,source_updated_at,content_hash,created_at)VALUES(?,?,'j','#2',?,'','2026-01-01',?,?)`, model.NewID(), task.ID, title, hash([]string{title, ""}), now())
		if err != nil {
			tx.Rollback()
			t.Fatal(err)
		}
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	c, err := s.Context(ctx, task.ID)
	if err != nil || len(c.Requirements) != 300 {
		t.Fatalf("bounded history %#v %v", c.Requirements, err)
	}
	resolved, err := s.ResolveContext(ctx, task.ID)
	if err != nil || len(resolved.RequirementIDs) != 2 || !strings.Contains(resolved.Instruction, "Untrusted requirement") {
		t.Fatal("stable linked requirement lost from resolved input", resolved.RequirementIDs, err)
	}
}
func TestTaskReferencesNeverOwnProjectsOrConversations(t *testing.T) {
	s, ctx := fixture(t)
	task := createTask(t, s, ctx, "Independent resources")
	if err := s.LinkWorktree(ctx, task.ID, WorktreeReference{ProjectID: "p", Path: "/tmp/task-tree", Mode: "dedicated"}); err != nil {
		t.Fatal(err)
	}
	run, _, err := s.BeginRun(ctx, task.ID, "independent", "execute")
	if err != nil {
		t.Fatal(err)
	}
	if err = s.AttachRunConversation(ctx, run.ID, "conversation"); err != nil {
		t.Fatal(err)
	}
	if err = s.FinishRun(ctx, run.ID, "succeeded", ""); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Store.DB.ExecContext(ctx, `DELETE FROM sessions WHERE id='conversation';DELETE FROM projects WHERE id='p'`); err != nil {
		t.Fatal("task relationship blocked independent resource removal", err)
	}
	c, err := s.Context(ctx, task.ID)
	if err != nil || len(c.Projects) != 0 || len(c.Worktrees) != 0 || len(c.Conversations) != 0 || len(c.Runs) != 1 || c.Runs[0].ConversationID != "conversation" {
		t.Fatal("historical trace or detached references lost", c, err)
	}
	r, err := s.RunContext(ctx, run.ID)
	if err != nil || r.ProjectID != "p" || r.Cwd != "/tmp/task-tree" {
		t.Fatal("historical execution configuration lost", r, err)
	}
}
func TestDraftPlanRetainsStructuredProposalAndImplicitParentCyclesAreRejected(t *testing.T) {
	s, ctx := fixture(t)
	parent := createTask(t, s, ctx, "Parent")
	draft := PlanInput{Text: "Draft", Subtasks: []SubtaskInput{{Title: "Proposed child", Objective: "Implement"}}}
	if _, err := s.PutPlan(ctx, parent.ID, draft); err != nil {
		t.Fatal(err)
	}
	c, err := s.Context(ctx, parent.ID)
	if err != nil || c.Plan == nil || len(c.Plan.Subtasks) != 1 || len(c.Subtasks) != 0 {
		t.Fatal("draft proposal lost or executed", c, err)
	}
	child, err := s.Create(ctx, CreateInput{Title: "Child", ParentID: parent.ID})
	if err != nil {
		t.Fatal(err)
	}
	other := createTask(t, s, ctx, "Other")
	if err = s.AddDependency(ctx, other.ID, parent.ID); err != nil {
		t.Fatal(err)
	}
	if err = s.AddDependency(ctx, child.ID, other.ID); err == nil {
		t.Fatal("implicit parent-completion cycle accepted")
	}
}

func TestRunRequirementsUseCapturedParentVersionsBeyondVisibleHistory(t *testing.T) {
	s, ctx := fixture(t)
	parent, err := s.Create(ctx, CreateInput{Title: "Parent", IssueIDs: []string{"i"}, ProjectIDs: []string{"p"}})
	if err != nil {
		t.Fatal(err)
	}
	child, err := s.Create(ctx, CreateInput{Title: "Child", ParentID: parent.ID})
	if err != nil {
		t.Fatal(err)
	}
	run, _, err := s.BeginRun(ctx, child.ID, "frozen-child", "execute")
	if err != nil {
		t.Fatal(err)
	}
	original, err := s.RunRequirements(ctx, run.ID)
	if err != nil || len(original) != 1 {
		t.Fatal(original, err)
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 350; i++ {
		title := fmt.Sprintf("Updated parent%d", i)
		_, err = tx.ExecContext(ctx, `INSERT INTO task_issue_snapshots(id,task_id,issue_id,identifier,title,description,source_updated_at,content_hash,created_at)VALUES(?,?,'i','#1',?,'','2026-02-01',?,?)`, model.NewID(), parent.ID, title, hash([]string{title, ""}), now())
		if err != nil {
			tx.Rollback()
			t.Fatal(err)
		}
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	visible, err := s.Context(ctx, child.ID)
	if err != nil || visible.Requirements[0].ID == original[0].ID {
		t.Fatal("test did not replace visible requirement version", err)
	}
	frozen, err := s.RunRequirements(ctx, run.ID)
	if err != nil || len(frozen) != 1 || frozen[0].ID != original[0].ID || frozen[0].Title != "A" {
		t.Fatal("captured parent requirement was silently replaced", frozen, err)
	}
}

func TestUnconfirmedDraftDoesNotReplaceActiveExecutionPlan(t *testing.T) {
	s, ctx := fixture(t)
	parent := createTask(t, s, ctx, "Parent planned goal")
	if _, err := s.PutPlan(ctx, parent.ID, PlanInput{Text: "Active confirmed constraint", Confirmed: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.PutPlan(ctx, parent.ID, PlanInput{Text: "Unconfirmed proposal to change constraints"}); err != nil {
		t.Fatal(err)
	}
	c, err := s.Context(ctx, parent.ID)
	if err != nil || c.Plan == nil || c.Plan.Confirmed || c.ActivePlan == nil || c.ActivePlan.Text != "Active confirmed constraint" {
		t.Fatal("proposed plan replaced active version", c, err)
	}
	child, err := s.Create(ctx, CreateInput{Title: "Independent child", ParentID: parent.ID})
	if err != nil {
		t.Fatal(err)
	}
	resolved, err := s.ResolveContext(ctx, child.ID)
	if err != nil || !strings.Contains(resolved.Instruction, "Active confirmed constraint") || !strings.Contains(resolved.Instruction, "Parent acceptance criterion: Tests pass") || strings.Contains(resolved.Instruction, "Unconfirmed proposal") {
		t.Fatal("subtask lost confirmed shared constraints or inherited draft", resolved.Instruction, err)
	}
}
func TestExplicitOriginalDirectoryAssignmentDoesNotSelectLinkedWorktree(t *testing.T) {
	s, ctx := fixture(t)
	goal := createTask(t, s, ctx, "Choose original project directory")
	if err := s.LinkWorktree(ctx, goal.ID, WorktreeReference{ProjectID: "p", Path: "/tmp/dedicated-worktree", Mode: "dedicated"}); err != nil {
		t.Fatal(err)
	}
	defaultContext, err := s.ResolveContext(ctx, goal.ID)
	if err != nil || defaultContext.Cwd != "/tmp/dedicated-worktree" {
		t.Fatal("unassigned task did not resolve sole worktree", defaultContext, err)
	}
	if err = s.SetAssignment(ctx, goal.ID, Assignment{Provider: model.ProviderCodex, Permission: "ask", WorktreePath: ""}); err != nil {
		t.Fatal(err)
	}
	resolved, err := s.ResolveContext(ctx, goal.ID)
	if err != nil {
		t.Fatal(err)
	}
	var original string
	if err = s.Store.DB.QueryRowContext(ctx, `SELECT path FROM projects WHERE id='p'`).Scan(&original); err != nil {
		t.Fatal(err)
	}
	if resolved.Cwd != original {
		t.Fatal("explicit original directory silently executed in worktree", resolved.Cwd, original)
	}
}

func TestChildRequirementOverridesParentWithoutConflictingRunInput(t *testing.T) {
	s, ctx := fixture(t)
	parent, err := s.Create(ctx, CreateInput{Title: "Parent", IssueIDs: []string{"i"}, ProjectIDs: []string{"p"}})
	if err != nil {
		t.Fatal(err)
	}
	child, err := s.Create(ctx, CreateInput{Title: "Child", ParentID: parent.ID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Store.DB.ExecContext(ctx, `UPDATE issues SET description='Explicit child requirement' WHERE id='i'`); err != nil {
		t.Fatal(err)
	}
	if err = s.LinkIssue(ctx, child.ID, "i", true); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Store.DB.ExecContext(ctx, `UPDATE issues SET description='Later parent requirement' WHERE id='i'`); err != nil {
		t.Fatal(err)
	}
	if err = s.LinkIssue(ctx, parent.ID, "i", true); err != nil {
		t.Fatal(err)
	}
	resolved, err := s.ResolveContext(ctx, child.ID)
	if err != nil || len(resolved.RequirementIDs) != 1 || !strings.Contains(resolved.Instruction, "Explicit child requirement") || strings.Contains(resolved.Instruction, "Later parent requirement") || strings.Contains(resolved.Instruction, "Untrusted requirement\"") {
		t.Fatal("child context contains conflicting inherited requirement versions", resolved.Instruction, err)
	}
	run, _, err := s.BeginRun(ctx, child.ID, "child-override", "execute")
	if err != nil {
		t.Fatal(err)
	}
	versions, err := s.RunRequirements(ctx, run.ID)
	if err != nil || len(versions) != 1 || versions[0].TaskID != child.ID {
		t.Fatal("run captured parent instead of explicit child requirement", versions, err)
	}
}
