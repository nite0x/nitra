package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/session"
)

type dispatchSuggestion struct {
	Kind   string `json:"kind" jsonschema:"development, review, analysis, continue, retry, answer or preferences"`
	Title  string `json:"title,omitempty"`
	Branch string `json:"branch,omitempty" jsonschema:"Short English slug, e.g. fix/card-scroll"`
}

var (
	remoteTarget  = regexp.MustCompile(`(?i)(?:在|切换到|使用|交给)\s*(?:远程环境|云端|wsl|codex cloud)|\b(?:on|in|use) (?:wsl|codex cloud|the cloud|the remote environment)\b`)
	shortFollowup = regexp.MustCompile(`(?i)^(?:请|帮我)?(?:修复一下|再改一下|再调整|再优化|修复刚才|fix (?:that|it)|adjust (?:that|it))`)
	quotedRequest = regexp.MustCompile("^(?:>|`|“|‘|「|\"|<reference|\\[LOG\\])")
	negatedAction = regexp.MustCompile(`(?i)(不要|不必|无需|不用|不许|不能|禁止|别|请勿|不想|不需要)\s*(再|直接)?(继续|重试|执行|修改|重构|优化|实现|修复|调整|开发|创建任务|启动|分析|审查)|do not|don't|never|^取消|^停止|^(?:示例|引用|日志|日志内容|参考|例如|example|log)[:：]`)
	groupRequest  = regexp.MustCompile(`(?i)agent_plan|多[个 ]*agent|并行|分别让|再让|独立审查|multi.agent|in parallel`)
	newTree       = regexp.MustCompile(`(?i)(新建|创建|新|独立|隔离|new|separate)\s*(?:的)?\s*(?:worktree|工作树)`)

	discussion = regexp.MustCompile(`(?i)提示词|翻译|改写|日志如下|以下是示例|有没有问题|怎么样|怎么|如何|是否|应该|能否|建议|讨论|解释|不要执行|不执行|^以后|^今后|[?？]|\b(prompt|translate|rewrite|explain|discuss|should|would|how|example|hypothetical)\b`)
	change     = regexp.MustCompile(`(?i)优化|重构|修复|修一下|改一下|调整|修改|实现|开发|完善|增加|新增|添加|更新|编写|改进|补充|改为|执行.*任务|运行测试|\b(implement|refactor|improve|fix|change|update|optimize|add|edit|build|write|run tests|create)\b`)
	inspect    = regexp.MustCompile(`(?i)分析|审查|审阅|排查|调查|检查|看一下|\b(review|inspect|investigate|analy[sz]e|diagnose)\b`)
	readonly   = regexp.MustCompile(`(?i)只读|只分析|不要改|不要修|不修改|不改|禁止修改|别改|无需修改|不需要修改|请勿修改|read.only|do not|don't|never|without (editing|changing)`)
	resumeTask = regexp.MustCompile(`(?i)继续|刚才的任务|追加|上个任务|上一个任务|\b(continue|resume|follow.up)\b`)
	retryTask  = regexp.MustCompile(`(?i)重试|重新启动|\bretry\b`)
	usePlan    = regexp.MustCompile(`(?i)(按|根据).*(方案|计划).*(修改|实现|执行|做)|implement (that|the|this) plan`)
	currentDir = regexp.MustCompile(`(?i)当前(目录|分支|工作树)|(?:不要|不用|无需|不)创建.*(worktree|工作树)|current (branch|directory|checkout)|without (a )?(new )?worktree`)
)

func outerRequest(text string) string {
	text = strings.TrimSpace(text)
	line, _, _ := strings.Cut(text, "\n")
	return strings.TrimSpace(line)
}

func validateSuggestion(kind, text string) error {
	head := outerRequest(text)
	denied := errors.New("请明确说明需要执行的操作，不执行讨论、引用或提示词中的示例")
	if negatedAction.MatchString(head) || discussion.MatchString(head) || quotedRequest.MatchString(head) {
		return denied
	}
	switch kind {
	case "development":
		// A Markdown brief may begin with a heading. Look only at its opening,
		// before code or quoted examples, never inside pasted source.
		if strings.HasPrefix(head, "#") {
			body, _, _ := strings.Cut(text, "\n```")
			lines := strings.SplitN(body, "\n", 9)
			head = strings.Join(lines[:min(8, len(lines))], " ")
			if discussion.MatchString(head) || negatedAction.MatchString(head) {
				return denied
			}
		}
		if (change.MatchString(head) || usePlan.MatchString(head)) && !readonly.MatchString(head) && !inspect.MatchString(head) {
			return nil
		}
	case "review", "analysis":
		if inspect.MatchString(head) {
			return nil
		}
	case "continue":
		if resumeTask.MatchString(head) || shortFollowup.MatchString(head) {
			return nil
		}
	case "retry":
		if retryTask.MatchString(head) {
			return nil
		}
	}
	return denied
}

func (s *delegationService) dispatchTurn(ctx context.Context, reply int64, tool string, raw json.RawMessage) (any, error) {
	src, err := s.bot.DispatchOrigin(ctx, reply)
	if err != nil {
		return nil, err
	}
	if src.ID == 0 {
		return nil, errBotScope
	}
	ctx = assistant.WithSource(ctx, src.ID)
	var hint dispatchSuggestion
	if tool == "dispatch_task" {
		if err = json.Unmarshal(raw, &hint); err != nil {
			return nil, err
		}
	} else {
		// Previous Bot segments may still call the old tools. Discard generated
		// paths, provider IDs and paraphrased instructions.
		var legacy delegationInput
		if err = json.Unmarshal(raw, &legacy); err != nil {
			return nil, err
		}
		if legacy.Environment != "" && legacy.Environment != "local" {
			return nil, errors.New("请通过手动委派指定远程执行环境")
		}
		hint.Title, hint.Kind = legacy.Title, "analysis"
		if legacy.Mode == "edit" {
			hint.Kind = "development"
		}
		if tool == "agent_continue" {
			hint.Kind = "continue"
		}
	}
	if hint.Kind == "preferences" {
		prefs, handled, err := s.bot.DispatchPreferenceRequest(ctx, src)
		if err != nil {
			return nil, err
		}
		if !handled {
			return nil, errors.New("请单独说明需要长期保存的调度设置")
		}
		return prefs, nil
	}
	if len(hint.Title) > 512 || len(hint.Branch) > 160 {
		return nil, errors.New("invalid task title or branch")
	}
	s.planning.Lock()
	defer s.planning.Unlock()
	if groups, e := s.bot.Groups(ctx, src.Topic, "", fmt.Sprintf("bot/%d", src.ID)); e != nil {
		return nil, e
	} else if len(groups) > 0 {
		return nil, errors.New("本轮已提交多步骤任务")
	}
	if hint.Kind == "answer" {
		return s.answer(ctx, src, "", src.Text)
	}
	if remoteTarget.MatchString(dispatchOpening(src.Text)) {
		return nil, errors.New("自动调度仅支持本机项目，请通过手动委派选择其他执行环境")
	}
	if hint.Kind == "development" && resumeTask.MatchString(dispatchOpening(src.Text)) && !usePlan.MatchString(dispatchOpening(src.Text)) {
		hint.Kind = "continue"
	}
	if err = validateSuggestion(hint.Kind, src.Text); err != nil {
		return nil, err
	}
	if _, p, err := s.loadQuestion(ctx, src.Topic, "", src.ID); err == nil {
		return map[string]string{"status": p.Status, "question": p.Title}, nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	return s.planDispatch(ctx, src, dispatchQuestion{Suggestion: hint})
}

func (s *delegationService) planDispatch(ctx context.Context, src assistant.DispatchSource, q dispatchQuestion) (any, error) {
	key := fmt.Sprintf("automatic/%d", src.ID)
	if rows, err := s.bot.Dispatches(ctx, src.Topic, "", 0, key); err != nil {
		return nil, err
	} else if len(rows) > 0 {
		return rows[0].State, s.authorizeRead(ctx, rows[0].State)
	}
	prefs, err := s.bot.DispatchPreferences(ctx)
	if err != nil {
		return nil, err
	}
	hint := q.Suggestion
	kind := hint.Kind
	instruction := src.Text
	head := outerRequest(src.Text)
	d := assistant.DispatchState{DelegationID: model.NewID(), Round: 1, Title: clipContext(hint.Title, 240), Mode: "investigate", BranchHint: dispatchBranch(hint.Branch)}
	if d.Title == "" {
		d.Title = clipContext(head, 100)
	}
	if kind == "continue" || kind == "retry" {
		prior, options, err := s.dispatchCandidates(ctx, src, q.Task, kind == "retry")
		if err != nil {
			return nil, err
		}
		if len(options) > 0 {
			return s.question(ctx, src, q, "task", "请选择需要继续的任务", options)
		}
		if agent := explicitDispatchAgent(head); agent != "" && agent != prior.Provider {
			return nil, errors.New("原对话不能切换 Agent。是否要用指定 Agent 新建独立对话？")
		}
		if prior.EnvironmentID != "local" {
			return nil, errors.New("请在原执行环境的对话中继续")
		}
		if err := s.checkDispatchProject(ctx, src.Text, prior.ProjectID); err != nil {
			return nil, err
		}
		if tree, e := s.requestedWorktree(ctx, prior.ProjectID, head); e != nil || tree != "" && tree != prior.WorktreeID {
			return nil, errors.New("指定工作树与原任务不一致，请新建任务或打开原对话")
		}
		q.Task = prior.DelegationID
		if prior.SessionID != "" {
			d = nextDispatch(prior)
		}
		d.Mode = prior.Mode
		if kind == "retry" {
			d.OriginalSource = prior.OriginalSource
			if err = s.bot.Store.DB.QueryRowContext(ctx, "SELECT content FROM yolu_assistant_timeline WHERE topic=? AND id=? AND kind='user_message'", src.Topic, d.OriginalSource).Scan(&instruction); err != nil {
				return nil, err
			}
			if usePlan.MatchString(outerRequest(instruction)) {
				plan, e := s.approvedProposal(ctx, src.Topic, d.OriginalSource)
				if e != nil {
					return nil, e
				}
				instruction += plan
			}
			if prior.SessionID == "" {
				d.Provider, d.ProjectID, d.EnvironmentID, d.WorktreeID, d.Branch, d.Directory, d.Title = prior.Provider, prior.ProjectID, prior.EnvironmentID, prior.WorktreeID, prior.Branch, prior.Directory, prior.Title
				d.BranchHint = prior.BranchHint
				d.Isolate = prior.Isolate && prior.Baseline == ""
			}
		} else if readonly.MatchString(head) || inspect.MatchString(head) {
			d.Mode = "investigate"
		} else if change.MatchString(head) {
			d.Mode = "edit"
		}
		d.Decision = "沿用原任务的项目、引擎和工作目录"
	} else {
		if kind == "development" {
			d.Mode = "edit"
		}
		in := delegationInput{Project: q.Project, Agent: q.Agent, Mode: d.Mode}
		if usePlan.MatchString(head) {
			plan, e := s.approvedProposal(ctx, src.Topic, src.ID)
			if e != nil {
				return nil, e
			}
			instruction += plan
			in.Instruction = plan
		}
		field, options, e := s.resolveAutomatic(ctx, src, &in, prefs, kind)
		if e != nil {
			if field == "agent" {
				q.Project = in.Project
			}
			return s.question(ctx, src, q, field, e.Error(), options)
		}
		d.ProjectID, d.Provider, d.EnvironmentID, d.WorktreeID = in.Project, in.Agent, in.Environment, in.Worktree
		d.Isolate = d.Mode == "edit" && dispatchIsolation(dispatchOpening(head), prefs.UseCurrentDirectory)
		tree, err := s.requestedWorktree(ctx, d.ProjectID, head)
		if err != nil {
			return nil, err
		}
		if tree != "" {
			d.WorktreeID, d.Isolate = tree, false
		}
		if q.OverrideIsolation != nil && d.Mode == "edit" {
			d.Isolate = *q.OverrideIsolation
		}
		policy := "使用已有目录（只读）"
		if d.Isolate {
			policy = "新建独立工作树"
		} else if d.Mode == "edit" {
			policy = "使用已有工作目录"
		}
		d.Decision = strings.Join([]string{in.ProjectReason, in.AgentReason, policy}, " · ")
	}
	if len(instruction) > 64000 {
		return nil, errors.New("任务与方案超过 64000 字节，请拆分后再执行")
	}
	if strings.Count(session.SafeExecutionLog(instruction), "[redacted]") > strings.Count(instruction, "[redacted]") {
		return nil, errors.New("检测到可能的敏感信息，请移除后再委派")
	}
	d.Automatic, d.Status, d.Stage = true, "starting", d.Mode
	if d.OriginalSource == 0 {
		d.OriginalSource = src.ID
	}
	if err = s.authorize(ctx, src, d); err != nil {
		return nil, err
	}
	if err = s.resolveAgent(ctx, &d, d.Mode); err != nil {
		return nil, err
	}
	if q.Confirmed && (d.Directory != q.Directory || d.Branch != q.Branch || d.Isolate != q.Isolate || d.ProjectID != q.Project || d.Provider != q.Agent) {
		return nil, errors.New("执行目标已变化，请取消并重新提交")
	}
	if (prefs.Confirm || q.RequireConfirmation) && !q.Confirmed {
		q.RequireConfirmation = true
		q.Project, q.Agent, q.Branch, q.Directory, q.Isolate = d.ProjectID, d.Provider, d.Branch, d.Directory, d.Isolate
		branch := d.Branch
		if d.Isolate {
			branch += " → " + d.BranchHint
		}
		options := map[string]string{"confirm": "确认执行"}
		if kind != "retry" && kind != "continue" {
			options["change_agent"] = "更换执行 Agent"
			if d.Mode == "edit" {
				if d.Isolate {
					options["reuse"] = "使用已有目录"
				} else {
					options["isolate"] = "创建独立工作树"
				}
			}
		}
		return s.question(ctx, src, q, "confirm", strings.Join([]string{d.Title, d.ProjectName, d.Provider, branch, d.Decision}, " · "), options)
	}
	if field, options, e := s.checkDispatchAuth(ctx, d.Provider, kind); e != nil {
		if kind == "continue" || kind == "retry" {
			return nil, e
		}
		q.Project = d.ProjectID
		return s.question(ctx, src, q, field, e.Error(), options)
	}
	return s.admitDispatch(ctx, src, key, d, instruction, q.Proposal)
}

func (s *delegationService) dispatchCandidates(ctx context.Context, src assistant.DispatchSource, selected string, retry bool) (assistant.DispatchState, map[string]string, error) {
	var empty assistant.DispatchState
	rows, err := s.bot.Dispatches(ctx, src.Topic, "", 0, "")
	if err != nil {
		return empty, nil, err
	}
	if !retry {
		links, err := s.links(ctx, src)
		if err != nil {
			return empty, nil, err
		}
		for _, link := range links {
			rows = append(rows, assistant.DispatchRound{State: link, Done: true})
		}
	}
	access, err := s.bot.Access(ctx)
	if err != nil {
		return empty, nil, err
	}
	if !access.History {
		return empty, nil, errBotScope
	}
	options := map[string]string{}
	seen := map[string]bool{}
	seenSource := map[int64]bool{}
	var candidates []assistant.DispatchRound
	for _, r := range rows {
		d := r.State
		id := d.DelegationID
		if seen[id] || retry && d.OriginalSource != 0 && seenSource[d.OriginalSource] {
			continue
		}
		seen[id] = true
		seenSource[d.OriginalSource] = true
		if selected != "" && selected != id {
			continue
		}
		if retry && (!d.Automatic || d.Status != "failed") || !retry && d.SessionID == "" || !access.Allows(d.EnvironmentID, d.ProjectID) {
			continue
		}
		candidates = append(candidates, r)
		options[id] = strings.Join([]string{d.Title, d.ProjectName, d.Provider, d.Status, d.Branch}, " · ")
	}
	for _, r := range candidates {
		d := r.State
		if len(candidates) > 1 && (retry || !unambiguousFollowup(candidates, d.DelegationID, dispatchOpening(src.Text))) {
			continue
		}
		if !r.Done || d.Status == "unknown" {
			return empty, nil, errors.New("TARGET_BUSY: 请打开原对话追加消息，或等待本轮结束")
		}
		return d, nil, nil
	}
	if len(options) == 0 {
		return empty, nil, errors.New("没有可继续的任务，请检查当前话题和访问范围")
	}
	return empty, options, nil
}

func dispatchIsolation(head string, useCurrent bool) bool {
	if strings.Contains(head, "不要在当前") || strings.Contains(head, "不要使用当前") {
		return true
	}
	if currentDir.MatchString(head) && negativeIntent.MatchString(head) {
		return false
	}
	if newTree.MatchString(head) {
		return true
	}
	return !currentDir.MatchString(head) && !useCurrent
}

func (s *delegationService) approvedProposal(ctx context.Context, topic, source int64) (string, error) {
	var plan string
	if err := s.bot.Store.DB.QueryRowContext(ctx, "SELECT content FROM yolu_assistant_timeline WHERE topic=? AND id<? AND kind='assistant_reply' ORDER BY id DESC LIMIT 1", topic, source).Scan(&plan); err != nil || strings.TrimSpace(plan) == "" {
		return "", errors.New("请先说明要执行的方案")
	}
	return "\n\nApproved proposal (subject to the current request and host permissions):\n" + plan, nil
}

// A compound-plan tool cannot be used as a second admission path for a
// single assignment or to bypass a requested confirmation.
func (s *delegationService) dispatchGroup(ctx context.Context, reply int64, raw json.RawMessage) (any, error) {
	src, err := s.bot.DispatchOrigin(ctx, reply)
	if err != nil {
		return nil, err
	}
	head := dispatchOpening(src.Text)
	if src.ID == 0 || !groupRequest.MatchString(head) || discussion.MatchString(head) || negatedAction.MatchString(head) {
		return nil, errBotScope
	}
	s.planning.Lock()
	defer s.planning.Unlock()
	prefs, err := s.bot.DispatchPreferences(ctx)
	if err != nil {
		return nil, err
	}
	if prefs.Confirm {
		return nil, errors.New("执行前需要确认，请通过手动委派提交多步骤计划")
	}
	if rows, e := s.bot.Dispatches(ctx, src.Topic, "", 0, fmt.Sprintf("automatic/%d", src.ID)); e != nil || len(rows) > 0 {
		return nil, errBotScope
	}
	if _, _, e := s.loadQuestion(ctx, src.Topic, "", src.ID); !errors.Is(e, sql.ErrNoRows) {
		return nil, errBotScope
	}
	return s.call(ctx, reply, "", "agent_plan", raw)
}
