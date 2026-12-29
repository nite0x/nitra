package app

import (
	"context"
	"net/http"
	"time"

	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/session"
)

type liveRun struct {
	session.RunOverview
	Delegation  *runDelegation `json:"delegation,omitempty"`
	SessionName string         `json:"session_name,omitempty"`
	CanUntrack  bool           `json:"can_untrack,omitempty"`
	Kind        string         `json:"kind"`
	PID         int            `json:"pid,omitempty"`
	Ports       []int          `json:"ports,omitempty"`
	Task        string         `json:"task,omitempty"`
	Attached    bool           `json:"attached,omitempty"`
	LogError    bool           `json:"log_error,omitempty"`
	ExitCode    *int           `json:"exit_code,omitempty"`
}

func (a *App) runsHandler(w http.ResponseWriter, r *http.Request) {
	if a.Execution.Remote == nil && !a.localTerminals(w, r) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	q := r.URL.Query()
	db := a.Execution.Store.DB
	list := []liveRun{}
	agents := map[[2]string]int{}
	history := q.Get("history") == "1"
	summary := q.Get("summary") == "1"
	if summary && (q.Get("agent") == "" || q.Get("run") == "") {
		httpx.WriteError(w, 400, "缺少运行标识")
		return
	}
	var agentRows []session.RunOverview
	// The sidebar and workspace must agree after acceptance, eviction or a
	// restart. Retain the original session-only log query for older clients.
	if q.Get("agent") == "" || history || q.Get("desk") == "1" || q.Get("run") != "" {
		var err error
		agentRows, err = a.Sessions.RunSnapshots(ctx, session.RunQuery{Agent: q.Get("agent"), ID: q.Get("run"), History: history, Cards: q.Get("cards") == "1", Summary: summary})
		if err != nil {
			httpx.DbError(w, err)
			return
		}
	} else {
		for _, row := range a.Sessions.RunOverviews(ctx, q.Get("agent")) {
			record, err := a.Execution.Store.SessionContext(ctx, row.Session)
			if err != nil {
				httpx.DbError(w, err)
				return
			}
			if record.Archived {
				continue
			}
			if record.Name != "" {
				row.Title = session.SafeExecutionLog(record.Name)
			}
			if row.Title == "" {
				row.Title = row.Session
			}
			agentRows = append(agentRows, row)
		}
	}
	for _, row := range agentRows {
		agents[[2]string{row.Session, row.ID}] = len(list)
		list = append(list, liveRun{RunOverview: row, Kind: "agent"})
	}
	if summary {
		httpx.WriteJSON(w, 200, list)
		return
	}
	writeList := func() {
		if q.Get("lifecycle") != "1" {
			httpx.WriteJSON(w, 200, list)
			return
		}
		unread, err := a.Sessions.UnreadRuns(ctx)
		if err != nil {
			httpx.DbError(w, err)
			return
		}
		httpx.WriteJSON(w, 200, map[string]any{"rows": list, "unread_sessions": unread})
	}
	if err := a.attachRunDelegations(ctx, list); err != nil {
		httpx.RequestLogger(ctx).Warn("Could not load run delegations", "error", err)
	}
	if a.Tasks != nil {
		tasks, err := db.QueryContext(ctx, `SELECT r.id,r.task_id,t.title,COALESCE(NULLIF(r.conversation_id,''),c.session_id,''),r.cwd,r.provider,r.status,r.started_at,r.ended_at FROM task_runs r JOIN tasks t ON t.id=r.task_id
   LEFT JOIN conversation_create_requests c ON c.request_id='task-'||r.id
   LEFT JOIN session_organization o ON o.session_id=COALESCE(NULLIF(r.conversation_id,''),c.session_id)
   WHERE t.archived=0 AND COALESCE(o.archived,0)=0 AND (? OR r.status IN ('running','starting','reserved','uncertain')
    OR EXISTS (SELECT 1 FROM conversation_runs v WHERE v.session_id=r.conversation_id AND v.run_id='task-'||r.id AND v.reviewed_at=0))
   ORDER BY r.started_at DESC`, history)
		if err != nil {
			httpx.DbError(w, err)
			return
		}
		defer tasks.Close()
		for tasks.Next() {
			x := liveRun{Kind: "task"}
			var stamp, ended string
			if err := tasks.Scan(&x.ID, &x.Task, &x.Title, &x.Session, &x.Cwd, &x.Provider, &x.Status, &stamp, &ended); err != nil {
				httpx.DbError(w, err)
				return
			}
			if i, ok := agents[[2]string{x.Session, "task-" + x.ID}]; ok {
				list[i].Task = x.Task
				continue
			}
			switch x.Status {
			case "running", "starting", "reserved", "uncertain":
			default:
				if !history {
					continue
				}
				x.Historical = true
				if t, err := time.Parse(time.RFC3339Nano, ended); err == nil {
					x.Ended = t.Unix()
				}
			}
			x.Title = session.SafeExecutionLog(x.Title)
			x.ReadOnly = x.Historical || a.Execution.ReadOnlySessions
			if t, err := time.Parse(time.RFC3339Nano, stamp); err == nil {
				x.Started = t.Unix()
			}
			list = append(list, x)
		}
		if err := tasks.Err(); err != nil {
			httpx.DbError(w, err)
			return
		}
	}
	if a.Execution.Remote != nil || isBrowserRequest(r) {
		writeList()
		return
	}
	for _, t := range a.Terminals.List() {
		x := liveRun{Kind: "terminal", PID: t.PID, Attached: t.Attached, ExitCode: t.ExitCode}
		x.ID = t.ID
		x.Title = session.SafeExecutionLog(t.Name)
		x.Session = t.SessionID
		x.HasLog = true
		x.Started = t.CreatedAt
		x.Ended = t.EndedAt
		x.ReadOnly = a.Execution.ReadOnlySessions
		x.ProjectID = t.ProjectID
		x.Status = t.State
		x.Cwd = t.Cwd
		if t.ExitCode != nil && *t.ExitCode != 0 {
			x.Status = "failed"
		}
		if q.Get("terminal") == t.ID {
			if term, ok := a.Terminals.Get(t.ID); ok {
				x.Output = session.SafeExecutionLog(term.Tail())
			}
		}
		list = append(list, x)
	}
	rows, err := db.QueryContext(ctx, `SELECT b.id,b.session_id,b.pid,b.started,b.executable,b.title,b.log_path,b.file_key,s.cwd,s.name,COALESCE(p.id,''),COALESCE(p.name,'')
  FROM background_tracks b JOIN sessions s ON s.id=b.session_id
  LEFT JOIN session_project_bindings d ON d.session_id=s.id AND d.role='primary'
  LEFT JOIN projects p ON p.id=d.project_id OR (d.project_id IS NULL AND p.path=s.cwd)
  LEFT JOIN session_organization o ON o.session_id=s.id
  WHERE COALESCE(o.archived,0)=0 AND s.provider<>'codex-cloud' ORDER BY b.started DESC`)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	defer rows.Close()
	var tracks []backgroundTrack
	for rows.Next() {
		var t backgroundTrack
		x := liveRun{Kind: "process", CanUntrack: canTrackProcesses && !a.Execution.ReadOnlySessions}
		if err := rows.Scan(&t.ID, &x.Session, &t.PID, &t.Started, &t.executable, &t.Title, &t.Log, &t.fileKey, &x.Cwd, &x.SessionName, &x.ProjectID, &x.Project); err != nil {
			httpx.DbError(w, err)
			return
		}
		x.ID = t.ID
		x.ReadOnly = a.Execution.ReadOnlySessions
		x.Title = session.SafeExecutionLog(t.Title)
		x.SessionName = session.SafeExecutionLog(x.SessionName)
		x.Project = session.SafeExecutionLog(x.Project)
		x.PID = t.PID
		x.Started = t.Started
		x.HasLog = t.Log != ""
		tracks = append(tracks, t)
		list = append(list, x)
	}
	if err := rows.Err(); err != nil {
		httpx.DbError(w, err)
		return
	}
	observeTracks(ctx, tracks)
	for i, t := range tracks {
		x := &list[len(list)-len(tracks)+i]
		x.Status = t.State
		if t.Log != "" && q.Get("process") == t.ID {
			text, err := t.tail()
			x.Output = session.SafeExecutionLog(text)
			x.LogError = err != nil
		}
	}
	if q.Get("ports") == "1" {
		discoverPorts(ctx, list)
	}
	writeList()
}
