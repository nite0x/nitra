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
	SessionName string `json:"session_name,omitempty"`
	CanUntrack  bool   `json:"can_untrack,omitempty"`
	Kind        string `json:"kind"`
	PID         int    `json:"pid,omitempty"`
	Ports       []int  `json:"ports,omitempty"`
	Task        string `json:"task,omitempty"`
	Attached    bool   `json:"attached,omitempty"`
	HasLog      bool   `json:"has_log,omitempty"`
	LogError    bool   `json:"log_error,omitempty"`
	ExitCode    *int   `json:"exit_code,omitempty"`
}

func (a *App) runsHandler(w http.ResponseWriter, r *http.Request) {
	if !a.localTerminals(w, r) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	q := r.URL.Query()
	db := a.Execution.Store.DB
	list := []liveRun{}
	agents := map[string]int{}
	for _, row := range a.Sessions.RunOverviews(ctx, q.Get("agent")) {
		if record, err := a.Execution.Store.SessionContext(ctx, row.Session); err == nil && record.Name != "" {
			row.Title = record.Name
		}
		if row.Title == "" {
			row.Title = row.Session
		}
		agents[row.Session] = len(list)
		list = append(list, liveRun{RunOverview: row, Kind: "agent", HasLog: row.Commands > 0})
	}
	if a.Tasks != nil {
		tasks, err := db.QueryContext(ctx, `SELECT r.id,r.task_id,t.title,COALESCE(r.conversation_id,''),r.cwd,r.provider,r.status,r.started_at FROM task_runs r JOIN tasks t ON t.id=r.task_id WHERE t.archived=0 AND r.status IN ('running','starting','reserved','uncertain')`)
		if err != nil {
			httpx.DbError(w, err)
			return
		}
		defer tasks.Close()
		for tasks.Next() {
			x := liveRun{Kind: "task"}
			var stamp string
			if err := tasks.Scan(&x.ID, &x.Task, &x.Title, &x.Session, &x.Cwd, &x.Provider, &x.Status, &stamp); err != nil {
				httpx.DbError(w, err)
				return
			}
			if i, ok := agents[x.Session]; ok && list[i].ID == "task-"+x.ID {
				list[i].Task = x.Task
				continue
			}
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
	for _, t := range a.Terminals.List() {
		x := liveRun{Kind: "terminal", PID: t.PID, HasLog: true, Attached: t.Attached, ExitCode: t.ExitCode}
		x.ID = t.ID
		x.Title = t.Name
		x.Session = t.SessionID
		x.Started = t.CreatedAt
		x.Status = t.State
		x.Cwd = t.Cwd
		if t.ExitCode != nil && *t.ExitCode != 0 {
			x.Status = "failed"
		}
		if q.Get("terminal") == t.ID {
			if term, ok := a.Terminals.Get(t.ID); ok {
				x.Output = term.Tail()
			}
		}
		list = append(list, x)
	}
	rows, err := db.QueryContext(ctx, `SELECT b.id,b.session_id,b.pid,b.started,b.executable,b.title,b.log_path,b.file_key,s.cwd,s.name FROM background_tracks b JOIN sessions s ON s.id=b.session_id ORDER BY b.started DESC`)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	defer rows.Close()
	var tracks []backgroundTrack
	for rows.Next() {
		var t backgroundTrack
		x := liveRun{Kind: "process", CanUntrack: canTrackProcesses && !a.Execution.ReadOnlySessions}
		if err := rows.Scan(&t.ID, &x.Session, &t.PID, &t.Started, &t.executable, &t.Title, &t.Log, &t.fileKey, &x.Cwd, &x.SessionName); err != nil {
			httpx.DbError(w, err)
			return
		}
		x.ID = t.ID
		x.Title = t.Title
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
			x.Output = text
			x.LogError = err != nil
		}
	}
	if q.Get("ports") == "1" {
		discoverPorts(ctx, list)
	}
	httpx.WriteJSON(w, 200, list)
}
