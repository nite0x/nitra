package agy

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"time"
)

type QuotaBucket struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Window    string   `json:"window"`
	Remaining *float64 `json:"remaining_fraction"`
	ResetTime string   `json:"reset_time"`
}

type QuotaGroup struct {
	Name    string        `json:"name"`
	Buckets []QuotaBucket `json:"buckets"`
}

var (
	ErrQuotaDNS     = errors.New("Antigravity 额度服务 daily-cloudcode-pa.googleapis.com 的 DNS 解析失败，请检查此执行环境的 DNS 和代理配置。")
	ErrQuotaNetwork = errors.New("Antigravity 额度服务连接超时或网络不可用，请检查 Google 服务连通性及 HTTPS_PROXY 配置。")
	ErrQuotaAuth    = errors.New("Antigravity 认证失败或已过期，请在此执行环境运行 agy 完成登录后重试。")
	ErrQuotaTimeout = errors.New("Antigravity 额度查询超时，尚未确认认证是否成功；请检查此执行环境的网络和登录状态后重试。")
	ErrQuotaCLI     = errors.New("无法读取 Antigravity 额度，请确认已安装支持 agy usage --json 的 CLI。")
)

func ReadQuota(ctx context.Context) ([]QuotaGroup, error) {
	if bin, _ := ResolveBinary(); bin == "" {
		return nil, ErrQuotaCLI
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	// Keep startup diagnostics private and scoped to this query. The CLI's global
	// log contains unrelated conversations and must never be sent to the browser.
	log, err := os.CreateTemp("", "nitra-agy-quota-*.log")
	if err != nil {
		return nil, ErrQuotaCLI
	}
	path := log.Name()
	log.Close()
	defer os.Remove(path)
	cmd := Command(ctx, "--log-file", path, "usage", "--json")
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	if err == nil {
		var groups []QuotaGroup
		groups, err = parseQuota(out)
		if err == nil {
			return groups, nil
		}
	}
	if err != nil {
		diagnostics, _ := os.ReadFile(path)
		// Inspect only known error signatures; never return raw stderr/log content.
		detail := strings.ToLower(string(diagnostics)) + strings.ToLower(string(out))
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			detail += strings.ToLower(string(exit.Stderr))
		}
		if strings.Contains(detail, "lookup daily-cloudcode-pa.googleapis.com") {
			return nil, ErrQuotaDNS
		}
		if strings.Contains(detail, "context deadline exceeded") || strings.Contains(detail, "i/o timeout") {
			return nil, ErrQuotaNetwork
		}
		if ctx.Err() != nil {
			// A cold CLI can stall before writing its cloud failure. Probe DNS after
			// cancellation only when no explicit HTTP proxy can resolve it remotely.
			req, _ := http.NewRequest(http.MethodGet, "https://daily-cloudcode-pa.googleapis.com", nil)
			proxy, _ := http.ProxyFromEnvironment(req)
			if proxy == nil {
				probe, stop := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
				defer stop()
				if _, e := net.DefaultResolver.LookupHost(probe, "daily-cloudcode-pa.googleapis.com"); e != nil {
					return nil, ErrQuotaDNS
				}
			}
			return nil, ErrQuotaTimeout
		}
		if strings.Contains(detail, "timed out waiting for authentication") {
			return nil, ErrQuotaTimeout
		}
		if strings.Contains(detail, "authentication") || strings.Contains(detail, "not logged") || strings.Contains(detail, "unauthenticated") {
			return nil, ErrQuotaAuth
		}
		return nil, ErrQuotaCLI
	}
	return nil, ErrQuotaCLI
}

func parseQuota(out []byte) ([]QuotaGroup, error) {
	// Decode only quota fields. The CLI envelope also contains account and conversation metadata.
	var result struct {
		Status  string
		Command struct {
			Data struct {
				Groups []QuotaGroup
			}
		}
	}
	if err := json.Unmarshal(out, &result); err != nil || result.Status != "SUCCESS" || result.Command.Data.Groups == nil {
		return nil, ErrQuotaCLI
	}
	for _, group := range result.Command.Data.Groups {
		for i, bucket := range group.Buckets {
			if bucket.Remaining != nil && (*bucket.Remaining < 0 || *bucket.Remaining > 1) {
				group.Buckets[i].Remaining = nil
			}
			if reset, err := time.Parse(time.RFC3339, bucket.ResetTime); err != nil || reset.Unix() <= 0 {
				group.Buckets[i].ResetTime = ""
			}
		}
	}
	return result.Command.Data.Groups, nil
}
