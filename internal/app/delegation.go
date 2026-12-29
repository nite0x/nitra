package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/session"
)

type delegationRuntime interface {
	DelegationAgents(context.Context, string) (any, error)
	ResolveDelegation(context.Context, *assistant.DispatchState, string) error
	CreateDelegation(context.Context, assistant.DispatchState, string, string, string) (string, error)
	StartDelegation(context.Context, assistant.DispatchState, string, string, string) (session.ChatState, error)
}

type delegationService struct {
	summaries sync.Map
	planning  sync.Mutex
	groups    map[string]*agentGroup
	leases    map[string]assistant.DispatchState
	changed   chan struct{}

	bot     *assistant.Service
	runtime delegationRuntime
	target  func(string) (*App, error)
	observe func(context.Context, assistant.DispatchRound, func(session.ChatState) error) error
	ctx     context.Context
	cancel  context.CancelFunc
	mu      sync.Mutex
	wg      sync.WaitGroup
}

func (a *App) setupDelegations() error {
	ctx, cancel := context.WithCancel(context.Background())
	s := &delegationService{groups: map[string]*agentGroup{}, leases: map[string]assistant.DispatchState{}, changed: make(chan struct{}), ctx: ctx, cancel: cancel, bot: a.Assistant, runtime: a, target: a.delegationTarget}
	a.delegations = s
	s.observe = func(ctx context.Context, r assistant.DispatchRound, emit func(session.ChatState) error) error {
		target, err := s.target(r.State.EnvironmentID)
		if err != nil {
			return err
		}
		return target.Sessions.ObserveTaskTurn(ctx, r.State.SessionID, r.Request, emit)
	}
	pending, err := s.bot.Dispatches(ctx, -1, "", 0, "")
	if err != nil {
		return err
	}
	for _, r := range pending {
		s.reconcile(r, nil)
	}
	return nil
}

func (s *delegationService) close() {
	s.mu.Lock()
	s.cancel()
	s.mu.Unlock()
	s.wg.Wait()
}

type delegationInput struct {
	ProjectReason, AgentReason string `json:"-"`
	ProposalID                 string `json:"proposal_id,omitempty"`
	ReferenceID                string `json:"reference_id,omitempty"`
	Isolate                    bool   `json:"isolate,omitempty"`
	Acceptance                 string `json:"acceptance,omitempty"`

	Agent       string   `json:"agent"`
	Project     string   `json:"project_id"`
	Environment string   `json:"environment_id"`
	Worktree    string   `json:"worktree_id"`
	Title       string   `json:"title"`
	Instruction string   `json:"instruction"`
	Mode        string   `json:"mode"`
	ID          string   `json:"delegation_id"`
	Round       int      `json:"round"`
	Attachments []string `json:"attachment_ids"`
}

func (a *App) manualDelegation(w http.ResponseWriter, r *http.Request) {
	var req struct {
		assistant.ToolRequest
		RequestID string `json:"request_id"`
	}
	if !httpx.DecodeLimit(w, r, &req, 64<<10) {
		return
	}
	var out any
	var err error
	switch req.Tool {
	case "dispatch_choice":
		out, err = a.delegations.dispatchChoice(r.Context(), req.Input)
	case "list_sessions":
		out, err = a.Assistant.Deps.ListSessions(r.Context(), "", "", 100)
	case "agent_runs":
		out, err = a.assistantAccessTool(r.Context(), 0, req.Tool, req.Input)
	case "project_list", "list_projects":
		out, err = a.Assistant.Deps.ListProjects(r.Context(), "")
	case "agent_list", "agent_delegate", "agent_continue", "agent_plan", "agent_control", "agent_status", "agent_result":
		out, err = a.delegations.call(r.Context(), 0, req.RequestID, req.Tool, req.Input)
	default:
		err = errors.New("unknown delegation action")
	}
	if err != nil {
		httpx.WriteError(w, 400, err.Error())
		return
	}
	httpx.WriteJSON(w, 200, out)
}

// Fail closed on analysis, ambiguous or negated requests. The model's
// generated instruction can never supply the user's edit authorization.
var editRequest = regexp.MustCompile(`(?i)(^|[，,。！!]|让|请|帮我|给我)\s*(请|帮我|直接|继续|please\s+)?\s*([a-z0-9_-]+\b)?\s*(修复|修一下|改一下|修改|实现|fix\b|edit\b|implement\b|modify\b)`)
var nonEdit = regexp.MustCompile(`(?i)请勿|禁止|不要|别|不许|不允许|不需要|无需|不必|不用|只读|看一下|排查|分析|建议|方案|如何|怎么|是否|能否|[?？]|\b(no|not|never|avoid|investigate|review|analyze|how|without|read.only)\b|n't`)

// A bare follow-up is safe only when exactly one linked conversation
// matches. Explicit card actions already identify the target.
func unambiguousFollowup(rows []assistant.DispatchRound, id, text string) bool {
	text = strings.ToLower(text)
	seen := map[string]bool{}
	matches := map[string]bool{}
	for _, r := range rows {
		d := r.State
		if d.SessionID == "" || seen[d.DelegationID] {
			continue
		}
		if strings.Contains(text, strings.ToLower(d.DelegationID)) || strings.Contains(text, strings.ToLower(d.SessionID)) {
			return d.DelegationID == id
		}
		seen[d.DelegationID] = true
		for _, name := range []string{d.DelegationID, d.SessionID, d.Title, d.ProjectName, d.Provider, d.Directory} {
			if name != "" && strings.Contains(text, strings.ToLower(name)) {
				matches[d.DelegationID] = true
			}
		}
	}
	return len(seen) == 1 && seen[id] || len(matches) == 1 && matches[id]
}

func (s *delegationService) call(ctx context.Context, reply int64, manual, tool string, raw json.RawMessage) (any, error) {
	src, err := s.bot.DispatchOrigin(ctx, reply)
	if err != nil {
		return nil, err
	}
	ctx = assistant.WithSource(ctx, src.ID)
	switch tool {
	case "agent_plan", "agent_control":
		return s.groupTool(ctx, src, manual, tool, raw)
	case "project_preference":
		return s.projectPreference(ctx, src, raw)
	}
	var in delegationInput
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		return nil, err
	}
	if in.ProposalID != "" {
		if reply != 0 {
			return nil, errors.New("请选择对应卡片")
		}
		src, err = s.acceptProposal(ctx, src, in.ProposalID)
		if err != nil {
			return nil, err
		}
		ctx = assistant.WithSource(ctx, src.ID)
	}
	if len(in.Attachments) > 0 && reply != 0 {
		return nil, errors.New("请在手动委派中选择附件")
	}
	if tool == "agent_list" {
		return s.runtime.DelegationAgents(ctx, in.Environment)
	}
	switch tool {
	case "agent_status", "agent_result":
		if in.Round < 0 || tool == "agent_result" && in.ID == "" {
			return nil, errors.New("invalid delegation reference")
		}
		rows, err := s.bot.Dispatches(ctx, src.Topic, in.ID, in.Round, "")
		if err != nil {
			return nil, err
		}
		if in.ID != "" && len(rows) == 0 {
			return nil, errors.New("SESSION_MISSING")
		}
		if tool == "agent_result" {
			if err := s.authorizeRead(ctx, rows[0].State); err != nil {
				return nil, err
			}
			return rows[0].State, nil
		}
		states := make([]assistant.DispatchState, 0, min(24, len(rows)))
		for _, r := range rows {
			if s.authorizeRead(ctx, r.State) == nil {
				states = append(states, compactStatus(r.State))
				if len(states) == 24 {
					break
				}
			}
		}
		groups, err := s.groupViews(ctx, src.Topic)
		if err != nil {
			return nil, err
		}
		return map[string]any{"delegations": states, "groups": groups}, nil
	case "agent_delegate", "agent_continue":
	default:
		return nil, errors.New("unknown delegation action")
	}
	if strings.TrimSpace(in.Instruction) == "" || len(in.Instruction) > 60000 || len(in.Title) > 512 {
		return nil, errors.New("invalid delegation instruction or title")
	}
	if tool == "agent_continue" && in.ID == "" {
		return nil, errors.New("SESSION_MISSING")
	}
	key := fmt.Sprintf("%d/continue/%s", src.ID, in.ID)
	if tool == "agent_delegate" {
		if err := s.resolveTarget(ctx, src, &in); err != nil {
			return nil, err
		}
		if in.Agent == "" {
			in.Agent = s.chooseAgent(ctx, assistant.DispatchState{EnvironmentID: in.Environment, ProjectID: in.Project})
		}
		if in.ID != "" || in.Agent == "" || in.Project == "" || in.Environment == "" || in.Worktree == "" {
			return nil, errors.New("PROJECT_AMBIGUOUS: 请选择项目、环境、工作树和引擎")
		}
		key = fmt.Sprintf("%d/new/%q/%q/%q/%q", src.ID, in.Environment, in.Project, in.Worktree, in.Agent)
	}
	if reply == 0 {
		if manual == "" || len(manual) > 128 {
			return nil, errors.New("request_id required")
		}
		key = "manual/" + manual
		if in.ProposalID != "" {
			key = "proposal/" + in.ProposalID
		} else {
			src.Text = in.Instruction
		}
	}
	if previous, err := s.bot.Dispatches(ctx, src.Topic, "", 0, key); err != nil {
		return nil, err
	} else if len(previous) > 0 {
		return previous[0].State, s.authorizeRead(ctx, previous[0].State)
	}
	d := assistant.DispatchState{DelegationID: model.NewID(), Round: 1, ProjectID: in.Project, EnvironmentID: in.Environment, WorktreeID: in.Worktree, Provider: in.Agent, Title: in.Title}
	if tool == "agent_continue" {
		d, err = s.prior(ctx, src, in.ID)
		if err != nil {
			return nil, err
		}
		if reply != 0 && !d.Linked {
			candidates, err := s.bot.Dispatches(ctx, src.Topic, "", 0, "")
			if err != nil {
				return nil, err
			}
			if !unambiguousFollowup(candidates, in.ID, src.Text) {
				s.offerTarget(ctx, src, in)
				return nil, errors.New("TARGET_AMBIGUOUS: 请从对应的运行卡片继续")
			}
		}
		d = nextDispatch(d)
	}
	if in.Mode == "" && d.Round > 1 && d.PreviousMode != "" && (src.Text == "继续" || strings.EqualFold(src.Text, "continue")) {
		in.Mode = d.PreviousMode
	}
	if in.Mode == "" {
		in.Mode = "investigate"
	}
	if in.Mode != "investigate" && in.Mode != "edit" {
		return nil, errors.New("invalid delegation mode")
	}
	sameScope := d.Round > 1 && d.PreviousMode == "edit" && (src.Text == "继续" || strings.EqualFold(src.Text, "continue"))
	if in.Mode == "edit" && reply != 0 && !sameScope && !explicitEdit(src.Text) {
		return nil, errors.New("PERMISSION_DENIED: 请明确要求修复或通过卡片选择编辑模式")
	}
	d.Mode, d.Status, d.Acceptance, d.Isolate, d.Stage = in.Mode, "starting", in.Acceptance, in.Isolate, in.Mode
	if in.Isolate && (d.Mode != "edit" || d.SessionID != "" || reply != 0 && !isolationRequested(src.Text)) {
		return nil, errors.New("请明确要求新建隔离工作树")
	}
	if len(in.Attachments) > 0 {
		encoded, _ := json.Marshal(in.Attachments)
		d.Attachments = string(encoded)
	}
	if err = s.authorize(ctx, src, d); err != nil {
		return nil, err
	}
	if in.ReferenceID != "" {
		ref, err := s.reference(ctx, src, in.ReferenceID)
		if err != nil {
			return nil, err
		}
		if ref.ProjectID != d.ProjectID || ref.EnvironmentID != d.EnvironmentID {
			return nil, errors.New("引用与目标项目冲突")
		}
		in.Instruction += referenceData(ref)
	}

	if err = s.resolveAgent(ctx, &d, in.Mode); err != nil {
		return nil, err
	}
	return s.admitDispatch(ctx, src, key, d, in.Instruction, in.ProposalID)
}

func (s *delegationService) admitDispatch(ctx context.Context, src assistant.DispatchSource, key string, d assistant.DispatchState, instruction, proposal string) (any, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx.Err() != nil {
		return nil, s.ctx.Err()
	}
	r, err := s.bot.ReserveDispatch(ctx, src, key, d)
	if err != nil {
		if rows, e := s.bot.Dispatches(ctx, src.Topic, "", 0, key); e == nil && len(rows) > 0 {
			return rows[0].State, s.authorizeRead(ctx, rows[0].State)
		}
		return nil, err
	}
	if proposal != "" {
		s.resolveProposal(ctx, src, proposal)
	}
	s.wg.Go(func() { s.executeRound(src, r, instruction, "") })
	return d, nil
}

// Status is a discovery tool. Full command evidence stays on the card and
// is returned on demand by agent_result.
func compactStatus(d assistant.DispatchState) assistant.DispatchState {
	d.Summary = clipContext(d.Summary, 480)
	d.References, d.Evidence, d.Acceptance, d.Baseline = "", "", "", ""
	return d
}
