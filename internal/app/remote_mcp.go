package app

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/modelcontextprotocol/go-sdk/oauthex"

	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
)

const (
	remoteMCPSettingsPath = "/api/settings/remote-mcp"
	remoteMCPDefaultPort  = 4319
	remoteMCPConfigFile   = "remote-mcp.json"
	remoteMCPStateFile    = "remote-mcp-oauth.json"
	remoteMCPCSRFCookie   = "nitra_remote_mcp_oauth"

	remoteMCPScopeRead   = "nitra:read"
	remoteMCPScopeManage = "nitra:manage"
	remoteMCPScopeEdit   = "nitra:edit"

	remoteMCPAccessTTL  = time.Hour
	remoteMCPRefreshTTL = 30 * 24 * time.Hour
	remoteMCPCodeTTL    = 5 * time.Minute
	remoteMCPPendingTTL = 10 * time.Minute
	remoteMCPMaxClients = 64
	remoteMCPMaxTokens  = 64
)

type remoteMCPConfig struct {
	Enabled     bool   `json:"enabled"`
	Port        int    `json:"port"`
	PublicURL   string `json:"public_url"`
	Code        string `json:"code"`
	AllowManage bool   `json:"allow_manage"`
	AllowEdit   bool   `json:"allow_edit"`
}

type remoteMCPClient struct {
	ClientID     string   `json:"client_id"`
	ClientName   string   `json:"client_name,omitempty"`
	RedirectURIs []string `json:"redirect_uris"`
	IssuedAt     int64    `json:"issued_at"`
}

type remoteMCPTokenRecord struct {
	ClientID  string    `json:"client_id"`
	Scopes    []string  `json:"scopes"`
	Resource  string    `json:"resource,omitempty"`
	ExpiresAt time.Time `json:"expires_at"`
	CreatedAt time.Time `json:"created_at"`
}

type remoteMCPPersistedState struct {
	Clients  map[string]remoteMCPClient      `json:"clients"`
	Access   map[string]remoteMCPTokenRecord `json:"access"`
	Refreshes map[string]remoteMCPTokenRecord `json:"refreshes"`
}

type remoteMCPPendingAuth struct {
	ClientID      string
	ClientName    string
	RedirectURI   string
	State         string
	CodeChallenge string
	Resource      string
	Scopes        []string
	CSRF          string
	Attempts      int
	ExpiresAt     time.Time
}

type remoteMCPAuthCode struct {
	ClientID      string
	RedirectURI   string
	CodeChallenge string
	Resource      string
	Scopes        []string
	ExpiresAt     time.Time
}

type remoteMCPAccess struct {
	mu        sync.Mutex
	app       *App
	config    remoteMCPConfig
	listener  net.Listener
	server    *http.Server
	mcpHTTP   *mcp.StreamableHTTPHandler
	clients   map[string]remoteMCPClient
	access    map[string]remoteMCPTokenRecord
	refreshes map[string]remoteMCPTokenRecord
	pending   map[string]remoteMCPPendingAuth
	codes     map[string]remoteMCPAuthCode
	lastError string
	closed    bool
}

func newRemoteMCPAccess(a *App) *remoteMCPAccess {
	r := &remoteMCPAccess{
		app: a,
		config: remoteMCPConfig{
			Port:        remoteMCPDefaultPort,
			AllowManage: true,
			AllowEdit:   false,
		},
		clients:   map[string]remoteMCPClient{},
		access:    map[string]remoteMCPTokenRecord{},
		refreshes: map[string]remoteMCPTokenRecord{},
		pending:   map[string]remoteMCPPendingAuth{},
		codes:     map[string]remoteMCPAuthCode{},
	}
	raw, err := os.ReadFile(filepath.Join(a.Execution.DataDir, remoteMCPConfigFile))
	if err == nil {
		if err := json.Unmarshal(raw, &r.config); err != nil {
			r.lastError = "无法读取远程 MCP 设置"
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		r.lastError = "无法读取远程 MCP 设置"
	}
	if r.config.Port == 0 {
		r.config.Port = remoteMCPDefaultPort
	}
	if rawState, err := os.ReadFile(filepath.Join(a.Execution.DataDir, remoteMCPStateFile)); err == nil {
		var persisted remoteMCPPersistedState
		if json.Unmarshal(rawState, &persisted) == nil {
			if persisted.Clients != nil {
				r.clients = persisted.Clients
			}
			if persisted.Access != nil {
				r.access = persisted.Access
			}
			if persisted.Refreshes != nil {
				r.refreshes = persisted.Refreshes
			}
			r.pruneLocked(time.Now())
		}
	}
	return r
}

func normalizeRemoteMCPPublicURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", nil
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", errors.New("公网地址格式无效，请填写如 https://nitra-mcp.example.com")
	}
	scheme := strings.ToLower(u.Scheme)
	hostOnly := u.Hostname()
	localHost := hostOnly == "localhost" || (net.ParseIP(hostOnly) != nil && net.ParseIP(hostOnly).IsLoopback())
	if scheme != "https" && !(scheme == "http" && localHost) {
		return "", errors.New("公网地址必须使用 https://（仅本机调试允许 http://127.0.0.1 或 http://localhost）")
	}
	cleanPath := strings.TrimRight(u.Path, "/")
	if cleanPath != "" && cleanPath != "/mcp" {
		return "", errors.New("公网地址请填写根域名（或以 /mcp 结尾），不要包含其他子路径")
	}
	return scheme + "://" + strings.ToLower(u.Host), nil
}

func (r *remoteMCPAccess) restore() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.lastError != "" {
		return errors.New(r.lastError)
	}
	if !r.config.Enabled {
		return nil
	}
	pub, err := normalizeRemoteMCPPublicURL(r.config.PublicURL)
	if err != nil || pub == "" || r.config.Code == "" || r.config.Port < 1024 || r.config.Port > 65535 {
		r.lastError = "远程 MCP 设置无效，请重新保存"
		return errors.New(r.lastError)
	}
	r.config.PublicURL = pub
	l, err := r.listen(r.config.Port)
	if err != nil {
		r.lastError = err.Error()
		return err
	}
	r.startLocked(l)
	return nil
}

func (r *remoteMCPAccess) listen(port int) (net.Listener, error) {
	l, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		return nil, fmt.Errorf("无法启动远程 MCP 监听（127.0.0.1:%d）：%w", port, err)
	}
	return l, nil
}

func (r *remoteMCPAccess) startLocked(l net.Listener) {
	r.mcpHTTP = mcp.NewStreamableHTTPHandler(func(_ *http.Request) *mcp.Server {
		return r.newMCPServer()
	}, &mcp.StreamableHTTPOptions{
		SessionTimeout:             30 * time.Minute,
		DisableLocalhostProtection: true,
		MaxRequestBodyBytes:        1 << 20,
	})
	srv := &http.Server{
		Handler:           r.handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
	}
	r.listener, r.server = l, srv
	go func() {
		err := srv.Serve(l)
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.server == srv {
			r.listener, r.server = nil, nil
			if err != nil && !errors.Is(err, http.ErrServerClosed) {
				r.lastError = err.Error()
			}
		}
	}()
}

type remoteMCPUpdate struct {
	Enabled        bool   `json:"enabled"`
	Port           int    `json:"port"`
	PublicURL      string `json:"public_url"`
	AllowManage    *bool  `json:"allow_manage,omitempty"`
	AllowEdit      *bool  `json:"allow_edit,omitempty"`
	RegenerateCode bool   `json:"regenerate_code"`
	RevokeTokens   bool   `json:"revoke_tokens"`
}

func (r *remoteMCPAccess) configure(ctx context.Context, in remoteMCPUpdate) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return errors.New("后台正在退出")
	}
	if in.Port < 1024 || in.Port > 65535 {
		return errors.New("端口必须在 1024 到 65535 之间")
	}
	pub, err := normalizeRemoteMCPPublicURL(in.PublicURL)
	if err != nil {
		return err
	}
	if in.Enabled && pub == "" {
		return errors.New("启用远程 MCP 前请填写公网 HTTPS 地址（例如 https://nitra-mcp.example.com）")
	}
	allowManage := r.config.AllowManage
	if in.AllowManage != nil {
		allowManage = *in.AllowManage
	}
	allowEdit := r.config.AllowEdit
	if in.AllowEdit != nil {
		allowEdit = *in.AllowEdit
	}
	if !allowManage {
		allowEdit = false
	}
	cfg := remoteMCPConfig{
		Enabled:     in.Enabled,
		Port:        in.Port,
		PublicURL:   pub,
		Code:        r.config.Code,
		AllowManage: allowManage,
		AllowEdit:   allowEdit,
	}
	if cfg.Code == "" || in.RegenerateCode {
		cfg.Code = rand.Text()
	}
	var replacement net.Listener
	if cfg.Enabled && (r.listener == nil || r.config.Port != cfg.Port) {
		replacement, err = r.listen(cfg.Port)
		if err != nil {
			return err
		}
	}
	raw, err := json.Marshal(cfg)
	if err == nil {
		err = ctx.Err()
	}
	if err == nil {
		err = r.saveFileLocked(remoteMCPConfigFile, raw)
	}
	if err != nil {
		if replacement != nil {
			_ = replacement.Close()
		}
		return fmt.Errorf("保存远程 MCP 设置失败：%w", err)
	}
	revoke := in.RegenerateCode || in.RevokeTokens || !cfg.Enabled || cfg.PublicURL != r.config.PublicURL
	r.config, r.lastError = cfg, ""
	if revoke {
		r.revokeTokensLocked()
	}
	if !cfg.Enabled || replacement != nil {
		if r.server != nil {
			_ = r.server.Close()
		}
		r.server, r.listener = nil, nil
	}
	if replacement != nil {
		r.startLocked(replacement)
	}
	return nil
}

func (r *remoteMCPAccess) revokeTokensLocked() {
	r.access = map[string]remoteMCPTokenRecord{}
	r.refreshes = map[string]remoteMCPTokenRecord{}
	r.codes = map[string]remoteMCPAuthCode{}
	r.pending = map[string]remoteMCPPendingAuth{}
	_ = r.saveStateLocked()
}

func (r *remoteMCPAccess) saveFileLocked(name string, raw []byte) error {
	f, err := os.CreateTemp(r.app.Execution.DataDir, "."+name+"-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_ = f.Chmod(0600)
	_, err = f.Write(raw)
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), filepath.Join(r.app.Execution.DataDir, name))
}

func (r *remoteMCPAccess) saveStateLocked() error {
	raw, err := json.Marshal(remoteMCPPersistedState{
		Clients:   r.clients,
		Access:    r.access,
		Refreshes: r.refreshes,
	})
	if err != nil {
		return err
	}
	return r.saveFileLocked(remoteMCPStateFile, raw)
}

func (r *remoteMCPAccess) pruneLocked(now time.Time) {
	for k, v := range r.access {
		if now.After(v.ExpiresAt) {
			delete(r.access, k)
		}
	}
	for k, v := range r.refreshes {
		if now.After(v.ExpiresAt) {
			delete(r.refreshes, k)
		}
	}
	for k, v := range r.codes {
		if now.After(v.ExpiresAt) {
			delete(r.codes, k)
		}
	}
	for k, v := range r.pending {
		if now.After(v.ExpiresAt) {
			delete(r.pending, k)
		}
	}
}

func (r *remoteMCPAccess) close() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
	if r.server != nil {
		_ = r.server.Close()
	}
	r.server, r.listener = nil, nil
}

func (r *remoteMCPAccess) supportedScopesLocked() []string {
	scopes := []string{remoteMCPScopeRead}
	if r.config.AllowManage {
		scopes = append(scopes, remoteMCPScopeManage)
		if r.config.AllowEdit {
			scopes = append(scopes, remoteMCPScopeEdit)
		}
	}
	return scopes
}

func (a *App) remoteMCPSettingsHandler(w http.ResponseWriter, r *http.Request) {
	if a.remoteMCP == nil {
		httpx.WriteError(w, http.StatusServiceUnavailable, "请在主机上的 Nitra 中配置远程 MCP")
		return
	}
	canManage := !isBrowserRequest(r) && a.Execution.Remote == nil
	if r.Method == http.MethodPut {
		if !canManage {
			httpx.WriteError(w, http.StatusForbidden, "请在主机上的 Nitra 中配置远程 MCP")
			return
		}
		var in remoteMCPUpdate
		if !httpx.DecodeLimit(w, r, &in, 8192) {
			return
		}
		if err := a.remoteMCP.configure(r.Context(), in); err != nil {
			httpx.WriteError(w, http.StatusConflict, err.Error())
			return
		}
	}
	rm := a.remoteMCP
	rm.mu.Lock()
	defer rm.mu.Unlock()
	rm.pruneLocked(time.Now())
	code := ""
	if canManage && rm.config.Enabled {
		code = rm.config.Code
	}
	mcpURL := ""
	if rm.config.PublicURL != "" {
		mcpURL = rm.config.PublicURL + "/mcp"
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"can_manage":    canManage,
		"enabled":       rm.config.Enabled,
		"port":          rm.config.Port,
		"public_url":    rm.config.PublicURL,
		"mcp_url":       mcpURL,
		"local_target":  "http://127.0.0.1:" + strconv.Itoa(rm.config.Port),
		"allow_manage":  rm.config.AllowManage,
		"allow_edit":    rm.config.AllowEdit,
		"code":          code,
		"running":       rm.server != nil,
		"error":         rm.lastError,
		"active_tokens": len(rm.access),
	})
}

func (r *remoteMCPAccess) allowedHost(req *http.Request, cfg remoteMCPConfig) bool {
	host := strings.ToLower(strings.TrimSpace(req.Host))
	if host == "" {
		return false
	}
	portStr := strconv.Itoa(cfg.Port)
	if host == "127.0.0.1:"+portStr || host == "localhost:"+portStr || host == "[::1]:"+portStr ||
		host == "127.0.0.1" || host == "localhost" || host == "[::1]" {
		return true
	}
	if cfg.PublicURL != "" {
		if u, err := url.Parse(cfg.PublicURL); err == nil {
			pubHost := strings.ToLower(u.Host)
			pubHostname := strings.ToLower(u.Hostname())
			if host == pubHost || (u.Scheme == "https" && (host == pubHostname || host == pubHostname+":443")) {
				return true
			}
		}
	}
	return false
}

func (r *remoteMCPAccess) handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		r.mu.Lock()
		cfg := r.config
		enabled := cfg.Enabled && !r.closed
		scopes := r.supportedScopesLocked()
		mcpHTTP := r.mcpHTTP
		r.mu.Unlock()

		w.Header().Set("X-Content-Type-Options", "nosniff")
		if !enabled {
			httpx.WriteError(w, http.StatusServiceUnavailable, "远程 MCP 已关闭")
			return
		}
		if !r.allowedHost(req, cfg) {
			httpx.WriteError(w, http.StatusForbidden, "不允许的访问主机")
			return
		}

		switch req.URL.Path {
		case "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp":
			meta := &oauthex.ProtectedResourceMetadata{
				Resource:               cfg.PublicURL + "/mcp",
				AuthorizationServers:   []string{cfg.PublicURL},
				BearerMethodsSupported: []string{"header"},
				ScopesSupported:        scopes,
				ResourceName:           "Nitra Remote MCP",
			}
			auth.ProtectedResourceMetadataHandler(meta).ServeHTTP(w, req)
			return
		case "/.well-known/oauth-authorization-server", "/.well-known/openid-configuration":
			r.serveAuthServerMetadata(w, req, cfg, scopes)
			return
		case "/oauth/register":
			r.handleRegister(w, req)
			return
		case "/oauth/authorize":
			r.handleAuthorize(w, req, cfg, scopes)
			return
		case "/oauth/token":
			r.handleToken(w, req, cfg)
			return
		case "/mcp":
			if req.Method == http.MethodOptions {
				writeRemoteMCPCORS(w, "GET, POST, DELETE, OPTIONS")
				w.WriteHeader(http.StatusNoContent)
				return
			}
			writeRemoteMCPCORS(w, "GET, POST, DELETE, OPTIONS")
			protected := auth.RequireBearerToken(r.verifyBearerToken, &auth.RequireBearerTokenOptions{
				ResourceMetadataURL: cfg.PublicURL + "/.well-known/oauth-protected-resource",
				Scopes:              []string{remoteMCPScopeRead},
				ClockSkew:           30 * time.Second,
			})(mcpHTTP)
			protected.ServeHTTP(w, req)
			return
		default:
			http.NotFound(w, req)
			return
		}
	})
}

func writeRemoteMCPCORS(w http.ResponseWriter, methods string) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", methods)
	w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version")
	w.Header().Set("Access-Control-Expose-Headers", "Mcp-Session-Id, WWW-Authenticate")
}

func (r *remoteMCPAccess) serveAuthServerMetadata(w http.ResponseWriter, req *http.Request, cfg remoteMCPConfig, scopes []string) {
	writeRemoteMCPCORS(w, "GET, OPTIONS")
	if req.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if req.Method != http.MethodGet {
		w.Header().Set("Allow", "GET, OPTIONS")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"issuer":                                     cfg.PublicURL,
		"authorization_endpoint":                     cfg.PublicURL + "/oauth/authorize",
		"token_endpoint":                             cfg.PublicURL + "/oauth/token",
		"registration_endpoint":                      cfg.PublicURL + "/oauth/register",
		"response_types_supported":                   []string{"code"},
		"grant_types_supported":                      []string{"authorization_code", "refresh_token"},
		"code_challenge_methods_supported":           []string{"S256"},
		"token_endpoint_auth_methods_supported":      []string{"none"},
		"scopes_supported":                           scopes,
		"authorization_response_iss_parameter_supported": true,
	})
}

func validOAuthRedirectURI(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" || u.User != nil || u.Fragment != "" {
		return false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme == "https" {
		return true
	}
	if scheme == "http" {
		host := strings.ToLower(u.Hostname())
		return host == "localhost" || (net.ParseIP(host) != nil && net.ParseIP(host).IsLoopback())
	}
	return false
}

func (r *remoteMCPAccess) handleRegister(w http.ResponseWriter, req *http.Request) {
	writeRemoteMCPCORS(w, "POST, OPTIONS")
	if req.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if req.Method != http.MethodPost {
		w.Header().Set("Allow", "POST, OPTIONS")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var in struct {
		ClientName              string   `json:"client_name"`
		RedirectURIs            []string `json:"redirect_uris"`
		TokenEndpointAuthMethod string   `json:"token_endpoint_auth_method"`
	}
	if !httpx.DecodeLimit(w, req, &in, 16*1024) {
		return
	}
	if len(in.RedirectURIs) == 0 || len(in.RedirectURIs) > 8 {
		writeOAuthError(w, http.StatusBadRequest, "invalid_redirect_uri", "provide 1 to 8 valid redirect_uris")
		return
	}
	cleanURIs := make([]string, 0, len(in.RedirectURIs))
	for _, raw := range in.RedirectURIs {
		trimmed := strings.TrimSpace(raw)
		if !validOAuthRedirectURI(trimmed) {
			writeOAuthError(w, http.StatusBadRequest, "invalid_redirect_uri", "redirect_uri must use https:// or localhost http://")
			return
		}
		if !slices.Contains(cleanURIs, trimmed) {
			cleanURIs = append(cleanURIs, trimmed)
		}
	}
	if in.TokenEndpointAuthMethod != "" && in.TokenEndpointAuthMethod != "none" {
		writeOAuthError(w, http.StatusBadRequest, "invalid_client_metadata", "only public PKCE clients (token_endpoint_auth_method=none) are supported")
		return
	}
	name := strings.TrimSpace(in.ClientName)
	if len(name) > 120 {
		name = name[:120]
	}
	if name == "" {
		name = "MCP Client"
	}
	client := remoteMCPClient{
		ClientID:     "nitra-" + rand.Text(),
		ClientName:   name,
		RedirectURIs: cleanURIs,
		IssuedAt:     time.Now().Unix(),
	}
	r.mu.Lock()
	if len(r.clients) >= remoteMCPMaxClients {
		var oldestID string
		var oldestTime int64
		for id, c := range r.clients {
			if oldestID == "" || c.IssuedAt < oldestTime {
				oldestID, oldestTime = id, c.IssuedAt
			}
		}
		if oldestID != "" {
			delete(r.clients, oldestID)
		}
	}
	r.clients[client.ClientID] = client
	_ = r.saveStateLocked()
	r.mu.Unlock()

	w.Header().Set("Cache-Control", "no-store")
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{
		"client_id":                  client.ClientID,
		"client_id_issued_at":        client.IssuedAt,
		"client_name":                client.ClientName,
		"redirect_uris":              client.RedirectURIs,
		"grant_types":                []string{"authorization_code", "refresh_token"},
		"response_types":             []string{"code"},
		"token_endpoint_auth_method": "none",
	})
}

func matchesRemoteMCPResource(resource, publicURL string) bool {
	res := strings.TrimRight(strings.TrimSpace(resource), "/")
	if res == "" {
		return true
	}
	pub := strings.TrimRight(publicURL, "/")
	return strings.EqualFold(res, pub) || strings.EqualFold(res, pub+"/mcp")
}

func negotiateRemoteMCPScopes(requested string, supported []string) []string {
	fields := strings.Fields(requested)
	if len(fields) == 0 {
		return append([]string{}, supported...)
	}
	var out []string
	for _, s := range fields {
		if slices.Contains(supported, s) && !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	if len(out) == 0 {
		return append([]string{}, supported...)
	}
	return out
}

func (r *remoteMCPAccess) handleAuthorize(w http.ResponseWriter, req *http.Request, cfg remoteMCPConfig, supportedScopes []string) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "same-origin")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")

	switch req.Method {
	case http.MethodGet:
		q := req.URL.Query()
		clientID := q.Get("client_id")
		redirectURI := q.Get("redirect_uri")
		responseType := q.Get("response_type")
		challenge := q.Get("code_challenge")
		method := q.Get("code_challenge_method")
		state := q.Get("state")
		resource := q.Get("resource")
		scopeParam := q.Get("scope")

		r.mu.Lock()
		client, ok := r.clients[clientID]
		r.mu.Unlock()
		if !ok || !slices.Contains(client.RedirectURIs, redirectURI) {
			http.Error(w, "Invalid client_id or redirect_uri", http.StatusBadRequest)
			return
		}
		if responseType != "code" {
			redirectOAuthError(w, req, redirectURI, "unsupported_response_type", "response_type must be code", state, cfg.PublicURL)
			return
		}
		if challenge == "" || method != "S256" {
			redirectOAuthError(w, req, redirectURI, "invalid_request", "PKCE S256 code_challenge is required", state, cfg.PublicURL)
			return
		}
		if !matchesRemoteMCPResource(resource, cfg.PublicURL) {
			redirectOAuthError(w, req, redirectURI, "invalid_target", "resource does not match this Nitra MCP server", state, cfg.PublicURL)
			return
		}
		grantedScopes := negotiateRemoteMCPScopes(scopeParam, supportedScopes)
		pendingID := rand.Text()
		csrf := rand.Text()
		p := remoteMCPPendingAuth{
			ClientID:      clientID,
			ClientName:    client.ClientName,
			RedirectURI:   redirectURI,
			State:         state,
			CodeChallenge: challenge,
			Resource:      strings.TrimRight(strings.TrimSpace(resource), "/"),
			Scopes:        grantedScopes,
			CSRF:          csrf,
			ExpiresAt:     time.Now().Add(remoteMCPPendingTTL),
		}
		r.mu.Lock()
		r.pruneLocked(time.Now())
		r.pending[pendingID] = p
		r.mu.Unlock()

		http.SetCookie(w, &http.Cookie{
			Name:     remoteMCPCSRFCookie,
			Value:    csrf,
			Path:     "/oauth/authorize",
			MaxAge:   int(remoteMCPPendingTTL.Seconds()),
			HttpOnly: true,
			SameSite: http.SameSiteLaxMode,
			Secure:   strings.HasPrefix(cfg.PublicURL, "https://"),
		})
		renderOAuthAuthorizePage(w, http.StatusOK, pendingID, p, "")
		return

	case http.MethodPost:
		req.Body = http.MaxBytesReader(w, req.Body, 8192)
		if err := req.ParseForm(); err != nil {
			http.Error(w, "Invalid form submission", http.StatusBadRequest)
			return
		}
		pendingID := req.PostForm.Get("pending_id")
		action := req.PostForm.Get("action")
		codeInput := strings.TrimSpace(req.PostForm.Get("code"))
		cookie, err := req.Cookie(remoteMCPCSRFCookie)

		r.mu.Lock()
		now := time.Now()
		r.pruneLocked(now)
		p, ok := r.pending[pendingID]
		if !ok || err != nil || subtle.ConstantTimeCompare([]byte(cookie.Value), []byte(p.CSRF)) != 1 {
			r.mu.Unlock()
			http.Error(w, "Authorization session expired; please restart from the client.", http.StatusBadRequest)
			return
		}
		if action == "deny" {
			delete(r.pending, pendingID)
			r.mu.Unlock()
			redirectOAuthError(w, req, p.RedirectURI, "access_denied", "user denied authorization", p.State, cfg.PublicURL)
			return
		}
		if subtle.ConstantTimeCompare([]byte(codeInput), []byte(r.config.Code)) != 1 {
			p.Attempts++
			if p.Attempts >= 5 {
				delete(r.pending, pendingID)
				r.mu.Unlock()
				redirectOAuthError(w, req, p.RedirectURI, "access_denied", "too many invalid pairing code attempts", p.State, cfg.PublicURL)
				return
			}
			r.pending[pendingID] = p
			r.mu.Unlock()
			renderOAuthAuthorizePage(w, http.StatusUnauthorized, pendingID, p, "授权配对码不正确，请从本机 Nitra 设置中核对后重试。")
			return
		}
		delete(r.pending, pendingID)
		authCode := rand.Text()
		r.codes[hashSecret(authCode)] = remoteMCPAuthCode{
			ClientID:      p.ClientID,
			RedirectURI:   p.RedirectURI,
			CodeChallenge: p.CodeChallenge,
			Resource:      p.Resource,
			Scopes:        p.Scopes,
			ExpiresAt:     now.Add(remoteMCPCodeTTL),
		}
		r.mu.Unlock()

		http.SetCookie(w, &http.Cookie{Name: remoteMCPCSRFCookie, Path: "/oauth/authorize", MaxAge: -1, HttpOnly: true})
		target, _ := url.Parse(p.RedirectURI)
		params := target.Query()
		params.Set("code", authCode)
		if p.State != "" {
			params.Set("state", p.State)
		}
		params.Set("iss", cfg.PublicURL)
		target.RawQuery = params.Encode()
		http.Redirect(w, req, target.String(), http.StatusFound)
		return

	default:
		w.Header().Set("Allow", "GET, POST")
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func renderOAuthAuthorizePage(w http.ResponseWriter, status int, pendingID string, p remoteMCPPendingAuth, errMsg string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	redirectHost := p.RedirectURI
	if u, err := url.Parse(p.RedirectURI); err == nil && u.Host != "" {
		redirectHost = u.Host
	}
	scopeText := strings.Join(p.Scopes, ", ")
	errHTML := ""
	if errMsg != "" {
		errHTML = `<p class="err">` + html.EscapeString(errMsg) + `</p>`
	}
	_, _ = fmt.Fprintf(w, `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>授权 Nitra 远程 MCP</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f172a;color:#e2e8f0;font:14px/1.5 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;padding:20px;box-sizing:border-box}
main{width:100%%;max-width:420px;background:#1e293b;border:1px solid #334155;border-radius:12px;padding:24px;box-shadow:0 20px 50px rgba(0,0,0,.35)}
h1{margin:0 0 8px;font-size:18px;color:#f8fafc}
p{margin:0 0 14px;color:#cbd5e1}
dl{margin:0 0 18px;padding:12px;background:#0f172a;border-radius:8px;border:1px solid #334155}
dt{font-size:12px;color:#94a3b8;margin-top:6px}dt:first-child{margin-top:0}
dd{margin:2px 0 0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;word-break:break-all;color:#f1f5f9}
label{display:block;font-size:13px;font-weight:600;margin-bottom:6px;color:#f8fafc}
input[type=password]{width:100%%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:14px}
.err{padding:10px 12px;border-radius:8px;background:#450a0a;border:1px solid #991b1b;color:#fecaca}
.actions{display:flex;gap:10px;margin-top:16px}
button{flex:1;padding:10px 14px;border-radius:8px;border:0;font-size:14px;font-weight:600;cursor:pointer}
.approve{background:#10b981;color:#022c22}
.deny{background:#334155;color:#e2e8f0}
</style>
</head>
<body>
<main>
<h1>授权连接到 Nitra</h1>
<p>以下远程客户端正在请求访问您本机的 Nitra MCP 服务，请核对信息并输入本机 Nitra 设置页中的授权配对码。</p>
<dl>
<dt>客户端名称</dt><dd>%s</dd>
<dt>回调域名</dt><dd>%s</dd>
<dt>授权范围</dt><dd>%s</dd>
</dl>
%s
<form method="post" action="/oauth/authorize" autocomplete="off">
<input type="hidden" name="pending_id" value="%s">
<label for="code">Nitra 远程 MCP 授权配对码</label>
<input id="code" name="code" type="password" required autofocus placeholder="输入本机 Nitra 设置中的配对码">
<div class="actions">
<button type="submit" name="action" value="deny" class="deny" formnovalidate>拒绝</button>
<button type="submit" name="action" value="approve" class="approve">确认授权</button>
</div>
</form>
</main>
</body>
</html>`, html.EscapeString(p.ClientName), html.EscapeString(redirectHost), html.EscapeString(scopeText), errHTML, html.EscapeString(pendingID))
}

func (r *remoteMCPAccess) handleToken(w http.ResponseWriter, req *http.Request, cfg remoteMCPConfig) {
	writeRemoteMCPCORS(w, "POST, OPTIONS")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Pragma", "no-cache")
	if req.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if req.Method != http.MethodPost {
		w.Header().Set("Allow", "POST, OPTIONS")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	req.Body = http.MaxBytesReader(w, req.Body, 16*1024)
	if err := req.ParseForm(); err != nil {
		writeOAuthError(w, http.StatusBadRequest, "invalid_request", "invalid form body")
		return
	}
	grantType := req.PostForm.Get("grant_type")
	clientID := req.PostForm.Get("client_id")
	resource := strings.TrimRight(strings.TrimSpace(req.PostForm.Get("resource")), "/")
	if !matchesRemoteMCPResource(resource, cfg.PublicURL) {
		writeOAuthError(w, http.StatusBadRequest, "invalid_target", "resource mismatch")
		return
	}

	now := time.Now()
	switch grantType {
	case "authorization_code":
		code := req.PostForm.Get("code")
		redirectURI := req.PostForm.Get("redirect_uri")
		verifier := req.PostForm.Get("code_verifier")
		if code == "" || clientID == "" || redirectURI == "" || verifier == "" {
			writeOAuthError(w, http.StatusBadRequest, "invalid_request", "missing code, client_id, redirect_uri or code_verifier")
			return
		}
		codeHash := hashSecret(code)
		r.mu.Lock()
		r.pruneLocked(now)
		rec, ok := r.codes[codeHash]
		if ok {
			delete(r.codes, codeHash)
		}
		if !ok || now.After(rec.ExpiresAt) || rec.ClientID != clientID || rec.RedirectURI != redirectURI {
			r.mu.Unlock()
			writeOAuthError(w, http.StatusBadRequest, "invalid_grant", "authorization code is invalid or expired")
			return
		}
		if rec.Resource != "" && resource != "" && !strings.EqualFold(rec.Resource, resource) {
			r.mu.Unlock()
			writeOAuthError(w, http.StatusBadRequest, "invalid_target", "resource mismatch")
			return
		}
		if !verifyPKCES256(verifier, rec.CodeChallenge) {
			r.mu.Unlock()
			writeOAuthError(w, http.StatusBadRequest, "invalid_grant", "PKCE verification failed")
			return
		}
		accessToken, refreshToken, scopes := r.issueTokensLocked(now, clientID, rec.Scopes, rec.Resource)
		r.mu.Unlock()
		httpx.WriteJSON(w, http.StatusOK, map[string]any{
			"access_token":  accessToken,
			"token_type":    "Bearer",
			"expires_in":    int(remoteMCPAccessTTL.Seconds()),
			"refresh_token": refreshToken,
			"scope":         strings.Join(scopes, " "),
		})
		return

	case "refresh_token":
		refresh := req.PostForm.Get("refresh_token")
		if refresh == "" || clientID == "" {
			writeOAuthError(w, http.StatusBadRequest, "invalid_request", "missing refresh_token or client_id")
			return
		}
		refreshHash := hashSecret(refresh)
		r.mu.Lock()
		r.pruneLocked(now)
		rec, ok := r.refreshes[refreshHash]
		if !ok || now.After(rec.ExpiresAt) || rec.ClientID != clientID {
			r.mu.Unlock()
			writeOAuthError(w, http.StatusBadRequest, "invalid_grant", "refresh token is invalid or expired")
			return
		}
		if rec.Resource != "" && resource != "" && !strings.EqualFold(rec.Resource, resource) {
			r.mu.Unlock()
			writeOAuthError(w, http.StatusBadRequest, "invalid_target", "resource mismatch")
			return
		}
		delete(r.refreshes, refreshHash)
		accessToken, refreshToken, scopes := r.issueTokensLocked(now, clientID, rec.Scopes, rec.Resource)
		r.mu.Unlock()
		httpx.WriteJSON(w, http.StatusOK, map[string]any{
			"access_token":  accessToken,
			"token_type":    "Bearer",
			"expires_in":    int(remoteMCPAccessTTL.Seconds()),
			"refresh_token": refreshToken,
			"scope":         strings.Join(scopes, " "),
		})
		return

	default:
		writeOAuthError(w, http.StatusBadRequest, "unsupported_grant_type", "supported grant types: authorization_code, refresh_token")
	}
}

func (r *remoteMCPAccess) issueTokensLocked(now time.Time, clientID string, scopes []string, resource string) (string, string, []string) {
	accessToken := "nma_" + rand.Text() + rand.Text()
	refreshToken := "nmr_" + rand.Text() + rand.Text()
	if len(r.access) >= remoteMCPMaxTokens {
		trimOldestTokens(r.access, remoteMCPMaxTokens-1)
	}
	if len(r.refreshes) >= remoteMCPMaxTokens {
		trimOldestTokens(r.refreshes, remoteMCPMaxTokens-1)
	}
	scopeCopy := append([]string{}, scopes...)
	r.access[hashSecret(accessToken)] = remoteMCPTokenRecord{
		ClientID:  clientID,
		Scopes:    scopeCopy,
		Resource:  resource,
		ExpiresAt: now.Add(remoteMCPAccessTTL),
		CreatedAt: now,
	}
	r.refreshes[hashSecret(refreshToken)] = remoteMCPTokenRecord{
		ClientID:  clientID,
		Scopes:    scopeCopy,
		Resource:  resource,
		ExpiresAt: now.Add(remoteMCPRefreshTTL),
		CreatedAt: now,
	}
	_ = r.saveStateLocked()
	return accessToken, refreshToken, scopeCopy
}

func trimOldestTokens(m map[string]remoteMCPTokenRecord, limit int) {
	for len(m) > limit {
		var oldestKey string
		var oldest time.Time
		for k, v := range m {
			if oldestKey == "" || v.CreatedAt.Before(oldest) {
				oldestKey, oldest = k, v.CreatedAt
			}
		}
		if oldestKey == "" {
			return
		}
		delete(m, oldestKey)
	}
}

func (r *remoteMCPAccess) verifyBearerToken(_ context.Context, token string, _ *http.Request) (*auth.TokenInfo, error) {
	token = strings.TrimSpace(token)
	if token == "" {
		return nil, auth.ErrInvalidToken
	}
	hash := hashSecret(token)
	now := time.Now()
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.config.Enabled || r.closed {
		return nil, auth.ErrInvalidToken
	}
	rec, ok := r.access[hash]
	if !ok || now.After(rec.ExpiresAt) {
		return nil, auth.ErrInvalidToken
	}
	return &auth.TokenInfo{
		Scopes:     append([]string{}, rec.Scopes...),
		Expiration: rec.ExpiresAt,
		UserID:     "nitra-owner:" + rec.ClientID,
	}, nil
}

func hashSecret(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func verifyPKCES256(verifier, challenge string) bool {
	if len(verifier) < 43 || len(verifier) > 128 {
		return false
	}
	sum := sha256.Sum256([]byte(verifier))
	computed := base64.RawURLEncoding.EncodeToString(sum[:])
	return subtle.ConstantTimeCompare([]byte(computed), []byte(challenge)) == 1
}

func writeOAuthError(w http.ResponseWriter, status int, code, desc string) {
	w.Header().Set("Cache-Control", "no-store")
	httpx.WriteJSON(w, status, map[string]string{
		"error":             code,
		"error_description": desc,
	})
}

func redirectOAuthError(w http.ResponseWriter, req *http.Request, redirectURI, code, desc, state, issuer string) {
	target, err := url.Parse(redirectURI)
	if err != nil {
		http.Error(w, desc, http.StatusBadRequest)
		return
	}
	params := target.Query()
	params.Set("error", code)
	params.Set("error_description", desc)
	if state != "" {
		params.Set("state", state)
	}
	if issuer != "" {
		params.Set("iss", issuer)
	}
	target.RawQuery = params.Encode()
	http.Redirect(w, req, target.String(), http.StatusFound)
}

func (r *remoteMCPAccess) currentPolicy() (allowManage, allowEdit bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.config.AllowManage, r.config.AllowManage && r.config.AllowEdit
}

func hasRemoteScope(ctx context.Context, want string) bool {
	info := auth.TokenInfoFromContext(ctx)
	if info == nil {
		return false
	}
	return slices.Contains(info.Scopes, want)
}

func (r *remoteMCPAccess) requireManage(ctx context.Context, needsEdit bool) error {
	allowManage, allowEdit := r.currentPolicy()
	if !allowManage || !hasRemoteScope(ctx, remoteMCPScopeManage) {
		return errors.New("PERMISSION_DENIED: 远程 MCP 未开启管理权限，请在本机 Nitra 设置中启用")
	}
	if needsEdit && (!allowEdit || !hasRemoteScope(ctx, remoteMCPScopeEdit)) {
		return errors.New("PERMISSION_DENIED: 远程 MCP 未开启编辑权限，请同时在本机 Nitra 远程 MCP 设置与 Bot 权限中允许编辑")
	}
	if r.app.Assistant == nil || r.app.delegations == nil || r.app.Execution.ReadOnlySessions {
		return errors.New("Nitra 委派服务当前不可用（可能是只读模式）")
	}
	return nil
}

func (r *remoteMCPAccess) newMCPServer() *mcp.Server {
	server := mcp.NewServer(&mcp.Implementation{
		Name:    "nitra_remote",
		Title:   "Nitra Remote Management",
		Version: BuildVersion,
	}, nil)

	a := r.app
	readOnly := &mcp.ToolAnnotations{ReadOnlyHint: true, OpenWorldHint: new(false)}
	manageHint := &mcp.ToolAnnotations{DestructiveHint: new(false), OpenWorldHint: new(false)}

	wrapResult := func(res any, err error) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		if err != nil {
			return nil, nil, err
		}
		raw, err := json.Marshal(res)
		if err != nil {
			return nil, nil, err
		}
		var env assistantToolEnvelope
		if err := json.Unmarshal(raw, &env); err != nil {
			return nil, nil, err
		}
		return nil, env, nil
	}

	type queryLimitInput struct {
		Query string `json:"query,omitempty" jsonschema:"Optional case-insensitive filter query."`
		Limit int    `json:"limit,omitempty" jsonschema:"Optional maximum number of items to return."`
	}
	type getProjectToolInput struct {
		ProjectID     string `json:"project_id" jsonschema:"Project ID returned by list_projects."`
		EnvironmentID string `json:"environment_id" jsonschema:"Environment ID returned by list_projects."`
		Refresh       bool   `json:"refresh,omitempty" jsonschema:"Request a fresh local Git status scan."`
	}
	type listSessionsToolInput struct {
		Status string `json:"status,omitempty" jsonschema:"Optional status filter: active, running, waiting, failed, or idle."`
		Query  string `json:"query,omitempty" jsonschema:"Optional substring filter on title, path, or provider."`
		Limit  int    `json:"limit,omitempty" jsonschema:"Maximum number of sessions to return (default 30)."`
	}
	type getSessionToolInput struct {
		SessionID     string `json:"session_id" jsonschema:"Session ID returned by list_sessions or search_conversations."`
		EnvironmentID string `json:"environment_id,omitempty" jsonschema:"Optional environment ID (defaults to local)."`
	}
	type listTasksToolInput struct {
		Query     string `json:"query,omitempty" jsonschema:"Optional title or objective search filter."`
		Status    string `json:"status,omitempty" jsonschema:"Optional task status: pending, running, waiting, completed, failed."`
		ProjectID string `json:"project_id,omitempty" jsonschema:"Optional project ID filter."`
	}
	type getTaskToolInput struct {
		TaskID string `json:"task_id" jsonschema:"Task ID returned by list_tasks."`
	}
	type agentListInput struct {
		EnvironmentID string `json:"environment_id,omitempty" jsonschema:"Environment ID (defaults to local)."`
	}
	type agentStatusInput struct {
		DelegationID string `json:"delegation_id,omitempty"`
	}
	type agentResultInput struct {
		DelegationID string `json:"delegation_id"`
		Round        int    `json:"round,omitempty"`
	}
	type agentRunsInput struct {
		Environment string `json:"environment_id,omitempty"`
		Session     string `json:"session_id,omitempty"`
		Run         string `json:"run_id,omitempty"`
		Log         bool   `json:"log,omitempty"`
	}
	type remoteDelegateInput struct {
		RequestID     string `json:"request_id,omitempty" jsonschema:"Optional idempotency key."`
		Reference     string `json:"reference_id,omitempty"`
		Isolate       bool   `json:"isolate,omitempty"`
		Acceptance    string `json:"acceptance,omitempty"`
		Agent         string `json:"agent,omitempty" jsonschema:"Exact provider from agent_list (e.g. codex, agy, cursor)."`
		ProjectID     string `json:"project_id,omitempty" jsonschema:"Exact project ID from list_projects."`
		EnvironmentID string `json:"environment_id,omitempty" jsonschema:"Environment ID (defaults to local)."`
		WorktreeID    string `json:"worktree_id,omitempty" jsonschema:"Exact worktree path from list_projects."`
		Title         string `json:"title"`
		Instruction   string `json:"instruction"`
		Mode          string `json:"mode,omitempty" jsonschema:"investigate for read-only analysis or edit for explicit code changes."`
	}
	type remoteContinueInput struct {
		RequestID    string `json:"request_id,omitempty" jsonschema:"Optional idempotency key."`
		DelegationID string `json:"delegation_id"`
		Instruction  string `json:"instruction"`
		Mode         string `json:"mode,omitempty" jsonschema:"investigate or edit."`
	}
	type remotePlanInput struct {
		RequestID  string      `json:"request_id,omitempty" jsonschema:"Optional idempotency key."`
		Title      string      `json:"title"`
		AutoRepair bool        `json:"auto_repair,omitempty"`
		Steps      []stepInput `json:"steps"`
	}
	type remoteControlInput struct {
		RequestID string `json:"request_id,omitempty" jsonschema:"Optional idempotency key."`
		Group     string `json:"group_id"`
		Step      string `json:"step_id,omitempty"`
		Action    string `json:"action" jsonschema:"stop, retry, or resume."`
	}
	type remoteStopInput struct {
		Environment string `json:"environment_id,omitempty"`
		Session     string `json:"session_id"`
		Run         string `json:"run_id"`
	}

	mcp.AddTool(server, &mcp.Tool{
		Name: "list_projects", Description: "List registered Nitra projects with environments and worktree paths.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in listProjectsInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		if a.Assistant != nil && a.Assistant.Deps.ListProjects != nil {
			res, err := a.Assistant.Deps.ListProjects(ctx, in.Query)
			return wrapResult(res, err)
		}
		inv, err := a.collectProjectInventory(false)
		if err != nil {
			return nil, nil, err
		}
		q := strings.ToLower(strings.TrimSpace(in.Query))
		projects := []projectSummary{}
		for _, p := range inv.Projects {
			if q == "" || strings.Contains(strings.ToLower(p.Name), q) {
				projects = append(projects, projectSummary{ID: p.ID, Name: p.Name, EnvironmentID: p.EnvironmentID, Connected: p.Connected})
			}
		}
		return wrapResult(listProjectsOutput{Projects: projects, Environments: inv.Environments}, nil)
	})

	mcp.AddTool(server, &mcp.Tool{
		Name: "get_project", Description: "Read a Nitra project's worktrees, branches, Git status, open_url and worktree_links.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in getProjectToolInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		if a.Assistant != nil && a.Assistant.Deps.GetProject != nil {
			res, err := a.Assistant.Deps.GetProject(ctx, in.ProjectID, in.EnvironmentID, in.Refresh)
			return wrapResult(res, err)
		}
		inv, err := a.collectProjectInventory(in.Refresh)
		if err != nil {
			return nil, nil, err
		}
		for _, p := range inv.Projects {
			if p.ID == in.ProjectID && p.EnvironmentID == in.EnvironmentID {
				return wrapResult(getProjectOutput{Project: p, StatusRefreshing: p.Connected && p.Refreshing}, nil)
			}
		}
		return nil, nil, errors.New("未找到指定项目，请先调用 list_projects 查询 project_id 和 environment_id")
	})

	mcp.AddTool(server, &mcp.Tool{
		Name: "list_sessions", Description: "List Nitra conversations with live running/waiting/failed status and open_url links.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in listSessionsToolInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		if a.Assistant == nil || a.Assistant.Deps.ListSessions == nil {
			return nil, nil, errors.New("会话查询服务不可用")
		}
		res, err := a.Assistant.Deps.ListSessions(ctx, in.Status, in.Query, in.Limit)
		return wrapResult(res, err)
	})

	mcp.AddTool(server, &mcp.Tool{
		Name: "get_session_summary", Description: "Read a conversation's bindings, live status and recent message excerpts.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in getSessionToolInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		if a.Assistant == nil || a.Assistant.Deps.GetSessionSummary == nil {
			return nil, nil, errors.New("会话详情服务不可用")
		}
		res, err := a.Assistant.Deps.GetSessionSummary(ctx, in.SessionID, in.EnvironmentID)
		return wrapResult(res, err)
	})

	mcp.AddTool(server, &mcp.Tool{
		Name: "search_conversations", Description: "Full-text search across cached conversation message history.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in queryLimitInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		if a.Assistant == nil || a.Assistant.Deps.SearchConversations == nil {
			return nil, nil, errors.New("历史对话检索服务不可用")
		}
		res, err := a.Assistant.Deps.SearchConversations(ctx, in.Query, in.Limit)
		return wrapResult(res, err)
	})

	requireAllHistory := func(ctx context.Context) error {
		if a.Assistant == nil {
			return errors.New("任务与 Issue 查询服务不可用")
		}
		p, err := a.Assistant.Access(ctx)
		if err != nil || !p.AllProjects || !p.History {
			return errBotScope
		}
		return nil
	}

	mcp.AddTool(server, &mcp.Tool{
		Name: "list_tasks", Description: "List Nitra tasks with status, stage and open_url links.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in listTasksToolInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		if err := requireAllHistory(ctx); err != nil {
			return nil, nil, err
		}
		res, err := a.Assistant.Deps.ListTasks(ctx, in.Query, in.Status, in.ProjectID)
		return wrapResult(res, err)
	})

	mcp.AddTool(server, &mcp.Tool{
		Name: "get_task", Description: "Read detailed context, subtasks, dependencies and linked conversations for a Nitra task.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in getTaskToolInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		if err := requireAllHistory(ctx); err != nil {
			return nil, nil, err
		}
		res, err := a.Assistant.Deps.GetTask(ctx, in.TaskID)
		return wrapResult(res, err)
	})

	mcp.AddTool(server, &mcp.Tool{
		Name: "list_issues", Description: "Search cached external issues synced into Nitra.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in queryLimitInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		if err := requireAllHistory(ctx); err != nil {
			return nil, nil, err
		}
		res, err := a.Assistant.Deps.ListIssues(ctx, in.Query, in.Limit)
		return wrapResult(res, err)
	})

	mcp.AddTool(server, &mcp.Tool{
		Name: "agent_list", Description: "Check available Nitra agent providers (codex, agy, cursor, opencode, pi), read-only and resume support.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in agentListInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		if a.delegations == nil {
			return nil, nil, errors.New("委派服务不可用")
		}
		raw, _ := json.Marshal(in)
		res, err := a.delegations.call(ctx, 0, "", "agent_list", raw)
		return wrapResult(res, err)
	})

	mcp.AddTool(server, &mcp.Tool{
		Name: "agent_status", Description: "Check status of delegated conversations and plan groups in Nitra.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in agentStatusInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		if a.delegations == nil {
			return nil, nil, errors.New("委派服务不可用")
		}
		raw, _ := json.Marshal(in)
		res, err := a.delegations.call(ctx, 0, "", "agent_status", raw)
		return wrapResult(res, err)
	})

	mcp.AddTool(server, &mcp.Tool{
		Name: "agent_result", Description: "Read a delegated conversation round's result or current status.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in agentResultInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		if a.delegations == nil {
			return nil, nil, errors.New("委派服务不可用")
		}
		raw, _ := json.Marshal(in)
		res, err := a.delegations.call(ctx, 0, "", "agent_result", raw)
		return wrapResult(res, err)
	})

	mcp.AddTool(server, &mcp.Tool{
		Name: "agent_runs", Description: "Inspect recent Nitra runs and optional bounded log excerpts.", Annotations: readOnly,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in agentRunsInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
		if a.Assistant == nil || a.delegations == nil {
			return nil, nil, errors.New("运行记录服务不可用")
		}
		p, err := a.Assistant.Access(ctx)
		if err != nil {
			return nil, nil, err
		}
		res, err := a.assistantRunsSnapshot(ctx, p, botSessionInput{
			Environment: in.Environment, Session: in.Session, Run: in.Run, Log: in.Log,
		})
		return wrapResult(res, err)
	})

	allowManage, _ := r.currentPolicy()
	if allowManage {
		mcp.AddTool(server, &mcp.Tool{
			Name: "agent_delegate", Description: "Start a new independent project conversation asynchronously in Nitra. Defaults to investigate (read-only); edit requires explicit edit permission in Nitra.", Annotations: manageHint,
		}, func(ctx context.Context, _ *mcp.CallToolRequest, in remoteDelegateInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
			mode := strings.TrimSpace(in.Mode)
			if mode == "" {
				mode = "investigate"
			}
			if err := r.requireManage(ctx, mode == "edit"); err != nil {
				return nil, nil, err
			}
			reqID := strings.TrimSpace(in.RequestID)
			if reqID == "" {
				reqID = "remote-mcp-" + model.NewID()
			}
			payload := delegationInput{
				ReferenceID: in.Reference,
				Isolate:     in.Isolate,
				Acceptance:  in.Acceptance,
				Agent:       in.Agent,
				Project:     in.ProjectID,
				Environment: in.EnvironmentID,
				Worktree:    in.WorktreeID,
				Title:       in.Title,
				Instruction: in.Instruction,
				Mode:        mode,
			}
			raw, _ := json.Marshal(payload)
			res, err := a.delegations.call(ctx, 0, reqID, "agent_delegate", raw)
			return wrapResult(res, err)
		})

		mcp.AddTool(server, &mcp.Tool{
			Name: "agent_continue", Description: "Send a follow-up instruction to an existing delegated conversation in Nitra.", Annotations: manageHint,
		}, func(ctx context.Context, _ *mcp.CallToolRequest, in remoteContinueInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
			mode := strings.TrimSpace(in.Mode)
			if mode == "" {
				mode = "investigate"
			}
			if err := r.requireManage(ctx, mode == "edit"); err != nil {
				return nil, nil, err
			}
			reqID := strings.TrimSpace(in.RequestID)
			if reqID == "" {
				reqID = "remote-mcp-" + model.NewID()
			}
			payload := delegationInput{
				ID:          in.DelegationID,
				Instruction: in.Instruction,
				Mode:        mode,
			}
			raw, _ := json.Marshal(payload)
			res, err := a.delegations.call(ctx, 0, reqID, "agent_continue", raw)
			return wrapResult(res, err)
		})

		mcp.AddTool(server, &mcp.Tool{
			Name: "agent_plan", Description: "Submit a 1-8 step dependency graph (investigate, edit, verify, review) to orchestrate agents in Nitra.", Annotations: manageHint,
		}, func(ctx context.Context, _ *mcp.CallToolRequest, in remotePlanInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
			needsEdit := false
			for _, step := range in.Steps {
				if step.Stage == "edit" {
					needsEdit = true
					break
				}
			}
			if err := r.requireManage(ctx, needsEdit); err != nil {
				return nil, nil, err
			}
			reqID := strings.TrimSpace(in.RequestID)
			if reqID == "" {
				reqID = "remote-mcp-" + model.NewID()
			}
			raw, _ := json.Marshal(planInput{Title: in.Title, AutoRepair: in.AutoRepair, Steps: in.Steps})
			res, err := a.delegations.call(ctx, 0, reqID, "agent_plan", raw)
			return wrapResult(res, err)
		})

		mcp.AddTool(server, &mcp.Tool{
			Name: "agent_control", Description: "Stop a step or group, retry a failed step, or resume a plan group in Nitra.", Annotations: manageHint,
		}, func(ctx context.Context, _ *mcp.CallToolRequest, in remoteControlInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
			if err := r.requireManage(ctx, false); err != nil {
				return nil, nil, err
			}
			reqID := strings.TrimSpace(in.RequestID)
			if reqID == "" {
				reqID = "remote-mcp-" + model.NewID()
			}
			raw, _ := json.Marshal(controlInput{Group: in.Group, Step: in.Step, Action: in.Action})
			res, err := a.delegations.call(ctx, 0, reqID, "agent_control", raw)
			return wrapResult(res, err)
		})

		mcp.AddTool(server, &mcp.Tool{
			Name: "agent_stop", Description: "Stop a specific running agent turn in Nitra.", Annotations: manageHint,
		}, func(ctx context.Context, _ *mcp.CallToolRequest, in remoteStopInput) (*mcp.CallToolResult, assistantToolEnvelope, error) {
			if err := r.requireManage(ctx, false); err != nil {
				return nil, nil, err
			}
			p, err := a.Assistant.Access(ctx)
			if err != nil {
				return nil, nil, err
			}
			res, err := a.assistantStopRun(ctx, p, botSessionInput{
				Environment: in.Environment, Session: in.Session, Run: in.Run,
			})
			return wrapResult(res, err)
		})
	}

	return server
}
