package app

import (
	"crypto/hmac"
	"crypto/sha256"
	"fmt"
	"net/http"
	"strings"

	"github.com/nite0x/nitra/internal/httpx"
)

// The instance secret authenticates the launcher. Never embed it in a paired page.
func (a *App) browserToken() string {
	h := hmac.New(sha256.New, []byte(a.token))
	h.Write([]byte("nitra-browser-csrf"))
	return fmt.Sprintf("%x", h.Sum(nil))
}

// Match the exact method and pattern chosen by Go's router. New desktop
// capabilities (including WebSocket upgrades) are private by default.
func remoteRoute(mux *http.ServeMux, r *http.Request) bool {
	if id := r.Header.Get("X-Environment-ID"); id != "" && id != "local" {
		return false
	}
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		return false
	}
	_, pattern := mux.Handler(r)
	switch pattern {
	case "/":
		return r.Method == http.MethodGet && !strings.HasPrefix(r.URL.Path, "/api/") && !strings.HasPrefix(r.URL.Path, "/terminal-stream/") && !r.URL.Query().Has("app-terminal")
	case "GET /api/environments", "GET /api/state",
		"GET /api/runs", "GET /api/runs/events", "GET /api/runs/history", "POST /api/runs/state",
		"GET /api/settings/default-agent", "GET /api/settings/conversation-defaults",
		"GET /api/settings/language", "GET /api/settings/appearance", "GET /api/settings/chat-input",
		"GET /api/agents/chat-options", "GET /api/codex/chat-options",
		"GET /api/sessions", "GET /api/sessions/search", "GET /api/sessions/search/messages",
		"GET /api/session-creations/{request}", "POST /api/sessions/new", "POST /api/session-bindings/inspect",
		"GET /api/conversation-drafts", "POST /api/conversation-drafts",
		"GET /api/sessions/{session}/image", "GET /api/sessions/{session}/bindings",
		"GET /api/sessions/{session}/context", "GET /api/sessions/{session}/history", "GET /api/sessions/{session}/history/events",
		"GET /api/sessions/{session}/chat", "GET /api/sessions/{session}/chat/events",
		"POST /api/sessions/{session}/chat", "POST /api/sessions/{session}/chat/stop",
		"POST /api/sessions/{session}/chat/approval", "POST /api/sessions/{session}/chat/question",
		"POST /api/sessions/{session}/chat/steer":
		return true
	}
	return false
}

func (a *App) browserHandler(mux *http.ServeMux) http.Handler {
	scheme := "http"
	if a.browser != nil && a.browser.publicOrigin != "" {
		scheme = "https"
	}
	return httpx.BrowserHandler(a.browserToken(), scheme, func() bool { return a.Execution.ReadOnlySessions }, a.Execution.Closing.Load, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !remoteRoute(mux, r) {
			httpx.WriteError(w, 403, "此操作仅限本机客户端")
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 12<<20)
		mux.ServeHTTP(w, r)
	}))
}
