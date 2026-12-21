package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/model"
)

// Model inputs deliberately exclude host-owned status, grant, retry and
// receipt fields. A reviewer can provide findings but never a new plan.
type planInput struct {
	Title      string      `json:"title"`
	AutoRepair bool        `json:"auto_repair,omitempty"`
	Steps      []stepInput `json:"steps"`
}
type stepInput struct {
	ID          string   `json:"id"`
	Stage       string   `json:"stage"`
	Title       string   `json:"title"`
	Agent       string   `json:"agent,omitempty"`
	Project     string   `json:"project_id,omitempty"`
	Environment string   `json:"environment_id,omitempty"`
	Worktree    string   `json:"worktree_id,omitempty"`
	Instruction string   `json:"instruction"`
	Acceptance  string   `json:"acceptance,omitempty"`
	Delegation  string   `json:"delegation_id,omitempty"`
	Reference   string   `json:"reference_id,omitempty"`
	Depends     []string `json:"depends_on,omitempty"`
	Isolate     bool     `json:"isolate,omitempty"`
}
type controlInput struct {
	operation string
	Group     string `json:"group_id"`
	Step      string `json:"step_id,omitempty"`
	Action    string `json:"action"`
}

type groupStep struct {
	stepInput
	Status   string
	Attempt  int
	Error    string
	Cancel   bool
	Dispatch *assistant.DispatchState
	History  []assistant.DispatchState
	Repair   string
	Expected string
}
type agentGroup struct {
	Controls                       map[string]bool
	Record                         assistant.GroupRecord `json:"-"`
	Title                          string
	Steps                          []*groupStep
	AutoRepair, Repaired, Canceled bool
}
type groupStepView struct {
	ID       string                   `json:"id"`
	Stage    string                   `json:"stage"`
	Title    string                   `json:"title"`
	Agent    string                   `json:"agent"`
	Attempt  int                      `json:"attempt"`
	Status   string                   `json:"status"`
	Error    string                   `json:"error,omitempty"`
	Depends  []string                 `json:"depends_on,omitempty"`
	Dispatch *assistant.DispatchState `json:"dispatch,omitempty"`
}
type groupView struct {
	ID      string          `json:"id"`
	Title   string          `json:"title"`
	Status  string          `json:"status"`
	Summary string          `json:"summary"`
	Steps   []groupStepView `json:"steps"`
}

var stepName = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,48}$`)
var wantsIsolation = regexp.MustCompile(`(?i)(隔离|独立工作树|新建工作树|\bworktree\b|\bisolat(e|ed|ion)\b)`)
var wantsRepair = regexp.MustCompile(`(?i)返修|自动修|有问题.*(改|修)|失败.*(改|修)|继续改|fix (any )?(issues|findings)|auto.?repair`)

func explicitEdit(text string) bool {
	if regexp.MustCompile(`(?i)不(要|许|能|可|用|必|需要)|禁止|请勿|别改|do not|don't|never|^\s*(只读|read.only)`).MatchString(text) {
		return false
	}
	for _, part := range strings.FieldsFunc(text, func(r rune) bool { return strings.ContainsRune("，。！,;；\n", r) }) {
		if editRequest.MatchString(strings.TrimSpace(part)) && !nonEdit.MatchString(part) {
			return true
		}
	}
	return false
}

func validatePlan(in planInput, src assistant.DispatchSource) error {
	if len(in.Steps) < 1 || len(in.Steps) > 8 || len(in.Title) > 512 || strings.TrimSpace(in.Title) == "" {
		return errors.New("计划需要标题和 1 至 8 个步骤")
	}
	graph := map[string][]string{}
	for _, v := range in.Steps {
		if _, ok := graph[v.ID]; ok || !stepName.MatchString(v.ID) || strings.TrimSpace(v.Instruction) == "" || len(v.Instruction) > 12000 || len(v.Title) > 512 || len(v.Acceptance) > 2000 {
			return errors.New("invalid or duplicate step")
		}
		graph[v.ID] = v.Depends
		switch v.Stage {
		case "edit":
			if src.ID != 0 && !explicitEdit(src.Text) {
				return errors.New("PERMISSION_DENIED: 请明确要求修改")
			}
		case "investigate", "verify", "review":
			if v.Stage == "review" && v.Delegation != "" {
				return errors.New("审查必须使用独立只读对话")
			}
		default:
			return errors.New("invalid step stage")
		}
		if v.Isolate && (v.Stage != "edit" || v.Delegation != "" || src.ID != 0 && !isolationRequested(src.Text)) {
			return errors.New("请明确要求新建隔离工作树，且不要复用原对话")
		}
	}
	if in.AutoRepair && src.ID != 0 && !wantsRepair.MatchString(src.Text) {
		return errors.New("未授权自动返修")
	}
	visited := map[string]int{}
	var visit func(string) error
	visit = func(id string) error {
		deps, ok := graph[id]
		if !ok || visited[id] == 1 {
			return errors.New("missing or cyclic step dependency")
		}
		if visited[id] == 2 {
			return nil
		}
		visited[id] = 1
		for _, dep := range deps {
			if err := visit(dep); err != nil {
				return err
			}
		}
		visited[id] = 2
		return nil
	}
	for id := range graph {
		if err := visit(id); err != nil {
			return err
		}
	}
	return nil
}
func isolationRequested(text string) bool {
	return wantsIsolation.MatchString(text) && !regexp.MustCompile(`(?i)不要|无需|禁止|别建|do not|without`).MatchString(text)
}
func (g *agentGroup) step(id string) *groupStep {
	for _, v := range g.Steps {
		if v.ID == id {
			return v
		}
	}
	return nil
}
func (g *agentGroup) view() groupView {
	out := groupView{ID: g.Record.ID, Title: g.Title, Status: "completed"}
	completed, waiting := 0, 0
	var issues []string
	for _, v := range g.Steps {
		status, agent := v.Status, v.Agent
		if v.Dispatch != nil {
			if v.Dispatch.Status == "queued" && activeStep(v) {
				status = "queued"
			}
			agent = v.Dispatch.Provider
		}
		out.Steps = append(out.Steps, groupStepView{v.ID, v.Stage, v.Title, agent, v.Attempt, status, v.Error, v.Depends, v.Dispatch})
		switch v.Status {
		case "completed":
			completed++
		case "queued", "starting", "running":
			out.Status = "running"
			if v.Dispatch != nil && (v.Dispatch.Status == "approval" || v.Dispatch.Status == "question") {
				waiting++
			}
		default:
			issues = append(issues, v.ID+" "+v.Error)
		}
	}
	if out.Status != "running" {
		switch {
		case g.Canceled:
			out.Status = "stopped"
		case len(issues) > 0 && completed > 0:
			out.Status = "partial"
		case len(issues) > 0:
			out.Status = "blocked"
		}
	}
	out.Summary = fmt.Sprintf("已完成 %d/%d", completed, len(g.Steps))
	if waiting > 0 {
		out.Summary += fmt.Sprintf(" · %d 项待处理", waiting)
	}
	if len(issues) > 0 {
		out.Summary += " · " + strings.Join(issues, " · ")
	}
	if g.Repaired {
		out.Summary += " · 已使用一次返修"
	}
	if out.Status == "completed" {
		out.Summary += " · 待人工验收"
	}
	return out
}
func (s *delegationService) persist(g *agentGroup) error {
	raw, err := json.Marshal(g)
	if err != nil {
		return err
	}
	g.Record.State = raw
	v := g.view()
	return s.bot.SaveGroup(s.ctx, &g.Record, g.Title, v.Status == "running", v)
}
func decodeGroup(row assistant.GroupRecord) (*agentGroup, error) {
	g := &agentGroup{Record: row}
	err := json.Unmarshal(row.State, g)
	return g, err
}

func (s *delegationService) groupTool(ctx context.Context, src assistant.DispatchSource, manual, tool string, raw json.RawMessage) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if tool == "agent_control" {
		var input controlInput
		if err := dec.Decode(&input); err != nil {
			return nil, err
		}
		if src.ID != 0 {
			input.operation = fmt.Sprintf("bot/%d/%s/%s", src.ID, input.Action, input.Step)
		} else if manual != "" && len(manual) <= 128 {
			input.operation = "manual/" + manual
		} else {
			return nil, errors.New("request_id required")
		}
		return s.control(ctx, src, input)
	}
	var in planInput
	if err := dec.Decode(&in); err != nil {
		return nil, err
	}
	if err := validatePlan(in, src); err != nil {
		return nil, err
	}
	key := fmt.Sprintf("bot/%d", src.ID)
	if src.ID == 0 {
		if manual == "" || len(manual) > 128 {
			return nil, errors.New("request_id required")
		}
		key = "manual/" + manual
		src.Text = in.Title
	}
	g := &agentGroup{Record: assistant.GroupRecord{ID: model.NewID(), Operation: key, Origin: src}, Title: in.Title, AutoRepair: in.AutoRepair}
	if rows, err := s.bot.Groups(ctx, src.Topic, "", key); err != nil {
		return nil, err
	} else if len(rows) > 0 {
		existing, err := decodeGroup(rows[0])
		if err != nil {
			return nil, err
		}
		return s.visibleGroup(ctx, existing)
	}
	for _, v := range in.Steps {
		if v.Title == "" {
			v.Title = v.ID
		}
		if v.Delegation != "" {
			d, err := s.prior(ctx, src, v.Delegation)
			if err != nil {
				return nil, err
			}
			if src.ID != 0 && !d.Linked {
				candidates, err := s.bot.Dispatches(ctx, src.Topic, "", 0, "")
				if err != nil {
					return nil, err
				}
				if !unambiguousFollowup(candidates, v.Delegation, src.Text) {
					return nil, errors.New("TARGET_AMBIGUOUS: 请指定原对话")
				}
			}
			if v.Agent != "" && v.Agent != d.Provider || v.Project != "" && v.Project != d.ProjectID || v.Worktree != "" && v.Worktree != d.WorktreeID || v.Environment != "" && v.Environment != d.EnvironmentID {
				return nil, errors.New("委派引用与目标冲突")
			}
			v.Project, v.Environment, v.Worktree, v.Agent = d.ProjectID, d.EnvironmentID, d.WorktreeID, d.Provider
		} else if v.Project == "" || v.Environment == "" || v.Worktree == "" {
			if len(v.Depends) == 0 {
				target := delegationInput{Project: v.Project, Environment: v.Environment, Worktree: v.Worktree, Agent: v.Agent, ReferenceID: v.Reference, Instruction: v.Instruction, Title: v.Title}
				if err := s.resolveTarget(ctx, src, &target); err != nil {
					return nil, err
				}
				v.Project, v.Environment, v.Worktree = target.Project, target.Environment, target.Worktree
			}
		}
		g.Steps = append(g.Steps, &groupStep{stepInput: v, Status: "queued", Attempt: 1})
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx.Err() != nil {
		return nil, s.ctx.Err()
	}
	rows, err := s.bot.Groups(ctx, src.Topic, "", key)
	if err != nil {
		return nil, err
	}
	if len(rows) > 0 {
		existing, err := decodeGroup(rows[0])
		if err != nil {
			return nil, err
		}
		return s.visibleGroup(ctx, existing)
	}
	if err = s.persist(g); err != nil {
		return nil, err
	}
	s.groups[g.Record.ID] = g
	s.advance(g)
	return g.view(), nil
}

func (s *delegationService) visibleGroup(ctx context.Context, g *agentGroup) (groupView, error) {
	v := g.view()
	for _, step := range v.Steps {
		if step.Dispatch != nil {
			if err := s.authorizeRead(ctx, *step.Dispatch); err != nil {
				return groupView{}, err
			}
		}
	}
	return v, nil
}
func (g *agentGroup) depends(v *groupStep, id string) bool {
	if slices.Contains(v.Depends, id) {
		return true
	}
	for _, key := range v.Depends {
		if g.depends(g.step(key), id) {
			return true
		}
	}
	return false
}
