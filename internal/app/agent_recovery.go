package app

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"github.com/nite0x/nitra/internal/assistant"
)

func (s *delegationService) groupViews(ctx context.Context, topic int64) ([]groupView, error) {
	rows, err := s.bot.Groups(ctx, topic, "", "")
	if err != nil {
		return nil, err
	}
	out := []groupView{}
	for _, row := range rows {
		g, e := decodeGroup(row)
		if e != nil {
			return nil, e
		}
		if v, e := s.visibleGroup(ctx, g); e == nil {
			for i, step := range v.Steps {
				if step.Dispatch != nil {
					d := compactStatus(*step.Dispatch)
					v.Steps[i].Dispatch = &d
				}
			}
			out = append(out, v)
		}
		if len(out) == 12 {
			break
		}
	}
	return out, nil
}
func activeStep(v *groupStep) bool { return v.Status == "starting" || v.Status == "running" }
func resetStep(v *groupStep) {
	if d := v.Dispatch; d != nil {
		v.History = append(v.History, *d)
		if d.Isolate && d.WorktreeID != "" && d.Baseline != "" {
			v.Isolate = false
			v.Worktree = d.WorktreeID
		}
	}
	v.Attempt++
	v.Status = "queued"
	v.Error = ""
	v.Cancel = false
	v.Dispatch = nil
}
func (g *agentGroup) repair(v *groupStep, findings string) {
	if g.Repaired || !g.AutoRepair || g.Canceled || v.Cancel || findings == "" {
		return
	}
	var origin *groupStep
	for _, u := range g.Steps {
		if u.Stage == "edit" && g.depends(v, u.ID) {
			if origin != nil {
				return
			}
			origin = u
		}
	}
	if origin == nil || origin.Dispatch == nil {
		return
	}
	d := origin.Dispatch
	if d.EndVersion == "" || d.EndVersion != v.Dispatch.EndVersion || d.Directory != v.Dispatch.Directory || d.EnvironmentID != v.Dispatch.EnvironmentID || d.ProjectID != v.Dispatch.ProjectID || d.SessionID == "" {
		return
	}
	for _, u := range g.Steps {
		if g.depends(u, origin.ID) && (activeStep(u) || u.Cancel || u.Status == "unknown") {
			return
		}
	}
	g.Repaired = true
	origin.Delegation = d.DelegationID
	origin.Isolate = false
	origin.Expected = d.EndVersion
	origin.Repair = dispatchSummary(findings)
	for _, u := range g.Steps {
		if u == origin || g.depends(u, origin.ID) {
			resetStep(u)
		}
	}
}
func (g *agentGroup) result(v *groupStep, d assistant.DispatchState) {
	v.Dispatch = &d
	v.Status = d.Status
	if v.Cancel || g.Canceled {
		if d.Status != "unknown" {
			v.Status = "stopped"
		}
		return
	}
	if d.Status != "completed" {
		v.Error = d.Summary
		return
	}
	if v.Repair != "" && d.EndVersion == d.Baseline {
		v.Status = "review_required"
		v.Error = "返修未产生变化"
		return
	}
	if v.Stage != "verify" && v.Stage != "review" {
		return
	}
	if d.Baseline == "" || d.EndVersion != d.Baseline {
		v.Status = "review_required"
		v.Error = "无法确认工作区版本"
		return
	}
	if v.Stage == "verify" {
		if d.Verification != "passed" {
			v.Status = "verification_failed"
			v.Error = "测试失败"
			switch d.Verification {
			case "unavailable":
				v.Error = "验证环境不可用"
			case "not_run", "":
				v.Error = "未发现可核实的验证命令"
			}
			if d.Verification == "failed" {
				g.repair(v, d.Evidence)
			}
		}
		return
	}
	lines := strings.Split(strings.TrimSpace(d.Summary), "\n")
	last := strings.Trim(strings.TrimSpace(lines[len(lines)-1]), "*`")
	if last != "NITRA_REVIEW: PASS" || d.Verification == "failed" {
		v.Status = "review_required"
		v.Error = "需要人工审查"
		if findings, ok := strings.CutPrefix(last, "NITRA_REVIEW: FIX "); ok {
			g.repair(v, findings)
		}
	}
}
func (s *delegationService) groupEvent(r assistant.DispatchRound, done bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := r.State
	g := s.groups[d.GroupID]
	if g == nil || s.ctx.Err() != nil {
		return
	}
	v := g.step(d.StepID)
	if v == nil || !activeStep(v) || v.Dispatch == nil || v.Dispatch.DelegationID != d.DelegationID || v.Dispatch.Round != d.Round {
		return
	}
	if done {
		g.result(v, d)
	} else {
		v.Dispatch = &d
	}
	s.advance(g)
}
func (s *delegationService) restoreGroups() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.bot.Groups(s.ctx, -1, "", "")
	if err != nil {
		return err
	}
	for _, row := range rows {
		g, err := decodeGroup(row)
		if err != nil {
			return err
		}
		for _, v := range g.Steps {
			if !activeStep(v) {
				continue
			}
			rounds, err := s.bot.Dispatches(s.ctx, row.Origin.Topic, "", 0, operation(g, v))
			if err != nil {
				return err
			}
			switch {
			case len(rounds) == 0 && v.Status == "starting":
				v.Dispatch = nil
				v.Status = "queued"
			case len(rounds) == 1 && rounds[0].Done:
				g.result(v, rounds[0].State)
			default:
				v.Status = "unknown"
				v.Error = "启动结果待确认"
			}
		}
		s.advance(g)
	}
	return nil
}

func (s *delegationService) control(ctx context.Context, src assistant.DispatchSource, in controlInput) (any, error) {
	if src.ID != 0 {
		head := dispatchOpening(src.Text)
		if negativeIntent.MatchString(head) || discussion.MatchString(head) || in.Action == "stop" && !stopIntent.MatchString(head) || in.Action != "stop" && !regexp.MustCompile("(?i)重试|重跑|继续|再试|retry|resume").MatchString(head) {
			return nil, errors.New("请明确指定计划操作")
		}
		p, err := s.bot.Access(ctx)
		if err != nil || !p.Delegate {
			return nil, errBotScope
		}
	}
	if in.Group == "" {
		return nil, errors.New("group_id required")
	}
	s.mu.Lock()
	view, stops, err := s.updateGroup(ctx, src, in)
	s.mu.Unlock()
	for _, d := range stops {
		err = errors.Join(err, s.stopRun(d))
	}
	return view, err
}
func (s *delegationService) updateGroup(ctx context.Context, src assistant.DispatchSource, in controlInput) (groupView, []assistant.DispatchState, error) {
	var empty groupView
	rows, err := s.bot.Groups(ctx, src.Topic, in.Group, "")
	if err != nil {
		return empty, nil, err
	}
	if len(rows) != 1 {
		return empty, nil, errors.New("计划不存在")
	}
	g, err := decodeGroup(rows[0])
	if err != nil {
		return empty, nil, err
	}
	if _, err = s.visibleGroup(ctx, g); err != nil && !(src.ID == 0 && in.Action == "stop") {
		return empty, nil, err
	}
	if in.Step != "" && g.step(in.Step) == nil {
		return empty, nil, errors.New("步骤不存在")
	}
	if in.operation != "" {
		if g.Controls[in.operation] {
			return g.view(), nil, nil
		}
		if g.Controls == nil {
			g.Controls = map[string]bool{}
		}
		g.Controls[in.operation] = true
	}
	var stops []assistant.DispatchState
	switch in.Action {
	case "stop":
		if g.view().Status != "running" {
			return g.view(), nil, nil
		}
		if in.Step == "" {
			g.Canceled = true
		}
		for _, v := range g.Steps {
			if in.Step != "" && v.ID != in.Step {
				continue
			}
			if !activeStep(v) && v.Status != "queued" {
				continue
			}
			v.Cancel = true
			if d := v.Dispatch; d != nil && d.RunID != "" && d.SessionID != "" {
				stops = append(stops, *d)
			}
		}
	case "retry", "resume":
		if in.Action == "retry" && in.Step == "" {
			return empty, nil, errors.New("请选择步骤")
		}
		if in.Step != "" && (g.step(in.Step).Status == "completed" || g.step(in.Step).Status == "queued") {
			return empty, nil, errors.New("该步骤无需重试")
		}
		for _, v := range g.Steps {
			if in.Step != "" && in.Step != v.ID && !g.depends(v, in.Step) {
				continue
			}
			if activeStep(v) || v.Status == "unknown" {
				return empty, nil, errors.New("请先确认已有运行")
			}
			if in.Step == "" && v.Status == "completed" {
				continue
			}
			if v.Stage == "edit" && src.ID != 0 && !explicitEdit(src.Text) && !strings.Contains(src.Text, "重试") {
				return empty, nil, errors.New("请明确要求重试修改")
			}
			resetStep(v)
		}
		g.Canceled = false
	default:
		return empty, nil, errors.New("invalid group action")
	}
	if err := s.persist(g); err != nil {
		return empty, nil, err
	}
	s.wake()
	s.advance(g)
	return g.view(), stops, nil
}
