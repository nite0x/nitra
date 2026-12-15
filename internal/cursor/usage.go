package cursor

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

var (
	ErrUsageAuth        = errors.New("Cursor 额度认证不可用或已过期，请在此执行环境运行 cursor-agent login 后重试。")
	ErrUsageNetwork     = errors.New("无法连接 Cursor 额度服务，请检查此执行环境的 DNS、网络和 HTTPS_PROXY 配置。")
	ErrUsageUnavailable = errors.New("Cursor 额度服务暂不可用，请稍后重试。")
	ErrUsageSchema      = errors.New("Cursor 未返回可识别的账号额度，当前账号类型或接口版本可能不支持此查询。")
)

type UsageWindow struct {
	ID          string   `json:"id"`
	UsedPercent *float64 `json:"used_percent"`
	UsedCents   *float64 `json:"used_cents,omitempty"`
	LimitCents  *float64 `json:"limit_cents,omitempty"`
}
type Usage struct {
	Windows   []UsageWindow `json:"windows"`
	ResetAt   int64         `json:"reset_at,omitempty"`
	Unlimited bool          `json:"unlimited"`
	CheckedAt int64         `json:"checked_at"`
}

// Credentials stay on the execution host and are sent only to Cursor's fixed
// first-party origin. Never return provider payloads or credentials to the UI.
func cursorUsageToken(ctx context.Context) (string, error) {
	if token := strings.TrimSpace(os.Getenv("CURSOR_AUTH_TOKEN")); token != "" {
		return token, nil
	}
	if os.Getenv("AGENT_CLI_CREDENTIAL_STORE") == "memory" {
		return "", ErrUsageAuth
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", ErrUsageAuth
	}
	path := filepath.Join(home, ".cursor", "auth.json")
	if runtime.GOOS == "linux" {
		root := os.Getenv("XDG_CONFIG_HOME")
		if root == "" {
			root = filepath.Join(home, ".config")
		}
		path = filepath.Join(root, "cursor", "auth.json")
	}
	if runtime.GOOS == "windows" {
		path = filepath.Join(os.Getenv("APPDATA"), "Cursor", "auth.json")
	}
	if runtime.GOOS == "darwin" && os.Getenv("AGENT_CLI_CREDENTIAL_STORE") != "file" {
		secretCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		cmd := exec.CommandContext(secretCtx, "/usr/bin/security", "find-generic-password", "-s", "cursor-access-token", "-a", "cursor-user", "-w")
		cmd.WaitDelay = time.Second
		if out, err := cmd.Output(); err == nil && len(strings.TrimSpace(string(out))) > 0 {
			return strings.TrimSpace(string(out)), nil
		}
	}
	var auth struct {
		AccessToken string `json:"accessToken"`
		SignedOut   bool   `json:"signedOut"`
		StoredIn    string `json:"storedIn"`
	}
	if out, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(out, &auth)
	}
	if auth.SignedOut {
		return "", ErrUsageAuth
	}
	if auth.AccessToken != "" {
		return auth.AccessToken, nil
	}
	if runtime.GOOS == "linux" && os.Getenv("AGENT_CLI_CREDENTIAL_STORE") != "file" {
		secretCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		cmd := exec.CommandContext(secretCtx, "secret-tool", "lookup", "service", "cursor-credentials", "account", "cursor-user")
		cmd.WaitDelay = time.Second
		if out, err := cmd.Output(); err == nil {
			if json.Unmarshal(out, &auth) == nil && auth.AccessToken != "" {
				return auth.AccessToken, nil
			}
		}
	}
	return "", ErrUsageAuth
}

func ReadUsage(ctx context.Context) (*Usage, error) {
	ctx, cancel := context.WithTimeout(ctx, 18*time.Second)
	defer cancel()
	token, err := cursorUsageToken(ctx)
	if err != nil {
		return nil, err
	}
	client := &http.Client{Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return readUsage(ctx, client, token)
}

func readUsage(ctx context.Context, client *http.Client, token string) (*Usage, error) {
	// This is the same Connect RPC shipped in the Cursor CLI. REST summary is a
	// fallback for accounts whose RPC no longer includes a plan window.
	paths := []string{"/aiserver.v1.DashboardService/GetCurrentPeriodUsage", "/auth/usage-summary"}
	for i, path := range paths {
		method := http.MethodPost
		var body io.Reader = strings.NewReader("{}")
		if i == 1 {
			method = http.MethodGet
			body = nil
		}
		req, _ := http.NewRequestWithContext(ctx, method, "https://api2.cursor.sh"+path, body)
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Connect-Protocol-Version", "1")
		req.Header.Set("X-Cursor-Client-Type", "cli")
		req.Header.Set("User-Agent", "nitra")
		res, err := client.Do(req)
		if err != nil {
			return nil, ErrUsageNetwork
		}
		data, readErr := io.ReadAll(io.LimitReader(res.Body, 2<<20))
		res.Body.Close()
		if res.StatusCode == 401 || res.StatusCode == 403 {
			return nil, ErrUsageAuth
		}
		if readErr != nil {
			return nil, ErrUsageNetwork
		}
		if res.StatusCode != 200 {
			if i == 0 && (res.StatusCode == 404 || res.StatusCode == 501) {
				continue
			}
			return nil, ErrUsageUnavailable
		}
		if usage, err := parseUsage(data); err == nil {
			return usage, nil
		}
	}
	return nil, ErrUsageSchema
}

func parseUsage(data []byte) (*Usage, error) {
	type plan struct {
		Auto  *float64 `json:"autoPercentUsed"`
		API   *float64 `json:"apiPercentUsed"`
		Total *float64 `json:"totalPercentUsed"`
	}
	type spend struct {
		Enabled *bool    `json:"enabled"`
		Used    *float64 `json:"used"`
		Limit   *float64 `json:"limit"`
	}
	var raw struct {
		End        json.RawMessage `json:"billingCycleEnd"`
		Unlimited  bool            `json:"isUnlimited"`
		Plan       *plan           `json:"planUsage"`
		Individual struct {
			Plan     *plan  `json:"plan"`
			OnDemand *spend `json:"onDemand"`
			Overall  *spend `json:"overall"`
		} `json:"individualUsage"`
		Spend *struct {
			Used  *float64 `json:"individualUsed"`
			Limit *float64 `json:"individualLimit"`
		} `json:"spendLimitUsage"`
	}
	if json.Unmarshal(data, &raw) != nil {
		return nil, ErrUsageSchema
	}
	result := &Usage{Windows: []UsageWindow{}, Unlimited: raw.Unlimited, CheckedAt: time.Now().Unix()}
	var end string
	if json.Unmarshal(raw.End, &end) != nil {
		end = string(raw.End)
	}
	if n, err := strconv.ParseInt(end, 10, 64); err == nil && n > 0 {
		if n > 1e11 {
			n /= 1000
		}
		result.ResetAt = n
	} else if t, err := time.Parse(time.RFC3339, end); err == nil {
		result.ResetAt = t.Unix()
	}
	p := raw.Plan
	if raw.Individual.Plan != nil {
		p = raw.Individual.Plan
	}
	if p != nil && !raw.Unlimited {
		for _, w := range []UsageWindow{{ID: "auto", UsedPercent: p.Auto}, {ID: "api", UsedPercent: p.API}, {ID: "total", UsedPercent: p.Total}} {
			if validAmount(w.UsedPercent) {
				result.Windows = append(result.Windows, w)
			}
		}
	}
	addSpend := func(id string, used, limit *float64) {
		if !validAmount(used) {
			return
		}
		w := UsageWindow{ID: id, UsedCents: used}
		if validAmount(limit) {
			w.LimitCents = limit
			if *limit > 0 {
				percent := *used / *limit * 100
				w.UsedPercent = &percent
			}
		}
		result.Windows = append(result.Windows, w)
	}
	if d := raw.Individual.OnDemand; d != nil && (d.Enabled == nil || *d.Enabled) {
		addSpend("on_demand", d.Used, d.Limit)
	}
	if len(result.Windows) == 0 && raw.Individual.Overall != nil {
		d := raw.Individual.Overall
		if d.Enabled == nil || *d.Enabled {
			addSpend("spend", d.Used, d.Limit)
		}
	}
	if raw.Spend != nil {
		addSpend("on_demand", raw.Spend.Used, raw.Spend.Limit)
	}
	if len(result.Windows) == 0 && !result.Unlimited {
		return nil, ErrUsageSchema
	}
	return result, nil
}
func validAmount(v *float64) bool {
	return v != nil && !math.IsNaN(*v) && !math.IsInf(*v, 0) && *v >= 0
}
