package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/platform"
	"github.com/nite0x/nitra/internal/project"
	"github.com/nite0x/nitra/internal/session"
)

var errBotScope = errors.New("PERMISSION_DENIED: 请在 Bot 权限中核对项目与操作范围")

func (s *delegationService) authorize(ctx context.Context, src assistant.DispatchSource, d assistant.DispatchState) error {
	p, err := s.bot.Access(assistant.WithSource(ctx, src.ID))
	if err != nil {
		return err
	}
	if d.Linked {
		current, err := s.linked(ctx, src, d.DelegationID)
		if err != nil || current.SessionID != d.SessionID || current.ProjectID != d.ProjectID || current.EnvironmentID != d.EnvironmentID {
			return errBotScope
		}
	}
	if !p.Delegate || !p.Allows(d.EnvironmentID, d.ProjectID) || d.Mode == "edit" && !p.Edit || d.SessionID != "" && !p.History {
		return errBotScope
	}
	return nil
}

func (s *delegationService) authorizeRead(ctx context.Context, d assistant.DispatchState) error {
	p, err := s.bot.Access(ctx)
	if err != nil {
		return err
	}
	if !p.History || !p.Allows(d.EnvironmentID, d.ProjectID) {
		return errBotScope
	}
	return nil
}

func (a *App) assistantAccessHandler(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	inv, err := a.collectProjectInventory(false)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	if r.Method == "PUT" {
		var p assistant.AccessPolicy
		if !httpx.DecodeLimit(w, r, &p, 64<<10) {
			return
		}
		keys := map[string]bool{"": true}
		for _, v := range inv.Projects {
			keys[v.EnvironmentID+"/"+v.ID] = true
		}
		for _, k := range append(append([]string{p.Feedback, p.Bound}, p.Projects...), p.Once...) {
			if !keys[k] {
				httpx.WriteError(w, 400, "请重新选择已登记项目")
				return
			}
		}
		if err = a.Assistant.SetAccess(ctx, p); err != nil {
			httpx.WriteError(w, 400, err.Error())
			return
		}
	}
	p, err := a.Assistant.Access(ctx)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	src, err := a.Assistant.DispatchOrigin(ctx, 0)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	links, err := a.delegations.links(ctx, src)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	httpx.WriteJSON(w, 200, map[string]any{"access": p, "projects": inv.Projects, "links": links})
}

func (a *App) assistantLinkHandler(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	src, err := a.Assistant.DispatchOrigin(ctx, 0)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	if r.Method == "DELETE" {
		if _, err = a.Execution.Store.DB.ExecContext(ctx, "DELETE FROM assistant_links WHERE id=? AND topic=?", r.PathValue("id"), src.Topic); err != nil {
			httpx.DbError(w, err)
			return
		}
		httpx.WriteJSON(w, 200, map[string]bool{"removed": true})
		return
	}
	var in botSessionInput
	if !httpx.DecodeLimit(w, r, &in, 8192) {
		return
	}
	d, err := a.delegations.link(ctx, src, in)
	if err != nil {
		httpx.WriteError(w, 400, err.Error())
		return
	}
	httpx.WriteJSON(w, 200, d)
}

type botSessionInput struct {
	Environment string `json:"environment_id"`
	Session     string `json:"session_id"`
	Run         string `json:"run_id"`
	Log         bool   `json:"log"`
}

// Validate every directory, including secondary bindings. Never assume that
// visibility of the primary project grants access to the entire transcript.
func (a *App) readableSession(ctx context.Context, p assistant.AccessPolicy, env, id string) (assistant.DispatchState, error) {
	d := assistant.DispatchState{EnvironmentID: env, SessionID: id}
	if !p.History || id == "" {
		return d, errBotScope
	}
	record, err := a.Execution.Store.SessionContext(ctx, id)
	if err != nil || record.Archived || record.NitraAssistant {
		return d, errBotScope
	}
	bindings, err := a.Execution.Store.SessionBindingsContext(ctx, id)
	if err != nil {
		return d, err
	}
	if !p.AllProjects && len(record.AdditionalDirectories) > 0 {
		return d, errBotScope
	}
	for _, b := range bindings {
		if !p.Allows(env, b.ProjectID) {
			return d, errBotScope
		}
		if b.Role == model.SessionBindingPrimary {
			if !platform.SameWorkspacePath(record.Cwd, b.Directory) {
				return d, errBotScope
			}
			d.ProjectID, d.Branch = b.ProjectID, b.Branch
			d.Mode = "investigate"
			if b.Access == model.SessionBindingWrite {
				d.Mode = "edit"
			}
		}
	}
	if !p.Allows(env, d.ProjectID) {
		return d, errBotScope
	}
	if d.ProjectID != "" {
		if proj, err := a.Execution.Store.Project(ctx, d.ProjectID); err == nil {
			d.ProjectName = proj.Name
		}
	}
	d.Title = session.SafeExecutionLog(record.Name)
	d.Directory, d.WorktreeID = record.Cwd, record.Cwd
	d.Provider = model.NormalizeProvider(record.Provider)
	d.Status = "linked"
	d.Linked = true
	return d, nil
}

func (s *delegationService) link(ctx context.Context, src assistant.DispatchSource, in botSessionInput) (assistant.DispatchState, error) {
	var d assistant.DispatchState
	if in.Environment == "" {
		in.Environment = "local"
	}
	target, err := s.target(in.Environment)
	if err != nil {
		return d, err
	}
	p, err := s.bot.Access(ctx)
	if err != nil {
		return d, err
	}
	d, err = target.readableSession(ctx, p, in.Environment, in.Session)
	if err != nil {
		return d, err
	}
	if in.Run != "" {
		rows, err := target.Sessions.RunSnapshots(ctx, session.RunQuery{Agent: in.Session, ID: in.Run, History: true, Summary: true})
		if err != nil || len(rows) == 0 || rows[0].Session != in.Session || rows[0].ID != in.Run {
			return d, errors.New("RUN_MISSING")
		}
	}
	err = s.bot.Store.DB.QueryRowContext(ctx, `INSERT INTO assistant_links(id,topic,environment,session,project,directory,provider,branch,run,created)
 VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(topic,environment,session) DO UPDATE SET
 project=excluded.project,directory=excluded.directory,provider=excluded.provider,branch=excluded.branch,run=excluded.run RETURNING id`,
		"link-"+model.NewID(), src.Topic, in.Environment, in.Session, d.ProjectID, d.Directory, d.Provider, d.Branch, in.Run, time.Now().UnixMilli()).Scan(&d.DelegationID)
	d.RunID = in.Run
	return d, err
}

func (s *delegationService) linked(ctx context.Context, src assistant.DispatchSource, id string) (assistant.DispatchState, error) {
	var d assistant.DispatchState
	var env, sid, project, dir, provider, branch, run string
	err := s.bot.Store.DB.QueryRowContext(ctx, "SELECT environment,session,project,directory,provider,branch,run FROM assistant_links WHERE topic=? AND id=?", src.Topic, id).Scan(&env, &sid, &project, &dir, &provider, &branch, &run)
	if err != nil {
		return d, errors.New("SESSION_MISSING")
	}
	target, err := s.target(env)
	if err != nil {
		return d, err
	}
	p, err := s.bot.Access(assistant.WithSource(ctx, src.ID))
	if err != nil {
		return d, err
	}
	d, err = target.readableSession(ctx, p, env, sid)
	if err != nil {
		return d, err
	}
	if d.ProjectID != project || d.Directory != dir || d.Provider != provider || d.Branch != branch {
		return d, errors.New("TARGET_CHANGED: 请重新关联原对话")
	}
	d.DelegationID = id
	d.RunID = run
	return d, nil
}

func (s *delegationService) links(ctx context.Context, src assistant.DispatchSource) ([]assistant.DispatchState, error) {
	rows, err := s.bot.Store.DB.QueryContext(ctx, "SELECT id FROM assistant_links WHERE topic=? ORDER BY created", src.Topic)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	out := []assistant.DispatchState{}
	for _, id := range ids {
		if d, e := s.linked(ctx, src, id); e == nil {
			out = append(out, d)
		}
	}
	return out, nil
}

func (s *delegationService) reference(ctx context.Context, src assistant.DispatchSource, id string) (assistant.DispatchState, error) {
	ctx = assistant.WithSource(ctx, src.ID)
	rows, err := s.bot.Dispatches(ctx, src.Topic, id, 0, "")
	if err != nil {
		return assistant.DispatchState{}, err
	}
	if len(rows) > 0 {
		d := rows[0].State
		if err = s.authorizeRead(ctx, d); err != nil {
			return assistant.DispatchState{}, err
		}
		return d, nil
	}
	d, err := s.linked(ctx, src, id)
	if err != nil {
		return d, err
	}
	target, err := s.target(d.EnvironmentID)
	if err != nil {
		return d, err
	}
	if d.RunID != "" {
		runs, err := target.Sessions.RunSnapshots(ctx, session.RunQuery{Agent: d.SessionID, ID: d.RunID, History: true})
		if err != nil {
			return d, err
		}
		for _, r := range runs {
			if r.ID == d.RunID && r.Session == d.SessionID && (r.ProjectID == "" || r.ProjectID == d.ProjectID) {
				d.Summary = dispatchSummary(r.Summary)
				return d, nil
			}
		}
		return d, errors.New("RUN_MISSING: 原运行记录不可用")
	}
	detail, err := target.Sessions.AssistantGetSessionSummary(ctx, d.EnvironmentID, d.SessionID)
	if err != nil {
		return d, err
	}
	for _, entry := range detail.RecentEntries {
		if entry["kind"] == "assistant" {
			d.Summary = dispatchSummary(entry["text"])
		}
	}
	if d.Summary == "" {
		runs, err := target.Sessions.RunSnapshots(ctx, session.RunQuery{Agent: d.SessionID, History: true, Summary: true})
		if err != nil {
			return d, err
		}
		for _, run := range runs {
			if run.Session == d.SessionID && (run.ProjectID == "" || run.ProjectID == d.ProjectID) {
				d.Summary = dispatchSummary(run.Summary)
				d.RunID = run.ID
				break
			}
		}
	}
	return d, nil
}

func (s *delegationService) offerTarget(ctx context.Context, src assistant.DispatchSource, in delegationInput) {
	raw, err := json.Marshal(in)
	if err != nil {
		return
	}
	_ = s.bot.OfferSelection(ctx, src, assistant.ActionProposal{ID: model.NewID(), Action: "select_project", Status: "pending", Title: "请选择委派目标", Arguments: raw})
}

func (s *delegationService) acceptProposal(ctx context.Context, src assistant.DispatchSource, id string) (assistant.DispatchSource, error) {
	err := s.bot.Store.DB.QueryRowContext(ctx, `SELECT t.id,t.content,t.segment_id FROM assistant_selections a
 JOIN yolu_assistant_timeline t ON t.id=a.source
 JOIN yolu_assistant_timeline card ON card.id=a.item
 WHERE a.topic=? AND a.id=? AND json_extract(card.payload,'$.proposal.action')='select_project' AND json_extract(card.payload,'$.proposal.status')='pending'`, src.Topic, id).Scan(&src.ID, &src.Text, &src.Segment)
	if err != nil {
		return src, errors.New("请选择当前话题的未处理请求")
	}
	return src, nil
}

func (s *delegationService) resolveProposal(ctx context.Context, src assistant.DispatchSource, id string) {
	var item int64
	err := s.bot.Store.DB.QueryRowContext(ctx, `UPDATE yolu_assistant_timeline SET payload=json_set(payload,'$.proposal.status','confirmed'),updated_at=?
 WHERE id=(SELECT item FROM assistant_selections WHERE topic=? AND id=?) RETURNING id`, time.Now().UnixMilli(), src.Topic, id).Scan(&item)
	if err == nil {
		s.bot.SelectionChanged(item)
	}
}

// Match names as identifiers, while allowing Chinese prose to touch them.
// In particular "app" must not select a project from "apple" or "app-test".
func mentionsTarget(text, name string) bool {
	name = strings.ToLower(strings.TrimSpace(name))
	if name == "" {
		return false
	}
	ident := func(b byte) bool { return b >= 'a' && b <= 'z' || b >= '0' && b <= '9' || b == '-' || b == '_' }
	for {
		before, after, ok := strings.Cut(text, name)
		if !ok {
			return false
		}
		if (before == "" || !ident(before[len(before)-1])) && (after == "" || !ident(after[0])) {
			return true
		}
		text = after
	}
}

func (s *delegationService) resolveTarget(ctx context.Context, src assistant.DispatchSource, in *delegationInput) error {
	ctx = assistant.WithSource(ctx, src.ID)
	p, err := s.bot.Access(ctx)
	if err != nil {
		return err
	}
	ambiguous := func() error {
		s.offerTarget(ctx, src, *in)
		return errors.New("PROJECT_AMBIGUOUS: 请选择项目、环境及工作树")
	}
	if in.ReferenceID != "" {
		ref, err := s.reference(ctx, src, in.ReferenceID)
		if err != nil {
			return err
		}
		if in.Project != "" && in.Project != ref.ProjectID || in.Environment != "" && in.Environment != ref.EnvironmentID || in.Worktree != "" && in.Worktree != ref.Directory {
			return ambiguous()
		}
		in.Project, in.Environment, in.Worktree = ref.ProjectID, ref.EnvironmentID, ref.Directory
	}
	if in.Project != "" && in.Environment != "" && in.Worktree != "" {
		if !p.Allows(in.Environment, in.Project) {
			return errBotScope
		}
		return nil
	}
	local, err := s.target("local")
	if err != nil {
		return err
	}
	inv, err := local.collectProjectInventory(false)
	if err != nil {
		return err
	}
	text := strings.ToLower(src.Text)
	var choices []projectInventoryEntry
	denied := false
	for _, project := range inv.Projects {
		if in.Environment != "" && in.Environment != project.EnvironmentID {
			continue
		}
		if in.Project != "" && in.Project == project.ID || in.Project == "" && mentionsTarget(text, project.Name) {
			if !p.Allows(project.EnvironmentID, project.ID) {
				denied = true
				continue
			}
			choices = append(choices, project)
		}
	}
	if len(choices) == 0 && denied {
		return errBotScope
	}
	if len(choices) == 0 && in.Project == "" {
		key := p.Bound
		// A single conversation linked to this topic supplies a stronger target
		// than the general default. Multiple distinct bindings need a selection.
		links, err := s.links(ctx, src)
		if err != nil {
			return err
		}
		if len(links) > 0 {
			first := links[0]
			for _, link := range links[1:] {
				if first.EnvironmentID != link.EnvironmentID || first.ProjectID != link.ProjectID || first.Directory != link.Directory {
					return ambiguous()
				}
			}
			if (in.Environment == "" || in.Environment == first.EnvironmentID) && first.ProjectID != "" {
				key = first.EnvironmentID + "/" + first.ProjectID
				if in.Worktree == "" {
					in.Worktree = first.Directory
				}
			}
		}
		if key == "" && mentionsTarget(text, "nitra") {
			key = p.Feedback
		}
		for _, project := range inv.Projects {
			if key == project.EnvironmentID+"/"+project.ID && (in.Environment == "" || in.Environment == project.EnvironmentID) {
				choices = append(choices, project)
			}
		}
	}
	if len(choices) != 1 {
		return ambiguous()
	}
	candidate := choices[0]
	in.Project, in.Environment = candidate.ID, candidate.EnvironmentID
	if in.Worktree != "" {
		return nil
	}
	target, err := s.target(in.Environment)
	if err != nil {
		return err
	}
	trees, err := target.liveBotWorktrees(ctx, candidate.Path)
	if err != nil {
		return err
	}
	if len(trees) == 1 {
		in.Worktree = trees[0].Path
		return nil
	}
	for _, tree := range trees {
		if mentionsTarget(text, tree.Branch) || strings.Contains(src.Text, tree.Path) {
			if in.Worktree != "" {
				in.Worktree = ""
				return ambiguous()
			}
			in.Worktree = tree.Path
		}
	}
	if in.Worktree == "" {
		return ambiguous()
	}
	return nil
}

func (a *App) liveBotWorktrees(ctx context.Context, path string) ([]model.Worktree, error) {
	ctx = execution.WithClient(ctx, a.Execution.Remote)
	raw, err := execution.Git(ctx, path, "worktree", "list", "--porcelain", "-z")
	if err != nil {
		return nil, err
	}
	var out []model.Worktree
	for _, wt := range project.ParseWorktrees(raw) {
		if !wt.Bare && !wt.Prunable {
			if _, err := execution.Stat(ctx, wt.Path, true); err == nil {
				out = append(out, wt)
			}
		}
	}
	return out, nil
}

// Snapshot connected environment IDs without holding the hub lock during
// database access. Never start or reconnect remote environments for a query.
func (a *App) visitBotHistory(ctx context.Context, visit func(*App, string, func(string) bool) error) error {
	policy, err := a.Assistant.Access(ctx)
	if err != nil || !policy.History {
		return errBotScope
	}
	ids := []string{"local"}
	if hub := a.environments; hub != nil {
		hub.mu.Lock()
		for _, env := range hub.entries {
			if hub.apps[env.ID] != nil {
				ids = append(ids, env.ID)
			}
		}
		hub.mu.Unlock()
	}
	for _, id := range ids {
		if !policy.AllowsEnvironment(id) {
			continue
		}
		target, err := a.delegations.target(id)
		if err != nil {
			continue
		}
		allowed := func(sessionID string) bool {
			if policy.AllProjects {
				return true
			}
			_, err := target.readableSession(ctx, policy, id, sessionID)
			return err == nil
		}
		if err = visit(target, id, allowed); err != nil {
			return err
		}
	}
	return ctx.Err()
}
