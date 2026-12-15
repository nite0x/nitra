package session

import (
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/nite0x/nitra/internal/agy"
	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/platform"
)

// Runtime activity is deliberately not persisted with session associations.
func (a *Service) decorateSessionActivity(s *model.Session) {
	if run := a.ChatFor(s.ID); run != nil {
		run.mu.Lock()
		if run.state.Busy {
			s.ChatStatus = run.state.Status
		} else if run.state.TurnID != "" {
			s.CompletedRun = run.state.ID
		}
		run.mu.Unlock()
	}
	if s.ChatStatus == "" {
		if bridge := a.BridgeFor(s.ID); bridge != nil {
			bridge.mu.Lock()
			if bridge.active {
				s.ChatStatus = "running"
				if bridge.waiting {
					s.ChatStatus = "waiting"
				}
			}
			bridge.mu.Unlock()
		}
	}
}

func sessionName(s codex.Session) string {
	name := strings.TrimSpace(s.Name)
	// Store only a compact title, never the full conversation preview.
	return string([]rune(name)[:min(160, len([]rune(name)))])
}

// SaveSession indexes provider metadata independently of directory associations.
func (a *Service) SaveSession(s codex.Session, source string, observedAt ...int64) error {
	return a.Execution.Store.SaveSession(model.Session{ID: s.ID, Name: sessionName(s), Cwd: s.Cwd, CreatedAt: s.CreatedAt, UpdatedAt: s.UpdatedAt, Source: source}, observedAt...)
}

func (a *Service) CodexSessionsHandler(w http.ResponseWriter, r *http.Request) {
	c, err := a.openSessions(r.Context())
	if err != nil {
		httpx.WriteError(w, 503, err.Error())
		return
	}
	defer c.Close()
	params := map[string]any{}
	if cursor := r.URL.Query().Get("cursor"); cursor != "" {
		params["cursor"] = cursor
	}
	if search := strings.TrimSpace(r.URL.Query().Get("search")); search != "" {
		params["searchTerm"] = search
	}
	page, err := codex.ListSessions(c, params)
	if err != nil {
		httpx.WriteError(w, 503, err.Error())
		return
	}
	// The picker needs titles and paths; do not send full previews to the browser.
	for i := range page.Data {
		page.Data[i].Name = sessionName(page.Data[i])
		page.Data[i].Preview = ""
		page.Data[i].Path = ""
	}
	httpx.WriteJSON(w, 200, page)
}

func (a *Service) SessionsHandler(w http.ResponseWriter, r *http.Request) {
	scope, err := a.queryScope(r)
	if err != nil {
		status := 400
		if errors.Is(err, sql.ErrNoRows) {
			status = 404
		}
		httpx.WriteError(w, status, err.Error())
		return
	}
	archived := r.URL.Query().Get("archived") == "true"
	if r.URL.Query().Get("cached") == "1" {
		a.cachedSessions(w, scope, archived)
		return
	}
	titleObservedAt := time.Now().UnixNano()
	force := r.URL.Query().Get("refresh") == "1"
	var cloudIdentity string
	var cloudErr error
	var scans sync.WaitGroup
	if scope.paths == nil && scope.cwd == "" && a.openCloudSessions != nil {
		scans.Go(func() { cloudIdentity, cloudErr = a.cloudCatalog(r.Context(), force) })
	}
	var agyFound, cursorFound, openCodeFound, piFound map[string]model.Session
	var agyErr, cursorErr, openCodeErr, piErr error
	if !archived && a.Execution.Remote == nil {
		scans.Go(func() { agyFound, agyErr = a.listAgy(r.Context(), scope, force, true) })
		scans.Go(func() { cursorFound, cursorErr = a.scanACPCatalog(r.Context(), model.ProviderCursor, scope, false) })
		scans.Go(func() { openCodeFound, openCodeErr = a.scanACPCatalog(r.Context(), model.ProviderOpenCode, scope, false) })
		scans.Go(func() { piFound, piErr = a.scanPiCatalog(r.Context(), scope, false) })
	}
	found, codexErr := a.sessionCatalog(r.Context(), scope, archived, force)
	scans.Wait()
	cached, err := a.cachedScope(scope, cloudIdentity)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	respond := func(sessions []model.Session, cause error, provider string) {
		result := map[string]any{"sessions": sessions}
		if errors.Is(agyErr, errAgyListPending) {
			result["discovery_pending"] = "agy"
		}
		if cause != nil {
			result["error"] = cause.Error()
			if provider != "" {
				result["error_provider"] = provider
			}
		}
		httpx.WriteJSON(w, 200, result)
	}
	failure := func(cause error) {
		filtered := cached[:0]
		for _, s := range cached {
			if s.Archived == archived {
				if s.Provider == model.ProviderCodexCloud || s.Provider == model.ProviderAgy && agyErr != nil {
					s.Available = true
				}
				a.decorateSessionActivity(&s)
				filtered = append(filtered, s)
			}
		}
		cached = filtered
		respond(cached, cause, "")
	}
	if codexErr != nil && len(agyFound) == 0 && (agyErr != nil || !hasProviderSessions(cached, model.ProviderAgy)) && len(cursorFound) == 0 && (cursorErr != nil || !hasProviderSessions(cached, model.ProviderCursor)) && len(openCodeFound) == 0 && (openCodeErr != nil || !hasProviderSessions(cached, model.ProviderOpenCode)) && len(piFound) == 0 && (piErr != nil || !hasProviderSessions(cached, model.ProviderPi)) {
		failure(codexErr)
		return
	}
	var c codex.SessionClient
	defer func() {
		if c != nil {
			c.Close()
		}
	}()
	// Cached/missing records and explicit project associations are revalidated by ID.
	for _, s := range cached {
		if s.Archived != archived {
			continue
		}
		if model.NormalizeProvider(s.Provider) != model.ProviderCodex {
			continue
		}
		if _, ok := found[s.ID]; ok {
			continue
		}
		if codexErr != nil {
			continue
		}
		if c == nil {
			c, err = a.openSessions(r.Context())
			if err != nil {
				if len(agyFound) == 0 && !hasProviderSessions(cached, model.ProviderAgy) && len(cursorFound) == 0 && !hasProviderSessions(cached, model.ProviderCursor) && len(openCodeFound) == 0 && !hasProviderSessions(cached, model.ProviderOpenCode) && len(piFound) == 0 && !hasProviderSessions(cached, model.ProviderPi) {
					failure(err)
					return
				}
				codexErr = err
				continue
			}
		}
		current, readErr := codex.ReadSession(c, s.ID)
		if readErr == nil {
			found[s.ID] = current
			if err := a.SaveSession(current, s.Source, titleObservedAt); err != nil {
				httpx.DbError(w, err)
				return
			}
		}
	}
	sessions, err := a.cachedScope(scope, cloudIdentity)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	filtered := sessions[:0]
	for _, s := range sessions {
		if s.Archived == archived {
			filtered = append(filtered, s)
		}
	}
	sessions = filtered
	for i := range sessions {
		if sessions[i].Provider == model.ProviderCodexCloud {
			sessions[i].Available = true
			a.decorateSessionActivity(&sessions[i])
			continue
		}
		if model.IsPiProvider(sessions[i].Provider) {
			_, listed := piFound[sessions[i].ID]
			sessions[i].Available = listed || archived || a.ChatFor(sessions[i].ID) != nil || sessions[i].Source == "workbench"
			if !sessions[i].Available {
				sessions[i].Error = "对话暂不可读取，请刷新重试"
			}
			a.decorateSessionActivity(&sessions[i])
			continue
		}
		if model.IsACPProvider(sessions[i].Provider) {
			listedSessions := agyFound
			switch sessions[i].Provider {
			case model.ProviderCursor:
				listedSessions = cursorFound
			case model.ProviderOpenCode:
				listedSessions = openCodeFound
			}
			_, listed := listedSessions[sessions[i].ID]
			sessions[i].Available = listed || sessions[i].Provider == model.ProviderAgy && agyErr != nil || archived || a.ChatFor(sessions[i].ID) != nil || sessions[i].Source == "workbench"
			if !sessions[i].Available {
				sessions[i].Error = "对话暂不可读取，请刷新重试"
			}
			a.decorateSessionActivity(&sessions[i])
			continue
		}
		_, sessions[i].Available = found[sessions[i].ID]
		if !sessions[i].Available {
			sessions[i].Error = "对话暂不可读取，请刷新重试"
		}
		if native, exists := found[sessions[i].ID]; exists {
			activity := a.sessionActivity(r.Context(), native)
			if activity.Status == "running" || activity.Status == "waiting" {
				sessions[i].ChatStatus = activity.Status
			}
		}
		a.decorateSessionActivity(&sessions[i])
	}
	if !hasProviderSessions(cached, model.ProviderCodexCloud) {
		cloudErr = nil
	}
	if cloudErr == nil && agyErr != nil && !errors.Is(agyErr, errAgyListPending) && (!errors.Is(agyErr, agy.ErrNotInstalled) || hasProviderSessions(cached, model.ProviderAgy)) {
		respond(sessions, fmt.Errorf("Antigravity 会话列表读取失败：%w", agyErr), model.ProviderAgy)
		return
	}
	respond(sessions, cloudErr, model.ProviderCodexCloud)
}

func (a *Service) cachedSessions(w http.ResponseWriter, scope sessionScope, archived bool) {
	// Cloud records require the currently authenticated account and workspace.
	// The live list adds them once that identity has been verified.
	saved, err := a.cachedScope(scope, "")
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	sessions := saved[:0]
	for _, s := range saved {
		if s.Archived != archived {
			continue
		}
		// Opening a reader independently validates the provider session.
		s.Available = true
		a.decorateSessionActivity(&s)
		sessions = append(sessions, s)
	}
	httpx.WriteJSON(w, 200, map[string]any{"sessions": sessions})
}

func hasProviderSessions(sessions []model.Session, provider string) bool {
	for _, s := range sessions {
		if model.NormalizeProvider(s.Provider) == provider {
			return true
		}
	}
	return false
}

func (a *Service) ResumeSessionHandler(w http.ResponseWriter, r *http.Request) {
	releaseControl := a.lockSessionControl(r.PathValue("session"))
	defer releaseControl()
	a.Execution.Mu.Lock()
	defer a.Execution.Mu.Unlock()
	if a.ChatBusy(r.PathValue("session")) {
		httpx.WriteError(w, 409, "此对话正在页面运行，请先停止或等待完成，再打开终端继续")
		return
	}
	record, ok := a.requestSession(w, r)
	if !ok {
		return
	}
	if record.Provider == model.ProviderCodexCloud {
		httpx.WriteError(w, 409, "请在 Nitra 中继续 Codex Cloud 对话")
		return
	}
	id := record.ID
	ctx := execution.WithClient(r.Context(), a.Execution.Remote)
	p, err := a.savedSessionPlan(ctx, record)
	if err != nil {
		httpx.WriteError(w, 409, err.Error())
		return
	}
	var input struct {
		NativePermissions bool `json:"native_permissions"`
	}
	if r.Body != nil && r.ContentLength != 0 && !httpx.Decode(w, r, &input) {
		return
	}
	if p.ManagedBindings && !input.NativePermissions {
		httpx.WriteJSON(w, 409, map[string]any{
			"error": "原生终端会使用 Agent 自身的权限设置。请确认后打开，或在应用内按已关联权限继续。",
			"code":  "native_permissions_confirmation",
		})
		return
	}
	if p.ManagedBindings {
		for _, binding := range p.Bindings {
			if binding.Access == model.SessionBindingRead {
				dirs := p.AdditionalDirectories[:0]
				for _, dir := range p.AdditionalDirectories {
					if !platform.SameWorkspacePath(dir, binding.Directory) {
						dirs = append(dirs, dir)
					}
				}
				p.AdditionalDirectories = dirs
			}
		}
	}
	releaseDirectories, err := a.reserveDirectories(p)
	if err != nil {
		writeConversationError(w, err)
		return
	}
	defer releaseDirectories()
	if model.IsACPProvider(record.Provider) || model.IsPiProvider(record.Provider) {
		if !platform.AbsoluteWorkspacePath(record.Cwd) {
			httpx.WriteError(w, 409, "对话工作目录不是绝对路径")
			return
		}
		if info, err := execution.Stat(ctx, record.Cwd, true); err != nil || !info.IsDir() {
			httpx.WriteError(w, 409, "对话原工作目录不可用，请恢复目录后重试")
			return
		}
		dirs := append([]string{}, p.AdditionalDirectories...)
		p.Cwd = record.Cwd
		p.Session = id
		p.AdditionalDirectories = []string{}
		switch record.Provider {
		case model.ProviderCursor:
			p.Tool = "cursor-agent"
			p.Args = []string{"--resume", id}
		case model.ProviderOpenCode:
			p.Tool = "opencode"
			p.Args = []string{"--session", id}
		case model.ProviderPi:
			p.Tool = "pi"
			p.Args = []string{"--session", id}
		default:
			p.Tool = "agy"
			p.Args = []string{"--conversation", id}
		}
		if record.Provider != model.ProviderOpenCode && record.Provider != model.ProviderPi {
			for _, dir := range dirs {
				if !platform.SameWorkspacePath(dir, p.Cwd) {
					p.AdditionalDirectories = append(p.AdditionalDirectories, dir)
					p.Args = append(p.Args, "--add-dir", dir)
				}
			}
		}
		p.Command = platform.DisplayCommand(p.Tool, p.Args, a.Execution.Remote == nil && platform.NativeWindows())
		p.Title = model.ProviderName(record.Provider) + " · " + record.Name
		a.acpIdle.evict(record.ID)
		if err := a.Execution.LaunchSimpleTerminal(p); err != nil {
			httpx.WriteJSON(w, 503, map[string]string{"error": err.Error(), "command": p.Command})
			return
		}
		httpx.WriteJSON(w, 200, map[string]string{"message": "已向终端发送 " + model.ProviderName(record.Provider) + " 启动请求，请在终端中继续对话", "command": p.Command})
		return
	}
	c, err := a.openSessions(r.Context())
	if err != nil {
		httpx.WriteError(w, 503, err.Error())
		return
	}
	s, err := codex.ReadSession(c, id)
	c.Close()
	if err != nil {
		httpx.WriteError(w, 409, "对话暂不可继续："+err.Error())
		return
	}
	if !platform.AbsoluteWorkspacePath(s.Cwd) {
		httpx.WriteError(w, 409, "对话工作目录不是绝对路径")
		return
	}
	if info, err := execution.Stat(ctx, s.Cwd, true); err != nil || !info.IsDir() {
		httpx.WriteError(w, 409, "对话原工作目录不可用，请恢复目录后重试")
		return
	}
	dirs := append([]string{}, p.AdditionalDirectories...)
	if err := a.SaveSession(s, "codex"); err != nil {
		httpx.DbError(w, err)
		return
	}
	if !platform.SameWorkspacePath(p.Cwd, s.Cwd) && !p.ManagedBindings {
		p.Cwd = s.Cwd
	}
	p.Session = id
	if err := a.LaunchConflict(id, p.Cwd); err != nil {
		httpx.WriteError(w, 409, err.Error())
		return
	}
	p.AdditionalDirectories = []string{}
	p.Args = []string{"resume", id, "--cd", p.Cwd}
	for _, dir := range dirs {
		if !platform.SameWorkspacePath(dir, p.Cwd) {
			p.AdditionalDirectories = append(p.AdditionalDirectories, dir)
			p.Args = append(p.Args, "--add-dir", dir)
		}
	}
	p.Command = platform.DisplayCommand("codex", p.Args, a.Execution.ReadOnlySessions && a.Execution.Remote == nil && platform.NativeWindows())
	p.Title = "Codex · " + sessionName(s)
	a.LaunchCodexPlan(w, p)
}
