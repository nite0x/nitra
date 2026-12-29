package httpx

import (
	"context"
	"crypto/subtle"
	"net"
	"net/http"
	"net/url"
	"strings"
)

func LocalHandler(token string, readOnly func() bool, closing func() bool, next http.Handler) http.Handler {
	return Handler(token, readOnly, closing, func(r *http.Request) bool { return IsLocalHost(r.Host) }, next)
}

func IsLocalHost(host string) bool {
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	return host == "localhost" || net.ParseIP(host) != nil && net.ParseIP(host).IsLoopback()
}

// Handler retains the API's CSRF and same-origin checks for each authenticated
// transport. The transport determines which request hosts it accepts.
func Handler(token string, readOnly func() bool, closing func() bool, allowHost func(*http.Request) bool, next http.Handler) http.Handler {
	return transportHandler(token, "http", readOnly, closing, allowHost, next)
}

type pairedBrowser struct{}

// WithBrowser marks a request after the Web listener verifies its session.
func WithBrowser(ctx context.Context) context.Context {
	return context.WithValue(ctx, pairedBrowser{}, true)
}

func BrowserContext(ctx context.Context) bool { return ctx.Value(pairedBrowser{}) == true }
func IsBrowser(r *http.Request) bool          { return BrowserContext(r.Context()) }

// BrowserHandler follows pairing and exact host validation on the Web listener.
func BrowserHandler(token, scheme string, readOnly, closing func() bool, next http.Handler) http.Handler {
	return transportHandler(token, scheme, readOnly, closing, IsBrowser, next)
}

func transportHandler(token, scheme string, readOnly, closing func() bool, allowHost func(*http.Request) bool, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		if !allowHost(r) {
			WriteError(w, 403, "仅允许本地访问")
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") {
			if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-CSRF-Token")), []byte(token)) != 1 {
				WriteError(w, 403, "页面已过期，请刷新后重试")
				return
			}
			if origin := r.Header.Get("Origin"); origin != "" {
				u, err := url.Parse(origin)
				if err != nil || u.Host != r.Host || u.Scheme != scheme {
					WriteError(w, 403, "拒绝跨站请求")
					return
				}
			}
			if readOnly() && (strings.Contains(r.URL.Path, "/chat") || strings.HasSuffix(r.URL.Path, "/sessions/new") || strings.HasPrefix(r.URL.Path, "/api/session-creations/") || strings.HasSuffix(r.URL.Path, "/manage") || r.Method == "POST" && r.URL.Path == "/api/conversation-drafts") {
				WriteError(w, 405, "对话内容仅供查看，请在终端中对话")
				return
			}
			if closing() {
				WriteError(w, 503, "后台正在退出，请稍后重新打开应用")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}
