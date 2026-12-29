package app

import (
	"context"
	"net/http"
	"strings"

	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
)

func (a *App) secureHandler(next http.Handler) http.Handler {
	return httpx.LocalHandler(a.token, func() bool { return a.Execution.ReadOnlySessions }, a.Execution.Closing.Load, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if a.Execution.Remote != nil {
			r = r.WithContext(execution.WithClient(r.Context(), a.Execution.Remote))
		}
		if r.URL.Path != "/api/settings/agent-instructions" && a.environments != nil && strings.HasPrefix(r.URL.Path, "/api/") && !strings.HasPrefix(r.URL.Path, "/api/environments") && !strings.HasPrefix(r.URL.Path, "/api/voice/") && !strings.HasPrefix(r.URL.Path, "/api/assistant/") && r.URL.Path != "/api/project-inventory" && r.URL.Path != "/api/dialogs/directory" && r.URL.Path != "/api/settings/language" && r.URL.Path != "/api/settings/chat-input" && r.URL.Path != "/api/settings/browser-access" && r.URL.Path != remoteMCPSettingsPath && r.URL.Path != mcpSettingsPath {
			if id := r.Header.Get("X-Environment-ID"); id != "" && id != "local" {
				app, err := a.environments.get(id)
				if err != nil {
					httpx.WriteError(w, 503, err.Error())
					return
				}
				if r.URL.Path == "/api/runs" {
					r = r.WithContext(context.WithValue(r.Context(), runOriginKey{}, runOrigin{a.Assistant, id}))
				}
				app.handler().ServeHTTP(w, r)
				return
			}
		}
		next.ServeHTTP(w, r)
	}))
}
