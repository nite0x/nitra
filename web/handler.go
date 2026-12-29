package web

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"html"
	"net/http"
	"strings"
)

type UISettings struct {
	Remote                   bool
	ComposerActivity         string
	Language                 string
	ColorTheme               string
	SendShortcut             string
	ConversationProjectOrder []string
	PaneLayout               string
	HostFileActions          func(*http.Request) bool
}

// ValidColorTheme reports whether a saved appearance choice may be written into
// the page bootstrap. "system" is resolved in the browser from prefers-color-scheme.
func ValidColorTheme(theme string) bool {
	switch theme {
	case "mint", "classic", "light", "dark", "system":
		return true
	}
	return false
}

func BrowserLogin(w http.ResponseWriter, language string, failed bool) {
	if language != "en" && language != "zh-CN" {
		language = "system"
	}
	b, _ := Assets.ReadFile("browser-login.html")
	page := strings.ReplaceAll(string(b), "__UI_LANGUAGE__", language)
	hidden := "hidden"
	if failed {
		hidden = ""
	}
	page = strings.ReplaceAll(page, "__LOGIN_ERROR_HIDDEN__", hidden)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if failed {
		w.WriteHeader(http.StatusUnauthorized)
	}
	_, _ = w.Write([]byte(page))
}

func Handler(token string, readOnly bool, settings ...func() UISettings) http.Handler {
	static := http.FileServer(http.FS(Assets))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			static.ServeHTTP(w, r)
			return
		}
		if r.Method != http.MethodGet {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		pageName := "app.html"
		if r.URL.Query().Get("app-page") != "" {
			pageName = "index.html"
			// Only the internal application page may be framed by this origin.
			// The outer window retains frame-ancestors 'none'.
			w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'")
		}
		styleNonce := ""
		if pageName == "app.html" || (r.URL.Query().Get("app-page") != "" && r.URL.Query().Get("app-terminal") == "1") {
			if r.URL.Query().Get("app-page") != "" && r.URL.Query().Get("app-terminal") == "1" {
				pageName = "terminal.html"
			}
			var random [18]byte
			if _, err := rand.Read(random[:]); err != nil {
				http.Error(w, "无法创建页面", 500)
				return
			}
			styleNonce = base64.StdEncoding.EncodeToString(random[:])
			ancestors := "'none'"
			if pageName == "terminal.html" {
				ancestors = "'self'"
			}
			// WKWebView does not consistently match ws: URLs with connect-src
			// 'self'. Allow only this loopback host explicitly for terminal I/O.
			w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'nonce-"+styleNonce+"'; img-src 'self' data: blob:; connect-src 'self' ws://"+r.Host+"; frame-ancestors "+ancestors+"; base-uri 'none'; form-action 'self'")
		}
		b, _ := Assets.ReadFile(pageName)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		page := strings.ReplaceAll(string(b), "__CSRF_TOKEN__", token)
		choice := "system"
		theme := "mint"
		var activity string
		sendShortcut := "enter"
		var projectOrder []string
		var paneLayout string
		fileActions := ""
		if len(settings) > 0 {
			preferences := settings[0]()
			if preferences.Remote {
				page = strings.Replace(page, "data-workhub-desktop", `data-workhub-desktop data-nitra-remote="true"`, 1)
			}
			activity = preferences.ComposerActivity
			if preferences.Language == "en" || preferences.Language == "zh-CN" {
				choice = preferences.Language
			}
			if ValidColorTheme(preferences.ColorTheme) {
				theme = preferences.ColorTheme
			}
			if preferences.SendShortcut == "ctrlEnter" {
				sendShortcut = preferences.SendShortcut
			}
			projectOrder = preferences.ConversationProjectOrder
			paneLayout = preferences.PaneLayout
			if preferences.HostFileActions != nil && preferences.HostFileActions(r) {
				fileActions = "finder"
			}
		}
		page = strings.ReplaceAll(page, "__UI_LANGUAGE__", choice)
		page = strings.ReplaceAll(page, "__UI_COLOR_THEME__", theme)
		page = strings.ReplaceAll(page, "__UI_SEND_SHORTCUT__", sendShortcut)
		page = strings.ReplaceAll(page, "__HOST_FILE_ACTIONS__", fileActions)
		page = strings.ReplaceAll(page, "__STYLE_NONCE__", styleNonce)
		page = strings.ReplaceAll(page, "__UI_COMPOSER_ACTIVITY__", html.EscapeString(activity))
		mode := "interactive"
		if readOnly {
			mode = "read-only"
			page = strings.ReplaceAll(page, `<script src="/features/sessions/session-chat.js" defer></script>`, "")
			page = strings.ReplaceAll(page, `<script src="/features/sessions/session-create.js" defer></script>`, "")
		}
		page = strings.ReplaceAll(page, "__SESSION_MODE__", mode)
		if pageName == "index.html" || pageName == "app.html" {
			order, _ := json.Marshal(projectOrder)
			page = strings.ReplaceAll(page, "__CONVERSATION_PROJECT_ORDER__", html.EscapeString(string(order)))
		}
		if pageName == "app.html" {
			page = strings.ReplaceAll(page, "__PANE_LAYOUT__", html.EscapeString(paneLayout))
		}
		_, _ = w.Write([]byte(page))
	})
}
