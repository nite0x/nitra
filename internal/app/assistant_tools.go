package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"regexp"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/session"
)

var (
	negativeIntent = regexp.MustCompile(`(?i)不要|不想|别|无需|不用|禁止|不允许|\b(do not|never|don.t)\b`)
	linkIntent     = regexp.MustCompile("(?i)关联|绑定|接入|接管|连接|\\b(link|attach|bind)\\b")
	stopIntent     = regexp.MustCompile("(?i)停止|中止|终止|取消|停掉|停下|\\b(stop|cancel|abort)\\b")
)

func (a *App) assistantAccessTool(ctx context.Context, item int64, tool string, input json.RawMessage) (any, error) {
	src, err := a.Assistant.DispatchOrigin(ctx, item)
	if err != nil {
		return nil, err
	}
	ctx = assistant.WithSource(ctx, src.ID)
	p, err := a.Assistant.Access(ctx)
	if err != nil || !p.History {
		return nil, errBotScope
	}
	s := a.delegations
	if tool == "agent_links" {
		links, err := s.links(ctx, src)
		return map[string]any{"links": links}, err
	}
	var in botSessionInput
	if err = json.Unmarshal(input, &in); err != nil {
		return nil, err
	}
	if in.Environment == "" {
		in.Environment = "local"
	}
	if tool == "agent_link" {
		if negativeIntent.MatchString(src.Text) || discussion.MatchString(outerRequest(src.Text)) || !linkIntent.MatchString(dispatchOpening(src.Text)) {
			return nil, errors.New("请明确指定要关联的已有对话")
		}
		return s.link(ctx, src, in)
	}
	target, err := s.target(in.Environment)
	if err != nil {
		return nil, err
	}
	if in.Session != "" {
		if _, err = target.readableSession(ctx, p, in.Environment, in.Session); err != nil {
			return nil, err
		}
	}
	if tool == "agent_stop" {
		if !p.Delegate || in.Run == "" || in.Session == "" || negativeIntent.MatchString(src.Text) || discussion.MatchString(outerRequest(src.Text)) || !stopIntent.MatchString(dispatchOpening(src.Text)) {
			return nil, errBotScope
		}
		return a.assistantStopRun(ctx, p, in)
	}
	return a.assistantRunsSnapshot(ctx, p, in)
}

func (a *App) assistantStopRun(ctx context.Context, p assistant.AccessPolicy, in botSessionInput) (any, error) {
	if !p.History || !p.Delegate || in.Run == "" || in.Session == "" {
		return nil, errBotScope
	}
	if in.Environment == "" {
		in.Environment = "local"
	}
	target, err := a.delegations.target(in.Environment)
	if err != nil {
		return nil, err
	}
	if _, err = target.readableSession(ctx, p, in.Environment, in.Session); err != nil {
		return nil, err
	}
	_, err = target.Sessions.StopTurn(ctx, in.Session, in.Run)
	return map[string]any{"stop_requested": err == nil}, err
}

func (a *App) assistantRunsSnapshot(ctx context.Context, p assistant.AccessPolicy, in botSessionInput) (any, error) {
	if !p.History {
		return nil, errBotScope
	}
	if in.Environment == "" {
		in.Environment = "local"
	}
	target, err := a.delegations.target(in.Environment)
	if err != nil {
		return nil, err
	}
	if in.Session != "" {
		if _, err = target.readableSession(ctx, p, in.Environment, in.Session); err != nil {
			return nil, err
		}
	}
	if in.Log && (in.Run == "" || in.Session == "") {
		return nil, errors.New("请先选择运行记录")
	}
	rows, err := target.Sessions.RunSnapshots(ctx, session.RunQuery{Agent: in.Session, ID: in.Run, History: true, Summary: !in.Log})
	if err != nil {
		return nil, err
	}
	runs := []map[string]any{}
	for _, r := range rows {
		if in.Run != "" && r.ID != in.Run || in.Session != "" && r.Session != in.Session {
			continue
		}
		d, err := target.readableSession(ctx, p, in.Environment, r.Session)
		if err != nil || r.ProjectID != "" && r.ProjectID != d.ProjectID {
			continue
		}
		row := map[string]any{"run_id": r.ID, "session_id": r.Session, "environment_id": in.Environment, "project_id": d.ProjectID, "agent": d.Provider, "title": session.SafeExecutionLog(r.Title), "status": r.Status, "summary": dispatchSummary(r.Summary), "error": dispatchSummary(r.Error), "files": r.Files}
		row["open_url"] = "#/sessions?" + url.Values{
			"session": {r.Session}, "environment": {in.Environment}, "run": {r.ID},
		}.Encode()
		if in.Log {
			entries := []map[string]string{}
			for _, entry := range r.Entries[max(0, len(r.Entries)-16):] {
				text := entry.Text
				if entry.Output != nil {
					text += "\n" + *entry.Output
				}
				entries = append(entries, map[string]string{"kind": entry.Kind, "text": dispatchSummary(text)})
			}
			row["entries"] = entries
		}
		runs = append(runs, row)
		if len(runs) == 30 {
			break
		}
	}
	return map[string]any{"runs": runs}, nil
}
