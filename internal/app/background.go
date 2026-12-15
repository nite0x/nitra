package app

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/platform"
	"github.com/nite0x/nitra/internal/session"
	"github.com/nite0x/nitra/internal/terminal"
)

type backgroundTrack struct {
	ID                  string `json:"id"`
	PID                 int    `json:"pid"`
	Title               string `json:"title"`
	Started             int64  `json:"started"`
	State               string `json:"state"`
	Log                 string `json:"log,omitempty"`
	Output              string `json:"output,omitempty"`
	LogUnavailable      bool   `json:"log_unavailable,omitempty"`
	executable, fileKey string
}

func (a *App) backgroundRoutes(mux *http.ServeMux) {
	for _, method := range []string{"GET", "POST", "DELETE"} {
		path := method + " /api/sessions/{session}/background"
		if method == "DELETE" {
			path += "/{track}"
		}
		mux.HandleFunc(path, a.backgroundHandler)
	}
}

func (a *App) backgroundHandler(w http.ResponseWriter, r *http.Request) {
	if !a.localTerminals(w, r) {
		return
	}
	store := a.Execution.Store
	session := r.PathValue("session")
	rec, err := store.Session(session)
	if err != nil || rec.Provider == model.ProviderCodexCloud {
		httpx.WriteError(w, 404, "本机对话不存在")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()
	if r.Method != "GET" && (a.Execution.ReadOnlySessions || !canTrackProcesses) {
		httpx.WriteError(w, 403, "当前环境不支持跟踪进程")
		return
	}
	switch r.Method {
	case "DELETE":
		_, err := store.DB.ExecContext(ctx, "DELETE FROM background_tracks WHERE session_id=? AND id=?", session, r.PathValue("track"))
		if err != nil {
			httpx.DbError(w, err)
			return
		}
		httpx.WriteJSON(w, 200, map[string]bool{"ok": true})
	case "POST":
		var in struct {
			PID   int    `json:"pid"`
			Title string `json:"title"`
		}
		if !httpx.DecodeLimit(w, r, &in, 1024) {
			return
		}
		in.Title = strings.TrimSpace(in.Title)
		if in.PID <= 0 || len(in.Title) > 240 {
			httpx.WriteError(w, 400, "请检查进程号和任务名称")
			return
		}
		t := backgroundTrack{ID: model.NewID(), PID: in.PID, Title: in.Title}
		if t.observe(ctx) != "running" {
			httpx.WriteError(w, 400, "找不到当前用户的运行中进程")
			return
		}
		if t.Title == "" {
			t.Title = filepath.Base(t.executable)
		}
		t.findLog(ctx)
		if t.observe(ctx) != "running" {
			httpx.WriteError(w, 409, "进程已变化，请重新确认")
			return
		}
		added, err := a.saveBackground(ctx, session, t)
		if err != nil {
			httpx.DbError(w, err)
			return
		}
		if !added {
			httpx.WriteError(w, 409, "已跟踪该进程或已达 32 个任务上限")
			return
		}
		httpx.WriteJSON(w, 201, map[string]string{"id": t.ID})
	case "GET":
		rows, err := store.DB.QueryContext(ctx, "SELECT id,pid,started,executable,title,log_path,file_key FROM background_tracks WHERE session_id=? ORDER BY started DESC", session)
		if err != nil {
			httpx.DbError(w, err)
			return
		}
		defer rows.Close()
		tracks := []backgroundTrack{}
		for rows.Next() {
			var t backgroundTrack
			if err := rows.Scan(&t.ID, &t.PID, &t.Started, &t.executable, &t.Title, &t.Log, &t.fileKey); err != nil {
				httpx.DbError(w, err)
				return
			}
			tracks = append(tracks, t)
		}
		if err := rows.Err(); err != nil {
			httpx.DbError(w, err)
			return
		}
		observeTracks(ctx, tracks)
		for i := range tracks {
			t := &tracks[i]

			if t.Log != "" && t.ID == r.URL.Query().Get("tail") {
				out, err := t.tail()
				t.Output = out
				t.LogUnavailable = err != nil
			}
		}
		terminals := []terminal.Info{}
		for _, term := range a.Terminals.List() {
			if term.SessionID == session && term.State == "running" {
				terminals = append(terminals, term)
			}
		}
		httpx.WriteJSON(w, 200, map[string]any{"terminals": terminals, "tracks": tracks, "can_track": canTrackProcesses && !a.Execution.ReadOnlySessions})
	}
}

var errLogChanged = errors.New("log file changed")

func (a *App) saveBackground(ctx context.Context, session string, t backgroundTrack) (bool, error) {
	res, err := a.Execution.Store.DB.ExecContext(ctx, `INSERT OR IGNORE INTO background_tracks(id,session_id,pid,started,executable,title,log_path,file_key)
 SELECT ?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM background_tracks WHERE session_id=?) < 32`, t.ID, session, t.PID, t.Started, t.executable, t.Title, t.Log, t.fileKey, session)

	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

func (a *App) trackAgentBackground(parent context.Context, launch session.BackgroundLaunch) string {
	if a.Execution.ReadOnlySessions || a.Execution.Remote != nil || a.Execution.Closing.Load() {
		return ""
	}
	ctx, cancel := context.WithTimeout(parent, 1500*time.Millisecond)
	defer cancel()
	t := backgroundTrack{ID: model.NewID(), PID: launch.PID}
	if t.observe(ctx) != "running" || t.Started < launch.Since.Unix()-2 || t.Started > time.Now().Unix()+1 {
		return ""
	}
	cwd := t.processDirectory(ctx)
	if cwd == "" {
		return ""
	}
	path, err := filepath.EvalSymlinks(cwd)
	if err != nil {
		return ""
	}
	for _, root := range launch.Roots {
		if !filepath.IsAbs(root) {
			continue
		}
		canonical, err := filepath.EvalSymlinks(root)
		if err != nil || (canonical != path && !platform.Within(canonical, path)) {
			continue
		}
		t.findLog(ctx)
		t.Title = filepath.Base(t.executable)
		if t.Log != "" {
			t.Title += " · " + filepath.Base(t.Log)
		}
		if t.observe(ctx) != "running" {
			return ""
		}
		if added, err := a.saveBackground(ctx, launch.Session, t); err == nil && added {
			return t.ID
		}
		return ""
	}
	return ""
}
