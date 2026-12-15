package issue

import (
	"database/sql"
	"errors"
	"net/http"

	"github.com/nite0x/nitra/internal/httpx"
)

func (s *Service) RegisterRoutes(mux *http.ServeMux) {
	if s.Plugins != nil {
		s.Plugins.RegisterRoutes(mux)
	}
	mux.HandleFunc("GET /api/issue-providers", func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteJSON(w, 200, map[string]any{"providers": s.Registry.Descriptors()})
	})
	mux.HandleFunc("GET /api/issue-connections", func(w http.ResponseWriter, r *http.Request) {
		v, e := s.Connections(r.Context())
		reply(w, map[string]any{"connections": v}, e)
	})
	mux.HandleFunc("POST /api/issue-connections", s.saveConnectionHandler)
	mux.HandleFunc("PUT /api/issue-connections/{id}", s.saveConnectionHandler)
	mux.HandleFunc("DELETE /api/issue-connections/{id}", func(w http.ResponseWriter, r *http.Request) {
		reply(w, map[string]bool{"ok": true}, s.RemoveConnection(r.Context(), r.PathValue("id")))
	})
	mux.HandleFunc("POST /api/issue-connections/{id}/validate", func(w http.ResponseWriter, r *http.Request) {
		v, e := s.Validate(r.Context(), r.PathValue("id"))
		reply(w, v, e)
	})
	mux.HandleFunc("GET /api/issue-connections/{id}/scopes", func(w http.ResponseWriter, r *http.Request) {
		v, e := s.RemoteScopes(r.Context(), r.PathValue("id"))
		reply(w, map[string]any{"scopes": v}, e)
	})
	mux.HandleFunc("POST /api/issue-connections/{id}/sync", func(w http.ResponseWriter, r *http.Request) {
		started, e := s.StartSync(r.PathValue("id"))
		if e != nil {
			reply(w, nil, e)
			return
		}
		httpx.WriteJSON(w, 202, map[string]bool{"started": started})
	})
	mux.HandleFunc("POST /api/issue-connections/{id}/cancel", func(w http.ResponseWriter, r *http.Request) {
		s.CancelSync(r.PathValue("id"))
		reply(w, map[string]bool{"ok": true}, nil)
	})
	mux.HandleFunc("GET /api/issue-sync-states", func(w http.ResponseWriter, r *http.Request) {
		v, e := s.SyncStates(r.Context())
		reply(w, map[string]any{"sync_states": v}, e)
	})
	mux.HandleFunc("GET /api/issue-scopes", func(w http.ResponseWriter, r *http.Request) {
		v, e := s.Scopes(r.Context(), r.URL.Query().Get("connection_id"))
		reply(w, map[string]any{"scopes": v}, e)
	})
	mux.HandleFunc("POST /api/issue-scopes", func(w http.ResponseWriter, r *http.Request) {
		var v Scope
		if !httpx.Decode(w, r, &v) {
			return
		}
		v, e := s.SaveScope(r.Context(), v)
		reply(w, v, e)
	})
	mux.HandleFunc("DELETE /api/issue-scopes/{id}", func(w http.ResponseWriter, r *http.Request) {
		var connection string
		e := s.Store.DB.QueryRowContext(r.Context(), "SELECT connection_id FROM issue_source_scopes WHERE id=?", r.PathValue("id")).Scan(&connection)
		if e == nil {
			_, e = s.Store.DB.ExecContext(r.Context(), "UPDATE issue_source_scopes SET enabled=0 WHERE id=?", r.PathValue("id"))
			s.CancelSync(connection)
		}
		reply(w, map[string]bool{"ok": true}, e)
	})
	mux.HandleFunc("GET /api/issues", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		v, e := s.Search(r.Context(), Filter{Search: q.Get("search"), Provider: q.Get("provider"), Status: q.Get("status"), Assignee: q.Get("assignee"), Priority: q.Get("priority"), Scope: q.Get("scope"), Project: q.Get("project"), Linked: q.Get("linked")})
		if e != nil {
			reply(w, nil, e)
			return
		}
		states, e := s.SyncStates(r.Context())
		reply(w, map[string]any{"issues": v, "sync_states": states}, e)
	})
	mux.HandleFunc("GET /api/issues/{id}", func(w http.ResponseWriter, r *http.Request) {
		v, e := s.Get(r.Context(), r.PathValue("id"))
		reply(w, v, e)
	})
	mux.HandleFunc("POST /api/issues/{id}/refresh", func(w http.ResponseWriter, r *http.Request) {
		v, e := s.Refresh(r.Context(), r.PathValue("id"))
		reply(w, v, e)
	})
	mux.HandleFunc("GET /api/issues/{id}/comments", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if r.URL.Query().Get("refresh") == "true" {
			v, e := s.Comments(r.Context(), id)
			if e == nil {
				reply(w, map[string]any{"comments": v, "cached": false}, nil)
				return
			}
			cached, cacheErr := s.CachedComments(r.Context(), id)
			if cacheErr != nil {
				reply(w, nil, cacheErr)
				return
			}
			reply(w, map[string]any{"comments": cached, "cached": true, "error": safeError(e)}, nil)
			return
		}
		v, e := s.CachedComments(r.Context(), id)
		reply(w, map[string]any{"comments": v, "cached": true}, e)
	})
	mux.HandleFunc("GET /api/issues/{id}/capabilities", func(w http.ResponseWriter, r *http.Request) {
		v, e := s.DeliveryCapabilities(r.Context(), r.PathValue("id"))
		reply(w, map[string]any{"capabilities": v}, e)
	})
}
func (s *Service) saveConnectionHandler(w http.ResponseWriter, r *http.Request) {
	var input struct {
		ProviderID          string         `json:"provider_id"`
		Name                string         `json:"name"`
		CredentialRef       string         `json:"credential_ref"`
		Token               string         `json:"token"`
		Enabled             *bool          `json:"enabled"`
		AllowWrite          bool           `json:"allow_write"`
		SyncIntervalSeconds *int           `json:"sync_interval_seconds"`
		Config              map[string]any `json:"config"`
	}
	if !httpx.Decode(w, r, &input) {
		return
	}
	enabled := true
	if input.Enabled != nil {
		enabled = *input.Enabled
	}
	interval := 300
	if input.SyncIntervalSeconds != nil {
		interval = *input.SyncIntervalSeconds
	}
	v, e := s.SaveConnection(r.Context(), Connection{ID: r.PathValue("id"), ProviderID: input.ProviderID, Name: input.Name, CredentialRef: input.CredentialRef, Enabled: enabled, AllowWrite: input.AllowWrite, SyncIntervalSeconds: interval, Config: input.Config}, input.Token)
	reply(w, v, e)
}
func reply(w http.ResponseWriter, v any, err error) {
	if err == nil {
		httpx.WriteJSON(w, 200, v)
		return
	}
	status := 400
	var pe *ProviderError
	if errors.Is(err, sql.ErrNoRows) {
		status = 404
	} else if errors.As(err, &pe) {
		status = pe.Status
		if status < 400 || status > 599 {
			status = 502
		}
	}
	httpx.WriteError(w, status, safeError(err))
}
