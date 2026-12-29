package app

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func freeBrowserPort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := l.Addr().(*net.TCPAddr).Port
	_ = l.Close()
	return port
}

func browserRequest(t *testing.T, a *App, method, path, body string, cookie *http.Cookie, csrf bool) *http.Response {
	t.Helper()
	address := "http://127.0.0.1:" + strconv.Itoa(a.browser.config.Port)
	r, err := http.NewRequest(method, address+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if method != http.MethodGet {
		r.Header.Set("Origin", address)
	}
	if path == "/browser-login" {
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	} else {
		r.Header.Set("Content-Type", "application/json")
	}
	if cookie != nil {
		r.AddCookie(cookie)
	}
	if csrf {
		r.Header.Set("X-CSRF-Token", a.browserToken())
	}
	client := &http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{Proxy: nil}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	t.Cleanup(client.CloseIdleConnections)
	response, err := client.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { response.Body.Close() })
	return response
}

func pairBrowser(t *testing.T, a *App) *http.Cookie {
	t.Helper()
	response := browserRequest(t, a, "POST", "/browser-login", url.Values{"code": {a.browser.pairing.code}}.Encode(), nil, false)
	if response.StatusCode != http.StatusSeeOther || len(response.Cookies()) != 1 {
		t.Fatalf("pairing failed: %d", response.StatusCode)
	}
	cookie := response.Cookies()[0]
	if !cookie.HttpOnly || cookie.SameSite != http.SameSiteStrictMode {
		t.Fatal("missing browser cookie protections")
	}
	return cookie
}

func TestBrowserAccessAuthenticationAndSharedApplication(t *testing.T) {
	a := testApp(t)
	if a.browser.config.Enabled || a.browser.server != nil {
		t.Fatal("new profiles must default to local access")
	}
	port := freeBrowserPort(t)
	if err := a.browser.configure(context.Background(), true, port, false); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/", "/?app-page=test", "/chat/assistant.js", "/app.html"} {
		if response := browserRequest(t, a, "GET", path, "", nil, false); response.StatusCode != http.StatusSeeOther {
			t.Fatalf("unpaired page %s: %d", path, response.StatusCode)
		}
	}
	for _, path := range []string{"/api/state", "/api/runs/events", "/api/sessions/example/chat/events", "/terminal-stream/example"} {
		if response := browserRequest(t, a, "GET", path, "", nil, true); response.StatusCode != http.StatusUnauthorized {
			t.Fatalf("instance token bypassed pairing for %s: %d", path, response.StatusCode)
		}
	}
	response := browserRequest(t, a, "GET", "/browser-login", "", nil, false)
	// no-referrer causes HTML form POSTs to send Origin: null in Chromium.
	if response.Header.Get("Referrer-Policy") != "same-origin" {
		t.Fatal("login forms must retain a same-origin Origin header")
	}
	page, _ := io.ReadAll(response.Body)
	if response.StatusCode != 200 || strings.Contains(string(page), a.token) || strings.Contains(string(page), a.browser.pairing.code) {
		t.Fatal("login page disclosed application credentials")
	}
	if response := browserRequest(t, a, "POST", "/browser-login", "code=wrong", nil, false); response.StatusCode != 401 {
		t.Fatal("wrong pairing code accepted")
	}
	cookie := pairBrowser(t, a)
	response = browserRequest(t, a, "GET", "/", "", cookie, false)
	page, _ = io.ReadAll(response.Body)
	if response.StatusCode != 200 || !strings.Contains(string(page), a.browserToken()) || strings.Contains(string(page), a.token) {
		t.Fatal("authenticated browser did not receive the shared application")
	}
	if response := browserRequest(t, a, "GET", "/api/state", "", cookie, false); response.StatusCode != 403 {
		t.Fatal("pairing bypassed CSRF checks")
	}
	response = browserRequest(t, a, "GET", "/api/state", "", cookie, true)
	var state struct {
		Root string `json:"root"`
	}
	if err := json.NewDecoder(response.Body).Decode(&state); err != nil || response.StatusCode != 200 || state.Root != a.Execution.Root {
		t.Fatalf("browser did not use the host execution environment: %d %v", response.StatusCode, err)
	}
	response = browserRequest(t, a, "GET", "/api/settings/browser-access", "", cookie, true)
	if response.StatusCode != 403 {
		t.Fatal("remote browser received pairing management credentials")
	}
	for _, path := range []string{"/api/settings/browser-access", "/api/service/stop", "/api/dialogs/directory"} {
		method := "POST"
		if path == "/api/settings/browser-access" {
			method = "PUT"
		}
		if response := browserRequest(t, a, method, path, `{}`, cookie, true); response.StatusCode != 403 {
			t.Fatalf("remote browser reached host control %s: %d", path, response.StatusCode)
		}
	}
	response = browserRequest(t, a, "PUT", "/api/settings/language", `{"language":"en"}`, cookie, true)
	if response.StatusCode != 403 {
		t.Fatal("authenticated browser changed host preferences")
	}
	response = browserRequest(t, a, "POST", "/browser-logout", "", cookie, false)
	if response.StatusCode != 303 || len(response.Cookies()) != 1 || response.Cookies()[0].MaxAge != -1 {
		t.Fatal("browser logout did not clear its cookie")
	}
	if browserRequest(t, a, "GET", "/api/state", "", cookie, true).StatusCode != 401 {
		t.Fatal("logged out cookie still usable")
	}
}

func TestBrowserAccessHostOriginAndCookieValidation(t *testing.T) {
	a := testApp(t)
	port := freeBrowserPort(t)
	if err := a.browser.configure(context.Background(), true, port, false); err != nil {
		t.Fatal(err)
	}
	cookie := pairBrowser(t, a)
	handler := a.browser.handler(a.handler())
	address := "http://127.0.0.1:" + strconv.Itoa(port)
	for _, scenario := range []struct {
		name, path, host, origin, code string
		status                         int
	}{
		{"foreign-host", "/", "evil.example:" + strconv.Itoa(port), "", "", 403},
		{"wrong-port", "/", "127.0.0.1:1", "", "", 403},
		{"foreign-login-origin", "/browser-login", "", "http://evil.example", "code=" + a.browser.pairing.code, 403},
		{"missing-login-origin", "/browser-login", "", "", "code=" + a.browser.pairing.code, 403},
		{"foreign-api-origin", "/api/settings/language", "", "http://evil.example", `{"language":"en"}`, 403},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			r := httptest.NewRequest("POST", address+scenario.path, strings.NewReader(scenario.code))
			if scenario.host != "" {
				r.Host = scenario.host
			}
			r.Header.Set("Origin", scenario.origin)
			r.Header.Set("X-CSRF-Token", a.browserToken())
			r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
			r.AddCookie(cookie)
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if w.Code != scenario.status {
				t.Fatalf("got %d: %s", w.Code, w.Body.String())
			}
		})
	}
	for _, path := range []string{"/browser-login", "/api/settings/browser-access"} {
		r := httptest.NewRequest("GET", "http://localhost:4317"+path, nil)
		r.Host = "192.168.1.20:4317"
		w := httptest.NewRecorder()
		a.handler().ServeHTTP(w, r)
		if w.Code != 403 {
			t.Fatal("desktop transport accepted a nonlocal host")
		}
	}
	bad := *cookie
	bad.Value += "tampered"
	if response := browserRequest(t, a, "GET", "/api/state", "", &bad, true); response.StatusCode != 401 {
		t.Fatal("tampered cookie accepted")
	}
	a.browser.mu.Lock()
	d := a.browser.devices[sha256.Sum256([]byte(cookie.Value))]
	d.cancel()
	d.ctx, d.cancel = context.WithDeadline(context.Background(), time.Now().Add(-time.Minute))
	a.browser.mu.Unlock()
	if browserRequest(t, a, "GET", "/api/state", "", cookie, true).StatusCode != 401 {
		t.Fatal("expired cookie accepted")
	}
}

func TestBrowserAccessPersistencePortConflictAndRevocation(t *testing.T) {
	a := testApp(t)
	ctx := context.Background()
	port := freeBrowserPort(t)
	if err := a.browser.configure(ctx, true, port, false); err != nil {
		t.Fatal(err)
	}
	oldCode := a.browser.pairing.code
	cookie := pairBrowser(t, a)
	occupied, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer occupied.Close()
	if err := a.browser.configure(ctx, true, occupied.Addr().(*net.TCPAddr).Port, false); err == nil {
		t.Fatal("occupied port accepted")
	}
	if a.browser.config.Port != port {
		t.Fatal("port failure changed active settings")
	}
	if response := browserRequest(t, a, "GET", "/api/state", "", cookie, true); response.StatusCode != 200 {
		t.Fatal("port failure interrupted current access")
	}
	if err := a.browser.configure(ctx, true, port, true); err != nil {
		t.Fatal(err)
	}
	if a.browser.pairing.code == "" {
		t.Fatal("pairing code was not changed")
	}
	if response := browserRequest(t, a, "GET", "/api/state", "", cookie, true); response.StatusCode != 200 {
		t.Fatal("creating a second code disconnected another device")
	}
	data, root := a.Execution.DataDir, a.Execution.Root
	saved, err := os.ReadFile(filepath.Join(data, "browser-access.json"))
	if err != nil || strings.Contains(string(saved), "code") || strings.Contains(string(saved), oldCode) {
		t.Fatal("credential saved on disk")
	}
	if err := a.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := openApp(data, root)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if err := reopened.browser.restore(); err != nil {
		t.Fatal(err)
	}
	if reopened.browser.pairing.code != "" || browserRequest(t, reopened, "GET", "/api/state", "", cookie, true).StatusCode != 401 {
		t.Fatal("credential survived restart")
	}
	if _, err := reopened.browser.pair(); err != nil {
		t.Fatal(err)
	}
	cookie = pairBrowser(t, reopened)
	if err := reopened.browser.configure(ctx, false, port, false); err != nil {
		t.Fatal(err)
	}
	if reopened.browser.server != nil {
		t.Fatal("disabled listener is still active")
	}
	l, err := net.Listen("tcp4", "127.0.0.1:"+strconv.Itoa(port))
	if err != nil {
		t.Fatalf("disabled listener retained its port: %v", err)
	}
	_ = l.Close()
	if err := reopened.browser.configure(ctx, true, port, false); err != nil {
		t.Fatal(err)
	}
	if response := browserRequest(t, reopened, "GET", "/api/state", "", cookie, true); response.StatusCode != 401 {
		t.Fatal("old browser session survived disable and enable")
	}
}

func TestBrowserAccessSaveFailurePreservesListener(t *testing.T) {
	a := testApp(t)
	port := freeBrowserPort(t)
	if err := a.browser.configure(context.Background(), true, port, false); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(a.Execution.DataDir, "browser-access.json")
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(file, 0700); err != nil {
		t.Fatal(err)
	}
	if err := a.browser.configure(context.Background(), true, freeBrowserPort(t), true); err == nil {
		t.Fatal("save failure was ignored")
	}
	cookie := pairBrowser(t, a)
	if response := browserRequest(t, a, "GET", "/api/state", "", cookie, true); response.StatusCode != 200 {
		t.Fatal("save failure interrupted active access")
	}
}

func TestBrowserAccessDisableClosesHijackedConnections(t *testing.T) {
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	listener := &browserListener{Listener: l, connections: make(map[*browserConn]struct{})}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		_, _, _ = conn.ReadMessage()
	})}
	go server.Serve(listener)
	defer server.Close()
	conn, _, err := websocket.DefaultDialer.Dial("ws://"+l.Addr().String(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := server.Close(); err != nil {
		t.Fatal(err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(time.Second))
	if _, _, err := conn.ReadMessage(); err == nil {
		t.Fatal("hijacked connection survived shutdown")
	} else if timeout, ok := err.(net.Error); ok && timeout.Timeout() {
		t.Fatal("hijacked connection was left open")
	}
}

func TestBrowserAccessRejectsTerminal(t *testing.T) {
	a := testApp(t)
	port := freeBrowserPort(t)
	if err := a.browser.configure(context.Background(), true, port, false); err != nil {
		t.Fatal(err)
	}
	cookie := pairBrowser(t, a)
	for _, path := range []string{"/api/terminals", "/api/terminals/example/ticket"} {
		if got := browserRequest(t, a, "POST", path, "{}", cookie, true).StatusCode; got != 403 {
			t.Fatalf("%s: %d", path, got)
		}
	}
	address := "127.0.0.1:" + strconv.Itoa(port)
	headers := http.Header{"Origin": {"http://" + address}}
	for _, want := range []int{401, 403} {
		conn, resp, err := websocket.DefaultDialer.Dial("ws://"+address+"/terminal-stream/example", headers)
		if err == nil {
			conn.Close()
			t.Fatal("browser opened a terminal socket")
		}
		if resp == nil || resp.StatusCode != want {
			t.Fatalf("want %d, got %v", want, resp)
		}
		resp.Body.Close()
		headers.Set("Cookie", cookie.Name+"="+cookie.Value)
	}
}

func TestBrowserAccessOneTimePairing(t *testing.T) {
	a := testApp(t)
	b := a.browser
	port := freeBrowserPort(t)
	if err := b.serve(port); err != nil {
		t.Fatal(err)
	}
	if !b.listener.Addr().(*net.TCPAddr).IP.IsLoopback() {
		t.Fatal("non-loopback listener")
	}
	code, err := b.pair()
	if err != nil || len(code) != 8 {
		t.Fatal("expected numeric pairing code")
	}
	for range 5 {
		if browserRequest(t, a, "POST", "/browser-login", "code=wrong", nil, false).StatusCode != 401 {
			t.Fatal("wrong code accepted")
		}
	}
	if browserRequest(t, a, "POST", "/browser-login", "code="+code, nil, false).StatusCode != 401 {
		t.Fatal("attempt limit bypassed")
	}
	code, err = b.pair()
	if err != nil {
		t.Fatal(err)
	}
	b.mu.Lock()
	b.pairing.expires = time.Now().Add(-time.Minute)
	b.mu.Unlock()
	if browserRequest(t, a, "POST", "/browser-login", "code="+code, nil, false).StatusCode != 401 {
		t.Fatal("expired code accepted")
	}
	code, err = b.pair()
	if err != nil {
		t.Fatal(err)
	}
	results := make(chan bool, 16)
	for range cap(results) {
		go func() { results <- b.exchange(port, code, "", b.cookie(port)) }()
	}
	accepted := 0
	for range cap(results) {
		if <-results {
			accepted++
		}
	}
	if accepted != 1 {
		t.Fatalf("code redeemed %d times", accepted)
	}
	if browserRequest(t, a, "POST", "/browser-login", "code="+code, nil, false).StatusCode != 401 {
		t.Fatal("replayed code accepted")
	}
}

func TestBrowserAccessRevokeDuringStream(t *testing.T) {
	a := testApp(t)
	b := a.browser
	port := freeBrowserPort(t)
	if err := b.configure(context.Background(), true, port, false); err != nil {
		t.Fatal(err)
	}
	one := pairBrowser(t, a)
	if _, err := b.pair(); err != nil {
		t.Fatal(err)
	}
	two := pairBrowser(t, a)
	address := "http://127.0.0.1:" + strconv.Itoa(port)
	started, done := make(chan struct{}), make(chan struct{})
	req := httptest.NewRequest("GET", address+"/api/runs/events", nil)
	req.AddCookie(one)
	go func() {
		defer close(done)
		b.handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			close(started)
			<-r.Context().Done()
		})).ServeHTTP(httptest.NewRecorder(), req)
	}()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("event stream did not start")
	}
	manage := func(id string) []browserDevice {
		t.Helper()
		method := "GET"
		if id != "" {
			method = "PUT"
		}
		r := httptest.NewRequest(method, "/api/settings/browser-access", strings.NewReader(`{"revoke":"`+id+`"}`))
		w := httptest.NewRecorder()
		a.browserAccessHandler(w, r)
		var view struct {
			Devices []browserDevice `json:"devices"`
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &view) != nil {
			t.Fatal("device management failed")
		}
		return view.Devices
	}
	if len(manage("")) != 2 {
		t.Fatal("expected two devices")
	}
	b.mu.Lock()
	id := b.devices[sha256.Sum256([]byte(one.Value))].ID
	b.mu.Unlock()
	if len(manage(id)) != 1 {
		t.Fatal("device removal failed")
	}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("revoked stream remained open")
	}
	if browserRequest(t, a, "GET", "/api/state", "", one, true).StatusCode != 401 || browserRequest(t, a, "GET", "/api/state", "", two, true).StatusCode != 200 {
		t.Fatal("revocation was not device specific")
	}
	if len(manage("*")) != 0 || browserRequest(t, a, "GET", "/api/state", "", two, true).StatusCode != 401 {
		t.Fatal("bulk revocation failed")
	}
}

func TestBrowserAccessPublicOrigin(t *testing.T) {
	a := testApp(t)
	b := a.browser
	port := freeBrowserPort(t)
	for _, bad := range []string{"http://nitra.example", "https://nitra.example/path", "https://name@nitra.example", "https://nitra.example?admin", "https://nitra.example#foo"} {
		b.publicOrigin = bad
		if err := b.serve(port); err == nil {
			t.Fatal("invalid proxy origin accepted")
		}
	}
	b.publicOrigin = "https://nitra.example"
	if err := b.serve(port); err != nil {
		t.Fatal(err)
	}
	code, err := b.pair()
	if err != nil {
		t.Fatal(err)
	}
	handler := b.handler(a.handler())
	login := func(host, origin string) *http.Response {
		r := httptest.NewRequest("POST", "http://"+host+"/browser-login", strings.NewReader("code="+code))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		r.Header.Set("Origin", origin)
		r.Header.Set("X-Forwarded-Host", "nitra.example")
		r.Header.Set("X-Forwarded-Proto", "https")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w.Result()
	}
	if login("127.0.0.1:"+strconv.Itoa(port), b.publicOrigin).StatusCode != 403 || login("nitra.example", "http://nitra.example").StatusCode != 403 {
		t.Fatal("proxy header bypass")
	}
	resp := login("nitra.example", b.publicOrigin)
	if resp.StatusCode != 303 || len(resp.Cookies()) != 1 || !resp.Cookies()[0].Secure || !strings.HasPrefix(resp.Cookies()[0].Name, "__Host-") {
		t.Fatal("insecure proxy cookie")
	}
	for _, tc := range []struct {
		origin, token string
		want          int
	}{
		{b.publicOrigin, a.browserToken(), 200},
		{"https://other.example", a.browserToken(), 403},
		{b.publicOrigin, a.token, 403},
	} {
		r := httptest.NewRequest("GET", "http://nitra.example/api/state", nil)
		r.Header.Set("Origin", tc.origin)
		r.Header.Set("X-CSRF-Token", tc.token)
		r.AddCookie(resp.Cookies()[0])
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Fatalf("proxy API status %d, expected %d", w.Code, tc.want)
		}
	}
}
