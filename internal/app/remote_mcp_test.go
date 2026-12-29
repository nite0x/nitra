package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func freeRemoteMCPPort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := l.Addr().(*net.TCPAddr).Port
	_ = l.Close()
	return port
}

func pkceS256(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

type bearerRoundTripper struct {
	token string
	host  string
	base  http.RoundTripper
}

func (b bearerRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	clone := req.Clone(req.Context())
	if b.token != "" {
		clone.Header.Set("Authorization", "Bearer "+b.token)
	}
	if b.host != "" {
		clone.Host = b.host
	}
	base := b.base
	if base == nil {
		base = http.DefaultTransport
	}
	return base.RoundTrip(clone)
}

func completeRemoteMCPOAuth(t *testing.T, baseURL, hostHeader, pairingCode, publicURL, scope string) (clientID, accessToken, refreshToken string) {
	t.Helper()
	client := &http.Client{
		Timeout:   5 * time.Second,
		Transport: &http.Transport{Proxy: nil},
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	t.Cleanup(client.CloseIdleConnections)

	redirectURI := "https://chatgpt.com/connector_platform_oauth_redirect"
	regBody, _ := json.Marshal(map[string]any{
		"client_name":                "ChatGPT Remote Test",
		"redirect_uris":              []string{redirectURI},
		"token_endpoint_auth_method": "none",
	})
	regReq, _ := http.NewRequest(http.MethodPost, baseURL+"/oauth/register", bytes.NewReader(regBody))
	regReq.Host = hostHeader
	regReq.Header.Set("Content-Type", "application/json")
	regRes, err := client.Do(regReq)
	if err != nil {
		t.Fatal(err)
	}
	defer regRes.Body.Close()
	if regRes.StatusCode != http.StatusCreated {
		body, _ := io.ReadAll(regRes.Body)
		t.Fatalf("register status %d: %s", regRes.StatusCode, body)
	}
	var regOut struct {
		ClientID string `json:"client_id"`
	}
	if err := json.NewDecoder(regRes.Body).Decode(&regOut); err != nil || regOut.ClientID == "" {
		t.Fatalf("decode register response: %v %+v", err, regOut)
	}
	clientID = regOut.ClientID

	verifier := "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~"
	challenge := pkceS256(verifier)
	authQuery := url.Values{
		"response_type":         {"code"},
		"client_id":             {clientID},
		"redirect_uri":          {redirectURI},
		"state":                 {"state-123"},
		"code_challenge":        {challenge},
		"code_challenge_method": {"S256"},
		"resource":              {publicURL + "/mcp"},
	}
	if scope != "" {
		authQuery.Set("scope", scope)
	}
	authReq, _ := http.NewRequest(http.MethodGet, baseURL+"/oauth/authorize?"+authQuery.Encode(), nil)
	authReq.Host = hostHeader
	authRes, err := client.Do(authReq)
	if err != nil {
		t.Fatal(err)
	}
	authHTML, _ := io.ReadAll(authRes.Body)
	authRes.Body.Close()
	if authRes.StatusCode != http.StatusOK {
		t.Fatalf("authorize GET status %d: %s", authRes.StatusCode, authHTML)
	}
	if strings.Contains(string(authHTML), pairingCode) {
		t.Fatal("authorize page leaked pairing code")
	}
	marker := `name="pending_id" value="`
	idx := strings.Index(string(authHTML), marker)
	if idx < 0 {
		t.Fatalf("pending_id missing in authorize page")
	}
	rest := string(authHTML)[idx+len(marker):]
	pendingID := rest[:strings.IndexByte(rest, '"')]
	cookies := authRes.Cookies()
	if len(cookies) == 0 {
		t.Fatal("missing CSRF cookie on authorize page")
	}

	// Wrong pairing code must be rejected with 401.
	badForm := url.Values{"pending_id": {pendingID}, "action": {"approve"}, "code": {"wrong-code"}}
	badReq, _ := http.NewRequest(http.MethodPost, baseURL+"/oauth/authorize", strings.NewReader(badForm.Encode()))
	badReq.Host = hostHeader
	badReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	badReq.AddCookie(cookies[0])
	badRes, err := client.Do(badReq)
	if err != nil {
		t.Fatal(err)
	}
	badRes.Body.Close()
	if badRes.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong pairing code, got %d", badRes.StatusCode)
	}

	// Valid pairing code redirects with code, state, and RFC 9207 iss.
	okForm := url.Values{"pending_id": {pendingID}, "action": {"approve"}, "code": {pairingCode}}
	okReq, _ := http.NewRequest(http.MethodPost, baseURL+"/oauth/authorize", strings.NewReader(okForm.Encode()))
	okReq.Host = hostHeader
	okReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	okReq.AddCookie(cookies[0])
	okRes, err := client.Do(okReq)
	if err != nil {
		t.Fatal(err)
	}
	okRes.Body.Close()
	if okRes.StatusCode != http.StatusFound {
		t.Fatalf("expected 302 redirect after approve, got %d", okRes.StatusCode)
	}
	loc, err := url.Parse(okRes.Header.Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	authCode := loc.Query().Get("code")
	if authCode == "" || loc.Query().Get("state") != "state-123" || loc.Query().Get("iss") != publicURL {
		t.Fatalf("unexpected callback URL: %s", loc.String())
	}

	// Exchange authorization code with PKCE verifier.
	tokForm := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {authCode},
		"client_id":     {clientID},
		"redirect_uri":  {redirectURI},
		"code_verifier": {verifier},
		"resource":      {publicURL + "/mcp"},
	}
	tokReq, _ := http.NewRequest(http.MethodPost, baseURL+"/oauth/token", strings.NewReader(tokForm.Encode()))
	tokReq.Host = hostHeader
	tokReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	tokRes, err := client.Do(tokReq)
	if err != nil {
		t.Fatal(err)
	}
	defer tokRes.Body.Close()
	if tokRes.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(tokRes.Body)
		t.Fatalf("token exchange failed %d: %s", tokRes.StatusCode, body)
	}
	var tokOut struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		TokenType    string `json:"token_type"`
	}
	if err := json.NewDecoder(tokRes.Body).Decode(&tokOut); err != nil || tokOut.AccessToken == "" || tokOut.RefreshToken == "" || tokOut.TokenType != "Bearer" {
		t.Fatalf("unexpected token response: %v %+v", err, tokOut)
	}
	return clientID, tokOut.AccessToken, tokOut.RefreshToken
}

func TestRemoteMCPOAuthAndStreamableHTTPFlow(t *testing.T) {
	a := testApp(t)
	projectID := register(t, a, "API", repo(t, "api", "master"))
	port := freeRemoteMCPPort(t)
	publicURL := "https://nitra-mcp.example.com"
	allowManage := true
	allowEdit := false
	if err := a.remoteMCP.configure(context.Background(), remoteMCPUpdate{
		Enabled:     true,
		Port:        port,
		PublicURL:   publicURL + "/mcp", // Trailing /mcp should normalize cleanly.
		AllowManage: &allowManage,
		AllowEdit:   &allowEdit,
	}); err != nil {
		t.Fatal(err)
	}
	if a.remoteMCP.config.PublicURL != publicURL {
		t.Fatalf("expected normalized public URL %q, got %q", publicURL, a.remoteMCP.config.PublicURL)
	}

	baseURL := "http://127.0.0.1:" + strconv.Itoa(port)
	hostHeader := "nitra-mcp.example.com"
	rawClient := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}}
	t.Cleanup(rawClient.CloseIdleConnections)

	// 1. Foreign Host header must be rejected (DNS rebinding protection).
	foreignReq, _ := http.NewRequest(http.MethodGet, baseURL+"/.well-known/oauth-protected-resource", nil)
	foreignReq.Host = "evil.example"
	foreignRes, err := rawClient.Do(foreignReq)
	if err != nil {
		t.Fatal(err)
	}
	foreignRes.Body.Close()
	if foreignRes.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for foreign Host, got %d", foreignRes.StatusCode)
	}

	// 2. Protected resource & authorization server metadata endpoints work via tunneled Host.
	prmReq, _ := http.NewRequest(http.MethodGet, baseURL+"/.well-known/oauth-protected-resource", nil)
	prmReq.Host = hostHeader
	prmRes, err := rawClient.Do(prmReq)
	if err != nil {
		t.Fatal(err)
	}
	var prm map[string]any
	_ = json.NewDecoder(prmRes.Body).Decode(&prm)
	prmRes.Body.Close()
	if prmRes.StatusCode != http.StatusOK || prm["resource"] != publicURL+"/mcp" {
		t.Fatalf("unexpected protected resource metadata: %d %+v", prmRes.StatusCode, prm)
	}

	asReq, _ := http.NewRequest(http.MethodGet, baseURL+"/.well-known/oauth-authorization-server", nil)
	asReq.Host = hostHeader
	asRes, err := rawClient.Do(asReq)
	if err != nil {
		t.Fatal(err)
	}
	var asMeta map[string]any
	_ = json.NewDecoder(asRes.Body).Decode(&asMeta)
	asRes.Body.Close()
	if asRes.StatusCode != http.StatusOK || asMeta["issuer"] != publicURL || asMeta["authorization_response_iss_parameter_supported"] != true {
		t.Fatalf("unexpected auth server metadata: %d %+v", asRes.StatusCode, asMeta)
	}

	// 3. Unauthenticated /mcp returns 401 with WWW-Authenticate resource_metadata.
	unauthReq, _ := http.NewRequest(http.MethodPost, baseURL+"/mcp", strings.NewReader(`{}`))
	unauthReq.Host = hostHeader
	unauthReq.Header.Set("Content-Type", "application/json")
	unauthRes, err := rawClient.Do(unauthReq)
	if err != nil {
		t.Fatal(err)
	}
	unauthRes.Body.Close()
	if unauthRes.StatusCode != http.StatusUnauthorized || !strings.Contains(unauthRes.Header.Get("WWW-Authenticate"), publicURL+"/.well-known/oauth-protected-resource") {
		t.Fatalf("expected 401 with WWW-Authenticate, got %d %q", unauthRes.StatusCode, unauthRes.Header.Get("WWW-Authenticate"))
	}

	// 4. Complete OAuth 2.1 + PKCE + DCR flow.
	clientID, accessToken, refreshToken := completeRemoteMCPOAuth(t, baseURL, hostHeader, a.remoteMCP.config.Code, publicURL, "")

	// 5. Connect real MCP Go SDK Streamable HTTP client with Bearer token and tunneled Host.
	authedHTTP := &http.Client{
		Timeout:   5 * time.Second,
		Transport: bearerRoundTripper{token: accessToken, host: hostHeader, base: &http.Transport{Proxy: nil}},
	}
	t.Cleanup(authedHTTP.CloseIdleConnections)
	transport := &mcp.StreamableClientTransport{
		Endpoint:   baseURL + "/mcp",
		HTTPClient: authedHTTP,
	}
	session, err := mcp.NewClient(&mcp.Implementation{Name: "chatgpt-test", Version: "1"}, nil).Connect(t.Context(), transport, nil)
	if err != nil {
		t.Fatalf("connect Streamable HTTP MCP: %v", err)
	}
	t.Cleanup(func() { _ = session.Close() })

	tools, err := session.ListTools(t.Context(), nil)
	if err != nil {
		t.Fatalf("list tools: %v", err)
	}
	toolNames := map[string]bool{}
	for _, tool := range tools.Tools {
		toolNames[tool.Name] = true
	}
	for _, want := range []string{"list_projects", "get_project", "list_sessions", "agent_list", "agent_status", "agent_delegate", "agent_plan", "agent_control", "agent_stop"} {
		if !toolNames[want] {
			t.Fatalf("missing expected remote MCP tool %q in %v", want, toolNames)
		}
	}

	// Call read-only tool list_projects.
	var listOut struct {
		Projects []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"projects"`
	}
	callTestMCP(t, session, "list_projects", map[string]any{"query": "api"}, &listOut)
	if len(listOut.Projects) != 1 || listOut.Projects[0].ID != projectID {
		t.Fatalf("unexpected remote list_projects output: %+v", listOut)
	}

	// Edit delegation must be denied when AllowEdit is false.
	editRes, err := session.CallTool(t.Context(), &mcp.CallToolParams{
		Name: "agent_delegate",
		Arguments: map[string]any{
			"project_id":     projectID,
			"environment_id": "local",
			"title":          "Edit attempt",
			"instruction":    "Modify README",
			"mode":           "edit",
		},
	})
	if err != nil || !editRes.IsError {
		t.Fatalf("expected edit delegation denial when allow_edit=false: %+v %v", editRes, err)
	}

	// 6. Refresh token flow works and rotates refresh token.
	refForm := url.Values{
		"grant_type":    {"refresh_token"},
		"refresh_token": {refreshToken},
		"client_id":     {clientID},
		"resource":      {publicURL + "/mcp"},
	}
	refReq, _ := http.NewRequest(http.MethodPost, baseURL+"/oauth/token", strings.NewReader(refForm.Encode()))
	refReq.Host = hostHeader
	refReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	refRes, err := rawClient.Do(refReq)
	if err != nil {
		t.Fatal(err)
	}
	var refOut struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
	}
	_ = json.NewDecoder(refRes.Body).Decode(&refOut)
	refRes.Body.Close()
	if refRes.StatusCode != http.StatusOK || refOut.AccessToken == "" || refOut.RefreshToken == "" || refOut.RefreshToken == refreshToken {
		t.Fatalf("refresh token rotation failed: %d %+v", refRes.StatusCode, refOut)
	}

	// 7. Revoking tokens immediately invalidates issued access tokens.
	if err := a.remoteMCP.configure(context.Background(), remoteMCPUpdate{
		Enabled:      true,
		Port:         port,
		PublicURL:    publicURL,
		AllowManage:  &allowManage,
		AllowEdit:    &allowEdit,
		RevokeTokens: true,
	}); err != nil {
		t.Fatal(err)
	}
	revokedReq, _ := http.NewRequest(http.MethodPost, baseURL+"/mcp", strings.NewReader(`{}`))
	revokedReq.Host = hostHeader
	revokedReq.Header.Set("Content-Type", "application/json")
	revokedReq.Header.Set("Authorization", "Bearer "+refOut.AccessToken)
	revokedRes, err := rawClient.Do(revokedReq)
	if err != nil {
		t.Fatal(err)
	}
	revokedRes.Body.Close()
	if revokedRes.StatusCode != http.StatusUnauthorized {
		t.Fatalf("revoked token was still accepted: %d", revokedRes.StatusCode)
	}
}

func TestRemoteMCPSettingsRequiresHostAndPersists(t *testing.T) {
	a := testApp(t)
	port := freeRemoteMCPPort(t)
	allowManage := true
	allowEdit := true

	code, raw := call(t, a, http.MethodPut, remoteMCPSettingsPath, map[string]any{
		"enabled":      true,
		"port":         port,
		"public_url":   "https://nitra.example.com",
		"allow_manage": allowManage,
		"allow_edit":   allowEdit,
	})
	if code != http.StatusOK {
		t.Fatalf("save remote MCP settings failed: %d %s", code, raw)
	}
	var saved struct {
		CanManage bool   `json:"can_manage"`
		Enabled   bool   `json:"enabled"`
		Running   bool   `json:"running"`
		Code      string `json:"code"`
		MCPURL    string `json:"mcp_url"`
	}
	if err := json.Unmarshal(raw, &saved); err != nil || !saved.CanManage || !saved.Enabled || !saved.Running || saved.Code == "" || saved.MCPURL != "https://nitra.example.com/mcp" {
		t.Fatalf("unexpected settings response: %v %+v", err, saved)
	}

	// LAN browser must not read pairing code or mutate remote MCP settings.
	if err := a.browser.configure(context.Background(), true, freeBrowserPort(t), false); err != nil {
		t.Fatal(err)
	}
	cookie := pairBrowser(t, a)
	read := browserRequest(t, a, http.MethodGet, remoteMCPSettingsPath, "", cookie, true)
	var remoteView struct {
		CanManage bool   `json:"can_manage"`
		Code      string `json:"code"`
	}
	if err := json.NewDecoder(read.Body).Decode(&remoteView); err != nil || read.StatusCode != http.StatusForbidden || remoteView.CanManage || remoteView.Code != "forbidden" {
		t.Fatalf("LAN browser received host remote MCP credentials: %d %+v %v", read.StatusCode, remoteView, err)
	}
	write := browserRequest(t, a, http.MethodPut, remoteMCPSettingsPath, `{"enabled":false,"port":4319}`, cookie, true)
	if write.StatusCode != http.StatusForbidden {
		t.Fatalf("LAN browser modified remote MCP settings: %d", write.StatusCode)
	}

	// Persistence across restart.
	dataDir, rootDir, origCode := a.Execution.DataDir, a.Execution.Root, saved.Code
	if err := a.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := openApp(dataDir, rootDir)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if err := reopened.remoteMCP.restore(); err != nil {
		t.Fatalf("restore remote MCP: %v", err)
	}
	if reopened.remoteMCP.config.Code != origCode || reopened.remoteMCP.server == nil {
		t.Fatalf("remote MCP did not restore properly: %+v", reopened.remoteMCP.config)
	}
	// Verify local server responds to protected resource metadata after restore.
	req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:"+strconv.Itoa(port)+"/.well-known/oauth-protected-resource", nil)
	w := httptest.NewRecorder()
	reopened.remoteMCP.handler().ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("restored handler returned %d", w.Code)
	}
}
