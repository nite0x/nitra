// Package task owns execution goals and their relationships. Context is a query
// projection belonging to a task, never an independently managed container.
package task

import (
	"fmt"
	"github.com/nite0x/nitra/internal/model"
)

type Task struct {
	ID                 string   `json:"id"`
	ParentID           string   `json:"parent_id,omitempty"`
	Title              string   `json:"title"`
	Objective          string   `json:"objective"`
	AcceptanceCriteria []string `json:"acceptance_criteria"`
	Status             string   `json:"status"`
	Stage              string   `json:"stage"`
	Archived           bool     `json:"archived"`
	Revision           int      `json:"revision"`
	CreatedAt          string   `json:"created_at"`
	UpdatedAt          string   `json:"updated_at"`
	CompletedAt        string   `json:"completed_at,omitempty"`
}
type CreateInput struct {
	Title              string   `json:"title"`
	Objective          string   `json:"objective"`
	AcceptanceCriteria []string `json:"acceptance_criteria"`
	ParentID           string   `json:"parent_id,omitempty"`
	IssueIDs           []string `json:"issue_ids,omitempty"`
	ProjectIDs         []string `json:"project_ids,omitempty"`
	ConversationID     string   `json:"conversation_id,omitempty"`
	RequestID          string   `json:"request_id,omitempty"`
}
type UpdateInput struct {
	Title              *string   `json:"title,omitempty"`
	Objective          *string   `json:"objective,omitempty"`
	AcceptanceCriteria *[]string `json:"acceptance_criteria,omitempty"`
	Status             *string   `json:"status,omitempty"`
	Stage              *string   `json:"stage,omitempty"`
	Revision           int       `json:"revision,omitempty"`
}
type SubtaskInput struct {
	Title              string   `json:"title"`
	Objective          string   `json:"objective"`
	AcceptanceCriteria []string `json:"acceptance_criteria"`
	DependsOn          []int    `json:"depends_on,omitempty"`
}
type PlanInput struct {
	Text      string         `json:"text"`
	Confirmed bool           `json:"confirmed"`
	Subtasks  []SubtaskInput `json:"subtasks,omitempty"`
}
type Plan struct {
	ID        string         `json:"id"`
	TaskID    string         `json:"task_id"`
	Version   int            `json:"version"`
	Text      string         `json:"text"`
	Subtasks  []SubtaskInput `json:"subtasks"`
	Confirmed bool           `json:"confirmed"`
	CreatedAt string         `json:"created_at"`
}
type Snapshot struct {
	ID                 string `json:"id"`
	TaskID             string `json:"task_id"`
	IssueID            string `json:"issue_id"`
	Identifier         string `json:"identifier"`
	Title              string `json:"title"`
	Description        string `json:"description"`
	SourceUpdatedAt    string `json:"source_updated_at"`
	ContentHash        string `json:"content_hash"`
	CreatedAt          string `json:"created_at"`
	Changed            bool   `json:"changed"`
	CurrentTitle       string `json:"current_title,omitempty"`
	CurrentDescription string `json:"current_description,omitempty"`
}
type IssueReference struct {
	IssueID    string `json:"issue_id"`
	Identifier string `json:"identifier"`
	Title      string `json:"title"`
	URL        string `json:"url"`
	Status     string `json:"status"`
}
type WorktreeReference struct {
	ProjectID string `json:"project_id"`
	Path      string `json:"path"`
	Mode      string `json:"mode"`
}
type Assignment struct {
	Provider     string `json:"provider"`
	Profile      string `json:"profile,omitempty"`
	Model        string `json:"model,omitempty"`
	Permission   string `json:"permission"`
	WorktreePath string `json:"worktree_path,omitempty"`
}
type ConversationReference struct {
	ConversationID string `json:"conversation_id"`
	Name           string `json:"name"`
	Provider       string `json:"provider"`
}
type Artifact struct {
	ID        string `json:"id"`
	TaskID    string `json:"task_id"`
	RunID     string `json:"run_id,omitempty"`
	Kind      string `json:"kind"`
	Title     string `json:"title"`
	URI       string `json:"uri"`
	Summary   string `json:"summary"`
	Verified  bool   `json:"verified"`
	CreatedAt string `json:"created_at"`
}
type MemoryReference struct {
	MemoryID string `json:"memory_id"`
	Title    string `json:"title"`
}
type Acceptance struct {
	ID        string   `json:"id"`
	Accepted  bool     `json:"accepted"`
	Summary   string   `json:"summary"`
	Criteria  []string `json:"criteria"`
	CreatedAt string   `json:"created_at"`
}
type Event struct {
	ID        int64  `json:"id"`
	Kind      string `json:"kind"`
	Message   string `json:"message"`
	CreatedAt string `json:"created_at"`
}
type Run struct {
	ID             string   `json:"id"`
	TaskID         string   `json:"task_id"`
	RequestID      string   `json:"request_id"`
	Fingerprint    string   `json:"fingerprint"`
	Purpose        string   `json:"purpose"`
	ConversationID string   `json:"conversation_id,omitempty"`
	Provider       string   `json:"provider"`
	Cwd            string   `json:"cwd"`
	ContextHash    string   `json:"context_hash"`
	Requirements   []string `json:"requirements"`
	Status         string   `json:"status"`
	TurnID         string   `json:"turn_id,omitempty"`
	RuntimeStatus  string   `json:"runtime_status,omitempty"`
	Error          string   `json:"error,omitempty"`
	StartedAt      string   `json:"started_at"`
	EndedAt        string   `json:"ended_at,omitempty"`
}
type Delivery struct {
	ID          string `json:"id"`
	TaskID      string `json:"task_id"`
	IssueID     string `json:"issue_id"`
	RequestID   string `json:"request_id"`
	Fingerprint string `json:"fingerprint"`
	Comment     string `json:"comment"`
	Transition  string `json:"transition,omitempty"`
	Status      string `json:"status"`
	CommentID   string `json:"comment_id,omitempty"`
	Error       string `json:"error,omitempty"`
	CreatedAt   string `json:"created_at"`
	UpdatedAt   string `json:"updated_at"`
}
type Context struct {
	Task          Task                    `json:"task"`
	Parent        *Task                   `json:"parent,omitempty"`
	Issues        []IssueReference        `json:"issues"`
	Requirements  []Snapshot              `json:"requirements"`
	Plan          *Plan                   `json:"plan,omitempty"`
	ActivePlan    *Plan                   `json:"active_plan,omitempty"`
	Subtasks      []Task                  `json:"subtasks"`
	Dependencies  []Task                  `json:"dependencies"`
	Projects      []model.Project         `json:"projects"`
	Worktrees     []WorktreeReference     `json:"worktrees"`
	Assignment    *Assignment             `json:"assignment,omitempty"`
	Conversations []ConversationReference `json:"conversations"`
	Runs          []Run                   `json:"runs"`
	Artifacts     []Artifact              `json:"artifacts"`
	MemoryRefs    []MemoryReference       `json:"memory_refs"`
	Acceptance    []Acceptance            `json:"acceptance"`
	Events        []Event                 `json:"events"`
	Deliveries    []Delivery              `json:"deliveries"`
}
type ResolvedContext struct {
	TaskID         string     `json:"task_id"`
	TaskRevision   int        `json:"task_revision"`
	Instruction    string     `json:"instruction"`
	Cwd            string     `json:"cwd"`
	ProjectID      string     `json:"project_id"`
	Assignment     Assignment `json:"assignment"`
	RequirementIDs []string   `json:"requirement_ids"`
	Hash           string     `json:"hash"`
}
type Error struct {
	Status  int
	Message string
}

func (e *Error) Error() string      { return e.Message }
func invalid(message string) error  { return &Error{400, message} }
func conflict(message string) error { return &Error{409, message} }
func missing(kind string) error     { return &Error{404, fmt.Sprintf("%s not found", kind)} }
