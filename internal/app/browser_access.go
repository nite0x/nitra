package app

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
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

	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/web"
)

const browserCookie = "yolu_browser_session"

func browserCookieName(port int) string {
	return browserCookie + "_" + strconv.Itoa(port)
}

type browserRequestKey struct{}

func isBrowserRequest(r *http.Request) bool {
	return r.Context().Value(browserRequestKey{}) == true
}

type browserConfig struct {
	Enabled bool `json:"enabled"`
	Port    int  `json:"port"`
}

type browserDevice struct {
	ID       string    `json:"id"`
	Name     string    `json:"name"`
	LastSeen time.Time `json:"last_seen"`
	ctx      context.Context
	cancel   context.CancelFunc
}

type browserPairing struct {
	code     string
	expires  time.Time
	attempts int
}

type browserAccess struct {
	mu           sync.Mutex
	app          *App
	config       browserConfig
	listener     *browserListener
	server       *http.Server
	publicOrigin string // Immutable after startup. Only a loopback TLS terminator may supply this Host.
	pairing      browserPairing
	devices      map[[32]byte]*browserDevice
	lastError    string
	closed       bool
}

func newBrowserAccess(a *App) *browserAccess {
	b := &browserAccess{app: a, config: browserConfig{Port: 4318}, devices: make(map[[32]byte]*browserDevice)}
	raw, err := os.ReadFile(filepath.Join(a.Execution.DataDir, "browser-access.json"))
	if errors.Is(err, os.ErrNotExist) {
		return b
	}
	if err == nil {
		err = json.Unmarshal(raw, &b.config)
	}
	if err != nil {
		b.lastError = "无法读取浏览器访问设置"
	}
	return b
}

func (b *browserAccess) restore() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.lastError != "" {
		return errors.New(b.lastError)
	}
	if !b.config.Enabled {
		return nil
	}
	if b.config.Port < 1024 || b.config.Port > 65535 {
		b.lastError = "浏览器访问设置无效，请重新保存"
		return errors.New(b.lastError)
	}
	l, err := b.listen(b.config.Port)
	if err != nil {
		b.lastError = err.Error()
		return err
	}
	b.startLocked(l)
	return nil
}

// serve overrides the desktop listener for this process only.
func (b *browserAccess) serve(port int) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if port < 1024 || port > 65535 {
		return errors.New("browser port must be between 1024 and 65535")
	}
	if b.publicOrigin != "" {
		u, err := url.Parse(b.publicOrigin)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || b.publicOrigin != "https://"+u.Host || u.User != nil {
			return errors.New("public origin must be an HTTPS origin without credentials, path, query or fragment")
		}
	}
	l, err := b.listen(port)
	if err != nil {
		return err
	}
	b.config = browserConfig{Enabled: true, Port: port}
	b.lastError = ""
	b.startLocked(l)
	return nil
}

func (b *browserAccess) listen(port int) (*browserListener, error) {
	l, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		return nil, fmt.Errorf("无法启动浏览器访问（端口 %d）：%w", port, err)
	}
	return &browserListener{Listener: l, connections: make(map[*browserConn]struct{})}, nil
}

func (b *browserAccess) startLocked(l *browserListener) {
	srv := &http.Server{Handler: b.handler(b.app.handler()), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 64 << 10}
	b.listener, b.server = l, srv
	go func() {
		err := srv.Serve(l)
		b.mu.Lock()
		defer b.mu.Unlock()
		if b.server == srv {
			b.listener, b.server = nil, nil
			if err != nil && !errors.Is(err, http.ErrServerClosed) {
				b.lastError = err.Error()
			}
		}
	}()
}

// Bind the replacement before saving so port conflicts preserve the existing
// listener and settings. All updates, including shutdown, are serialized.
func (b *browserAccess) configure(ctx context.Context, enabled bool, port int, regenerate bool) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return errors.New("后台正在退出")
	}
	if port < 1024 || port > 65535 {
		return errors.New("端口必须在 1024 到 65535 之间")
	}
	config := browserConfig{Enabled: enabled, Port: port}
	var replacement *browserListener
	if enabled && (b.listener == nil || b.config.Port != port) {
		var err error
		replacement, err = b.listen(port)
		if err != nil {
			return err
		}
	}
	raw, err := json.Marshal(config)
	if err == nil {
		err = ctx.Err()
	}
	if err == nil {
		err = b.saveConfig(raw)
	}
	if err != nil {
		if replacement != nil {
			_ = replacement.Close()
		}
		return fmt.Errorf("保存浏览器访问设置失败：%w", err)
	}
	changed := config != b.config
	b.config, b.lastError = config, ""
	if changed {
		b.revokeLocked("*")
	}
	if enabled && (changed || regenerate) {
		b.generateLocked()
	}
	if !enabled || replacement != nil {
		if b.server != nil {
			_ = b.server.Close()
		}
		b.server, b.listener = nil, nil
	}
	if replacement != nil {
		b.startLocked(replacement)
	}
	return nil
}

func (b *browserAccess) saveConfig(raw []byte) error {
	f, err := os.CreateTemp(b.app.Execution.DataDir, ".browser-access-*.json")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(raw)
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), filepath.Join(b.app.Execution.DataDir, "browser-access.json"))
}

func (b *browserAccess) close() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.closed = true
	b.revokeLocked("*")
	if b.server != nil {
		_ = b.server.Close()
	}
	b.server, b.listener = nil, nil
}

// Only listener preferences persist. Legacy reusable codes are ignored and
// dropped on the next save. Sessions and pending codes die with this process.
func (b *browserAccess) generateLocked() {
	// crypto/rand.Reader fails fatally on entropy failure.
	n, err := rand.Int(rand.Reader, big.NewInt(100_000_000))
	if err != nil {
		panic(err)
	}
	b.pairing = browserPairing{fmt.Sprintf("%08d", n), time.Now().Add(5 * time.Minute), 5}
}

func (b *browserAccess) pair() (string, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed || b.server == nil {
		return "", errors.New("browser access is disabled")
	}
	b.generateLocked()
	return b.pairing.code, nil
}

func (b *browserAccess) revokeLocked(id string) {
	if id == "*" {
		b.pairing = browserPairing{}
	}
	for hash, d := range b.devices {
		if id == "*" || id == d.ID || d.ctx.Err() != nil {
			d.cancel()
			delete(b.devices, hash)
		}
	}
}

func (a *App) browserAccessHandler(w http.ResponseWriter, r *http.Request) {
	b := a.browser
	if b == nil || isBrowserRequest(r) {
		httpx.WriteError(w, http.StatusForbidden, "请在主机上的 Nitra 中配置浏览器访问")
		return
	}
	var input struct {
		Enabled    bool   `json:"enabled"`
		Port       int    `json:"port"`
		Regenerate bool   `json:"regenerate_code"`
		Revoke     string `json:"revoke"`
	}
	if r.Method == http.MethodPut {
		if !httpx.Decode(w, r, &input) {
			return
		}
		if input.Revoke == "" {
			if err := b.configure(r.Context(), input.Enabled, input.Port, input.Regenerate); err != nil {
				httpx.WriteError(w, http.StatusConflict, err.Error())
				return
			}
		}
	}
	b.mu.Lock()
	b.revokeLocked(input.Revoke)
	devices := make([]browserDevice, 0, len(b.devices))
	for _, d := range b.devices {
		devices = append(devices, *d)
	}
	slices.SortFunc(devices, func(a, b browserDevice) int { return b.LastSeen.Compare(a.LastSeen) })
	address := b.publicOrigin
	if address == "" {
		address = "http://127.0.0.1:" + strconv.Itoa(b.config.Port)
	}
	result := map[string]any{
		"enabled": b.config.Enabled, "port": b.config.Port, "code": "",
		"running": b.server != nil, "error": b.lastError, "can_manage": true,
		"addresses": []string{address}, "devices": devices,
	}
	if time.Now().Before(b.pairing.expires) {
		result["code"] = b.pairing.code
		result["code_expires_at"] = b.pairing.expires
	}
	b.mu.Unlock()
	httpx.WriteJSON(w, http.StatusOK, result)
}

func (b *browserAccess) validOrigin(r *http.Request, port int) bool {
	origin := "http://" + r.Host
	if b.publicOrigin != "" {
		origin = "https://" + r.Host
		if origin != b.publicOrigin {
			return false
		}
	} else if r.Host != "localhost:"+strconv.Itoa(port) && r.Host != "127.0.0.1:"+strconv.Itoa(port) {
		return false
	}
	origins := r.Header.Values("Origin")
	if len(origins) == 0 {
		return r.Method == http.MethodGet || r.Method == http.MethodHead
	}
	return len(origins) == 1 && origins[0] == origin
}

func (b *browserAccess) cookie(port int) *http.Cookie {
	name := browserCookieName(port)
	if b.publicOrigin != "" {
		name = "__Host-" + name
	}
	return &http.Cookie{Name: name, Path: "/", Secure: b.publicOrigin != "", HttpOnly: true, SameSite: http.SameSiteStrictMode}
}

func (b *browserAccess) handler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "same-origin")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		b.mu.Lock()
		port, enabled := b.config.Port, b.config.Enabled && !b.closed
		b.mu.Unlock()
		if !enabled {
			httpx.WriteError(w, http.StatusServiceUnavailable, "浏览器访问已关闭")
			return
		}
		if !b.validOrigin(r, port) {
			httpx.WriteError(w, http.StatusForbidden, "拒绝跨站请求")
			return
		}
		if r.Method == http.MethodGet {
			switch r.URL.Path {
			case "/ui/i18n.js", "/core/browser-login.css", "/core/appearance.css", "/core/appearance.js", "/nitra.svg":
				http.FileServer(http.FS(web.Assets)).ServeHTTP(w, r)
				return
			}
		}
		cookie := b.cookie(port)
		if r.URL.Path == "/browser-login" {
			b.login(w, r, port, cookie)
			return
		}
		session, _ := r.Cookie(cookie.Name)
		if session == nil {
			unauthorizedBrowser(w, r)
			return
		}
		b.mu.Lock()
		d := b.devices[sha256.Sum256([]byte(session.Value))]
		if d == nil || d.ctx.Err() != nil || b.config.Port != port {
			b.mu.Unlock()
			unauthorizedBrowser(w, r)
			return
		}
		d.LastSeen = time.Now()
		if r.URL.Path == "/browser-logout" {
			if r.Method != http.MethodPost {
				b.mu.Unlock()
				httpx.WriteError(w, http.StatusMethodNotAllowed, "请使用 POST")
				return
			}
			b.revokeLocked(d.ID)
			b.mu.Unlock()
			cookie.MaxAge = -1
			http.SetCookie(w, cookie)
			http.Redirect(w, r, "/browser-login", http.StatusSeeOther)
			return
		}
		b.mu.Unlock()
		// Cancel in-flight streams on logout, revocation or expiry. Agent
		// execution owns a separate lifetime independent of these requests.
		ctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		unregister := context.AfterFunc(d.ctx, cancel)
		defer unregister()
		next.ServeHTTP(w, r.WithContext(context.WithValue(ctx, browserRequestKey{}, true)))
	})
}

func unauthorizedBrowser(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") || strings.HasPrefix(r.URL.Path, "/terminal-stream/") {
		httpx.WriteError(w, http.StatusUnauthorized, "浏览器登录已过期，请刷新页面并输入配对码")
	} else {
		http.Redirect(w, r, "/browser-login", http.StatusSeeOther)
	}
}

func (b *browserAccess) login(w http.ResponseWriter, r *http.Request, port int, cookie *http.Cookie) {
	switch r.Method {
	case http.MethodPost:
		r.Body = http.MaxBytesReader(w, r.Body, 4096)
		if err := r.ParseForm(); err != nil {
			httpx.WriteError(w, http.StatusBadRequest, "请求格式不正确")
			return
		}
		if b.exchange(port, r.PostForm.Get("code"), r.UserAgent(), cookie) {
			http.SetCookie(w, cookie)
			http.Redirect(w, r, "/", http.StatusSeeOther)
			return
		}
	case http.MethodGet:
	default:
		w.Header().Set("Allow", "GET, POST")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	web.BrowserLogin(w, b.app.uiLanguage(), r.Method == http.MethodPost)
}

func (b *browserAccess) exchange(port int, code, agent string, cookie *http.Cookie) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	p := &b.pairing
	if b.closed || !b.config.Enabled || port != b.config.Port || p.attempts == 0 || !time.Now().Before(p.expires) {
		return false
	}
	if subtle.ConstantTimeCompare([]byte(code), []byte(p.code)) != 1 {
		p.attempts--
		if p.attempts == 0 {
			*p = browserPairing{}
		}
		return false
	}
	*p = browserPairing{}
	b.revokeLocked("")
	if len(b.devices) >= 64 {
		return false
	}
	cookie.Value = rand.Text()
	cookie.Expires = time.Now().Add(24 * time.Hour)
	cookie.MaxAge = 86400
	ctx, cancel := context.WithDeadline(context.Background(), cookie.Expires)
	name := "Browser"
	for _, platform := range []string{"iPhone", "iPad", "Android", "Windows", "Macintosh", "Linux"} {
		if strings.Contains(agent, platform) {
			name = platform
			break
		}
	}
	b.devices[sha256.Sum256([]byte(cookie.Value))] = &browserDevice{ID: rand.Text(), Name: name, LastSeen: time.Now(), ctx: ctx, cancel: cancel}
	return true
}
