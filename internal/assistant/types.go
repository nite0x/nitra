package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/session"
)

const (
	GrantEnv    = "NITRA_ASSISTANT_GRANT"
	GrantHeader = "X-Nitra-Assistant-Grant"
	CallPath    = "/internal/assistant-tool"
)

const (
	KindUserMessage    = "user_message"
	KindAssistantReply = "assistant_reply"
	KindProactiveAlert = "proactive_alert"
	KindBriefing       = "briefing"
	KindActionProposal = "action_proposal"
	KindDispatchCard   = "dispatch_card"
	KindTopicDivider   = "topic_divider"
)

const (
	CategoryPreference  = "preference"
	CategoryGoal        = "goal"
	CategoryWorkflow    = "workflow"
	CategoryFact        = "fact"
	CategoryProjectNote = "project_note"
)

type ProactiveConfig struct {
	SessionCompletion bool   `json:"session_completion"`
	ApprovalStalled   bool   `json:"approval_stalled"`
	DirtyWorktree     bool   `json:"dirty_worktree"`
	DailyBriefing     bool   `json:"daily_briefing"`
	BriefingTime      string `json:"briefing_time,omitempty"`
}

type Profile struct {
	Dispatch        DispatchPreferences `json:"dispatch"`
	Provider        string              `json:"provider"`
	Model           string              `json:"model,omitempty"`
	ReasoningEffort string              `json:"reasoning_effort,omitempty"`
	ActiveSegmentID string              `json:"active_segment_id,omitempty"`
	Proactive       ProactiveConfig     `json:"proactive"`
	LastReadItemID  int64               `json:"last_read_item_id"`
	UnreadCount     int                 `json:"unread_count"`
	MemoryCount     int                 `json:"memory_count"`
	UpdatedAt       int64               `json:"updated_at"`
}

type ProfileUpdate struct {
	Dispatch        json.RawMessage  `json:"dispatch,omitempty"`
	Provider        *string          `json:"provider,omitempty"`
	Model           *string          `json:"model,omitempty"`
	ReasoningEffort *string          `json:"reasoning_effort,omitempty"`
	Proactive       *ProactiveConfig `json:"proactive,omitempty"`
}

type Segment struct {
	ID              string `json:"id"`
	Provider        string `json:"provider"`
	NativeSessionID string `json:"native_session_id,omitempty"`
	Model           string `json:"model,omitempty"`
	Status          string `json:"status"`
	TurnCount       int    `json:"turn_count"`
	Summary         string `json:"summary,omitempty"`
	CreatedAt       int64  `json:"created_at"`
	UpdatedAt       int64  `json:"updated_at"`
}

type ToolActivity struct {
	Input   string `json:"input,omitempty"`
	ID      string `json:"id,omitempty"`
	Name    string `json:"name"`
	Status  string `json:"status"`
	Summary string `json:"summary,omitempty"`
}

type MemoryUpdateRef struct {
	ID       int64  `json:"id"`
	Action   string `json:"action"` // created | updated | deleted
	Title    string `json:"title"`
	Category string `json:"category,omitempty"`
}

type ActionProposal struct {
	ID        string          `json:"id"`
	Action    string          `json:"action"` // dispatch_conversation | create_worktree
	Status    string          `json:"status"` // pending | confirmed | rejected | failed
	Title     string          `json:"title"`
	Summary   string          `json:"summary,omitempty"`
	Arguments json.RawMessage `json:"arguments,omitempty"`
	ResultURL string          `json:"result_url,omitempty"`
	Error     string          `json:"error,omitempty"`
}

type DispatchState struct {
	Automatic      bool   `json:"automatic,omitempty"`
	BranchHint     string `json:"branch_hint,omitempty"`
	Decision       string `json:"decision,omitempty"`
	OriginalSource int64  `json:"original_source,omitempty"`
	GroupID        string `json:"group_id,omitempty"`
	StepID         string `json:"step_id,omitempty"`
	Evidence       string `json:"evidence,omitempty"`
	Baseline       string `json:"baseline,omitempty"`
	EndVersion     string `json:"end_version,omitempty"`
	Verification   string `json:"verification,omitempty"`
	References     string `json:"references,omitempty"`
	Isolate        bool   `json:"isolate,omitempty"`
	Acceptance     string `json:"acceptance,omitempty"`
	Stage          string `json:"stage,omitempty"`
	Attachments    string `json:"-"`
	Linked         bool   `json:"linked,omitempty"`

	StartedAt    int64  `json:"started_at,omitempty"`
	TurnID       string `json:"turn_id,omitempty"`
	DelegationID string `json:"delegation_id"`
	Round        int    `json:"round"`
	RunID        string `json:"run_id,omitempty"`
	Title        string `json:"title"`
	Mode         string `json:"mode"`
	PreviousMode string `json:"-"`
	WorktreeID   string `json:"worktree_id"`

	SessionID     string `json:"session_id"`
	EnvironmentID string `json:"environment_id,omitempty"`
	ProjectID     string `json:"project_id,omitempty"`
	ProjectName   string `json:"project_name,omitempty"`
	Directory     string `json:"directory,omitempty"`
	Branch        string `json:"branch,omitempty"`
	Provider      string `json:"provider,omitempty"`
	Status        string `json:"status"`
	Summary       string `json:"summary,omitempty"`
	OpenURL       string `json:"open_url,omitempty"`
}

type ProactiveAlert struct {
	RuleKind string `json:"rule_kind"`
	Severity string `json:"severity,omitempty"`
	Title    string `json:"title"`
	OpenURL  string `json:"open_url,omitempty"`
}

type TimelinePayload struct {
	Group         json.RawMessage   `json:"group,omitempty"`
	Provider      string            `json:"provider,omitempty"`
	Model         string            `json:"model,omitempty"`
	Status        string            `json:"status,omitempty"`
	Error         string            `json:"error,omitempty"`
	Tools         []ToolActivity    `json:"tools,omitempty"`
	MemoryUpdates []MemoryUpdateRef `json:"memory_updates,omitempty"`
	Proposal      *ActionProposal   `json:"proposal,omitempty"`
	Dispatch      *DispatchState    `json:"dispatch,omitempty"`
	Alert         *ProactiveAlert   `json:"alert,omitempty"`
}

type TimelineItem struct {
	Instruction    string          `json:"instruction,omitempty"`
	ManualDispatch bool            `json:"manual_dispatch,omitempty"`
	ID             int64           `json:"id"`
	SegmentID      string          `json:"segment_id,omitempty"`
	Kind           string          `json:"kind"`
	Content        string          `json:"content"`
	Payload        TimelinePayload `json:"payload"`
	CreatedAt      int64           `json:"created_at"`
	UpdatedAt      int64           `json:"updated_at"`
}

type Memory struct {
	Excluded     bool   `json:"excluded"`
	ID           int64  `json:"id"`
	TopicKey     string `json:"topic_key,omitempty"`
	Category     string `json:"category"`
	Title        string `json:"title"`
	Content      string `json:"content"`
	Pinned       bool   `json:"pinned"`
	Source       string `json:"source"`
	SourceItemID int64  `json:"source_item_id,omitempty"`
	CreatedAt    int64  `json:"created_at"`
	UpdatedAt    int64  `json:"updated_at"`
}

type MemoryUpsertInput struct {
	Excluded     *bool  `json:"excluded,omitempty"`
	ID           int64  `json:"id,omitempty"`
	TopicKey     string `json:"topic_key,omitempty"`
	Category     string `json:"category,omitempty"`
	Title        string `json:"title"`
	Content      string `json:"content"`
	Pinned       *bool  `json:"pinned,omitempty"`
	Source       string `json:"source,omitempty"`
	SourceItemID int64  `json:"source_item_id,omitempty"`
}

type Watch struct {
	ID              string          `json:"id"`
	Kind            string          `json:"kind"`
	Title           string          `json:"title"`
	Config          json.RawMessage `json:"config"`
	Status          string          `json:"status"`
	NextRunAt       int64           `json:"next_run_at,omitempty"`
	LastTriggeredAt int64           `json:"last_triggered_at,omitempty"`
	CreatedAt       int64           `json:"created_at"`
	UpdatedAt       int64           `json:"updated_at"`
}

type LiveState struct {
	TopicID          int64                 `json:"topic_id"`
	Approval         *session.ChatApproval `json:"approval,omitempty"`
	DispatchRevision uint64                `json:"dispatch_revision"`
	Revision         uint64                `json:"revision"`
	Busy             bool                  `json:"busy"`
	Status           string                `json:"status"`
	Provider         string                `json:"provider"`
	Model            string                `json:"model,omitempty"`
	ActiveItemID     int64                 `json:"active_item_id,omitempty"`
	StreamText       string                `json:"stream_text,omitempty"`
	Tools            []ToolActivity        `json:"tools,omitempty"`
	MemoryUpdates    []MemoryUpdateRef     `json:"memory_updates,omitempty"`
	Error            string                `json:"error,omitempty"`
	UnreadCount      int                   `json:"unread_count"`
	MemoryCount      int                   `json:"memory_count"`
	LatestItemID     int64                 `json:"latest_item_id,omitempty"`
}

type ToolRequest struct {
	Tool  string          `json:"tool"`
	Input json.RawMessage `json:"input"`
}

type ToolDeps struct {
	Title               func(context.Context, string, string, string) (string, error)
	Delegation          func(ctx context.Context, itemID int64, tool string, input json.RawMessage) (any, error)
	ListProjects        func(ctx context.Context, query string) (any, error)
	GetProject          func(ctx context.Context, projectID, environmentID string, refresh bool) (any, error)
	ListSessions        func(ctx context.Context, status, query string, limit int) (any, error)
	GetSessionSummary   func(ctx context.Context, sessionID, environmentID string) (any, error)
	SearchConversations func(ctx context.Context, query string, limit int) (any, error)
	ListTasks           func(ctx context.Context, query, status, projectID string) (any, error)
	GetTask             func(ctx context.Context, taskID string) (any, error)
	ListIssues          func(ctx context.Context, query string, limit int) (any, error)
}

func ValidateProvider(p string) (string, error) {
	p = strings.ToLower(strings.TrimSpace(p))
	switch p {
	case "", model.ProviderCodex:
		return model.ProviderCodex, nil
	case model.ProviderAgy:
		return model.ProviderAgy, nil
	case model.ProviderCursor:
		return model.ProviderCursor, nil
	case model.ProviderOpenCode:
		return model.ProviderOpenCode, nil
	case model.ProviderPi:
		return model.ProviderPi, nil
	default:
		return "", errors.New("不支持的助手引擎，请选择 Codex、Antigravity、Cursor、OpenCode 或 Pi")
	}
}

func NormalizeCategory(category string) string {
	switch strings.ToLower(strings.TrimSpace(category)) {
	case CategoryPreference, CategoryGoal, CategoryWorkflow, CategoryFact, CategoryProjectNote:
		return strings.ToLower(strings.TrimSpace(category))
	default:
		return CategoryFact
	}
}
