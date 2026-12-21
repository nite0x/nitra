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
	"time"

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
	s := &delegationService{ctx: ctx, cancel: cancel, bot: a.Assistant, runtime: a, target: a.delegationTarget}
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
		s.launch(r, "")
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
	case "project_list", "list_projects":
		out, err = a.Assistant.Deps.ListProjects(r.Context(), "")
	case "agent_list", "agent_delegate", "agent_continue":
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
	var in delegationInput
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		return nil, err
	}
	if len(in.Attachments) > 0 {
		return nil, errors.New("ATTACHMENT_UNSUPPORTED: 请在目标对话中添加附件")
	}
	if tool == "agent_list" {
		return s.runtime.DelegationAgents(ctx, in.Environment)
	}
	src, err := s.bot.DispatchOrigin(ctx, reply)
	if err != nil {
		return nil, err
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
			return rows[0].State, nil
		}
		states := make([]assistant.DispatchState, 0, len(rows))
		for _, r := range rows {
			states = append(states, r.State)
		}
		return map[string]any{"delegations": states}, nil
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
		src.Text = in.Instruction
	}
	if previous, err := s.bot.Dispatches(ctx, src.Topic, "", 0, key); err != nil {
		return nil, err
	} else if len(previous) > 0 {
		return previous[0].State, nil
	}
	d := assistant.DispatchState{DelegationID: model.NewID(), Round: 1, ProjectID: in.Project, EnvironmentID: in.Environment, WorktreeID: in.Worktree, Provider: in.Agent, Title: in.Title}
	if tool == "agent_continue" {
		rows, err := s.bot.Dispatches(ctx, src.Topic, in.ID, 0, "")
		if err != nil {
			return nil, err
		}
		if len(rows) == 0 {
			return nil, errors.New("SESSION_MISSING")
		}
		d = rows[0].State
		if !rows[0].Done || d.Status == "unknown" {
			return nil, errors.New("TARGET_BUSY: 请先核对当前运行")
		}
		if d.SessionID == "" {
			return nil, errors.New("SESSION_MISSING")
		}
		if reply != 0 {
			candidates, err := s.bot.Dispatches(ctx, src.Topic, "", 0, "")
			if err != nil {
				return nil, err
			}
			if !unambiguousFollowup(candidates, in.ID, src.Text) {
				return nil, errors.New("TARGET_AMBIGUOUS: 请从对应的运行卡片继续")
			}
		}
		d.Round++
		d.PreviousMode = d.Mode
		d.RunID, d.Summary, d.TurnID = "", "", ""
		d.StartedAt = 0
	}
	if in.Mode == "" && d.PreviousMode != "" && (src.Text == "继续" || strings.EqualFold(src.Text, "continue")) {
		in.Mode = d.PreviousMode
	}
	if in.Mode == "" {
		in.Mode = "investigate"
	}
	if in.Mode != "investigate" && in.Mode != "edit" {
		return nil, errors.New("invalid delegation mode")
	}
	sameScope := d.PreviousMode == "edit" && (src.Text == "继续" || strings.EqualFold(src.Text, "continue"))
	if in.Mode == "edit" && reply != 0 && !sameScope && (!editRequest.MatchString(src.Text) || nonEdit.MatchString(src.Text)) {
		return nil, errors.New("PERMISSION_DENIED: 请明确要求修复或通过卡片选择编辑模式")
	}
	d.Mode, d.Status = in.Mode, "starting"
	if err = s.runtime.ResolveDelegation(ctx, &d, in.Mode); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx.Err() != nil {
		return nil, s.ctx.Err()
	}
	r, err := s.bot.ReserveDispatch(ctx, src, key, d)
	if err != nil {
		if rows, e := s.bot.Dispatches(ctx, src.Topic, "", 0, key); e == nil && len(rows) > 0 {
			return rows[0].State, nil
		}
		return nil, err
	}
	s.launch(r, in.Instruction)
	return d, nil
}

func (s *delegationService) launch(r assistant.DispatchRound, instruction string) {
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		if instruction != "" {
			ctx, cancel := context.WithTimeout(s.ctx, 2*time.Minute)
			d := &r.State
			var err error
			if d.Round == 1 {
				d.SessionID, err = s.runtime.CreateDelegation(ctx, *d, instruction, d.Mode, r.Request)
			} else {
				_, err = s.runtime.StartDelegation(ctx, *d, instruction, d.Mode, r.Request)
			}
			cancel()
			if err != nil {
				s.reconcile(r, err)
				return
			}
			s.follow(r)
		} else {
			s.reconcile(r, nil)
		}
	}()
}
