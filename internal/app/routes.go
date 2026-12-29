package app

import (
	"context"
	"crypto/subtle"
	"net/http"

	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/overview"
	"github.com/nite0x/nitra/internal/platform"
	"github.com/nite0x/nitra/web"
)

func (a *App) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Nitra-Instance")), []byte(a.token)) != 1 {
			httpx.WriteError(w, 403, "实例认证失败")
			return
		}
		info := a.desktopInfo("")
		info.Token = "" // Instance credentials never travel in the health response.
		httpx.WriteJSON(w, 200, info)
	})
	mux.HandleFunc("POST /api/service/pair", a.pairHandler)
	if a.shutdown != nil {
		mux.HandleFunc("POST /api/service/stop", a.stopServiceHandler)
	}
	if a.environments != nil {
		mux.HandleFunc("GET /api/environments", a.environments.listHandler)
		mux.HandleFunc("POST /api/environments", a.environments.addHandler)
		mux.HandleFunc("POST /api/environments/{environment}/reconnect", a.environments.reconnectHandler)
	}
	mux.Handle("GET /api/state", overview.New(a.Execution, a.Projects))
	mux.HandleFunc("POST /api/dialogs/directory", a.pickDirectoryHandler)
	mux.HandleFunc("POST /api/files/open", a.openWorkspaceFileHandler)
	mux.HandleFunc("GET /api/project-inventory", a.projectInventoryHandler)
	mux.HandleFunc("POST /api/issues/open-linear", func(w http.ResponseWriter, r *http.Request) {
		if isBrowserRequest(r) {
			httpx.WriteError(w, http.StatusForbidden, "请在浏览器中打开 Linear")
			return
		}
		if err := platform.OpenExternal("https://linear.app/"); err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "无法打开 Linear")
			return
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
	})
	mux.HandleFunc("POST /api/cursor/open-usage", func(w http.ResponseWriter, r *http.Request) {
		if isBrowserRequest(r) {
			httpx.WriteError(w, http.StatusForbidden, "请在浏览器中打开 Cursor 用量页")
			return
		}
		if err := platform.OpenExternal("https://cursor.com/dashboard/usage"); err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "无法打开 Cursor 用量页")
			return
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
	})
	mux.HandleFunc("GET /api/settings/language", a.languageHandler)
	mux.HandleFunc("PUT /api/settings/language", a.languageHandler)
	mux.HandleFunc("GET /api/settings/appearance", a.appearanceHandler)
	mux.HandleFunc("PUT /api/settings/appearance", a.appearanceHandler)
	mux.HandleFunc("PUT /api/settings/conversation-project-order", a.saveConversationProjectOrder)
	mux.HandleFunc("GET /api/settings/pane-layout", a.paneLayoutHandler)
	mux.HandleFunc("PUT /api/settings/pane-layout", a.paneLayoutHandler)
	mux.HandleFunc("GET /api/settings/chat-input", a.chatInputHandler)
	mux.HandleFunc("PUT /api/settings/chat-input", a.chatInputHandler)
	mux.HandleFunc("GET /api/settings/background", a.backgroundSettingsHandler)
	mux.HandleFunc("PUT /api/settings/background", a.backgroundSettingsHandler)
	mux.HandleFunc("POST /api/settings/background/open", a.openBrowserHandler)
	mux.HandleFunc("GET /api/settings/browser-access", a.browserAccessHandler)
	mux.HandleFunc("PUT /api/settings/browser-access", a.browserAccessHandler)
	mux.HandleFunc("GET "+remoteMCPSettingsPath, a.remoteMCPSettingsHandler)
	mux.HandleFunc("PUT "+remoteMCPSettingsPath, a.remoteMCPSettingsHandler)
	mux.HandleFunc("GET "+mcpSettingsPath, a.mcpSettingsHandler)
	mux.HandleFunc("POST "+mcpSettingsPath, a.mcpSettingsHandler)
	mux.HandleFunc("POST "+memoryCallPath, a.memoryCallHandler)
	if a.voice != nil {
		a.voiceRoutes(mux)
	}
	a.Projects.RegisterRoutes(mux)
	a.Sessions.RegisterRoutes(mux)
	a.Execution.RegisterRoutes(mux)
	if a.Issues != nil {
		a.Issues.RegisterRoutes(mux)
	}
	if a.Tasks != nil {
		a.Tasks.RegisterRoutes(mux)
		a.registerTaskExecutionRoutes(mux)
		mux.HandleFunc("POST "+taskCallPath, a.taskCallHandler)
	}
	a.registerAssistantRoutes(mux)
	a.terminalRoutes(mux)
	a.backgroundRoutes(mux)
	mux.HandleFunc("GET /api/runs", a.runsHandler)
	mux.HandleFunc("GET /api/runs/events", a.Sessions.RunEventsHandler)
	mux.HandleFunc("GET /api/runs/history", a.Sessions.RunHistory)
	mux.HandleFunc("POST /api/runs/state", a.Sessions.RunStateHandler)
	mux.HandleFunc("POST /api/runs/review", a.Sessions.ReviewRunHandler)
	mux.Handle("/", a.assetsHandler())
	local, remote := a.secureHandler(mux), a.browserHandler(mux)
	return httpx.Diagnostics(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isBrowserRequest(r) {
			remote.ServeHTTP(w, r)
			return
		}
		local.ServeHTTP(w, r)
	}))
}

func (a *App) assetsHandler() http.Handler {
	assets := func(token string, remote bool) http.Handler {
		return web.Handler(token, a.Execution.ReadOnlySessions, func() web.UISettings {
			prefs := web.UISettings{Remote: remote,
				Language: a.uiLanguage(), ColorTheme: a.uiColorTheme(), ComposerActivity: a.composerActivity(), SendShortcut: a.uiSendShortcut(),
				ConversationProjectOrder: a.conversationProjectOrder(),
			}
			if !remote {
				prefs.PaneLayout = a.savedPaneLayout(context.Background(), defaultPaneLayoutCtx)
				prefs.HostFileActions = a.canOpenWorkspaceFile
			}
			return prefs
		})
	}
	local, remote := assets(a.token, false), assets(a.browserToken(), true)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isBrowserRequest(r) {
			remote.ServeHTTP(w, r)
			return
		}
		local.ServeHTTP(w, r)
	})
}
