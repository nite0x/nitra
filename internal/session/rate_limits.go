package session

import (
	"context"
	"net/http"
	"time"

	"github.com/nite0x/nitra/internal/agy"
	"github.com/nite0x/nitra/internal/cursor"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
)

type RateLimitWindow struct {
	UsedPercent        *float64 `json:"usedPercent"`
	WindowDurationMins *int     `json:"windowDurationMins"`
	ResetsAt           *int64   `json:"resetsAt"`
}

type RateLimitSnapshot struct {
	LimitID   string           `json:"limitId,omitempty"`
	LimitName string           `json:"limitName,omitempty"`
	PlanType  string           `json:"planType,omitempty"`
	Primary   *RateLimitWindow `json:"primary"`
	Secondary *RateLimitWindow `json:"secondary"`
}

type RateLimitsResponse struct {
	RateLimits          *RateLimitSnapshot           `json:"rateLimits"`
	RateLimitsByLimitID map[string]RateLimitSnapshot `json:"rateLimitsByLimitId,omitempty"`
	ResetCredits        *RateLimitResetCredits       `json:"rateLimitResetCredits"`
	CheckedAt           int64                        `json:"checkedAt"`
}

type RateLimitResetCredits struct {
	AvailableCount int                  `json:"availableCount"`
	Credits        []RateLimitResetCard `json:"credits"`
}

type RateLimitResetCard struct {
	ID          string `json:"id"`
	ResetType   string `json:"resetType"`
	Status      string `json:"status"`
	GrantedAt   int64  `json:"grantedAt"`
	ExpiresAt   *int64 `json:"expiresAt"`
	Title       string `json:"title"`
	Description string `json:"description"`
}

// Account limits are independent of threads. Reuse the environment's read-only
// Codex channel and cache briefly so opening multiple conversation pages is cheap.
func (s *Service) RateLimitsHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	s.rateLimitsMu.Lock()
	defer s.rateLimitsMu.Unlock()
	if s.rateLimits != nil && r.URL.Query().Get("refresh") != "1" && time.Since(time.Unix(s.rateLimits.CheckedAt, 0)) < time.Minute {
		httpx.WriteJSON(w, http.StatusOK, s.rateLimits)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	c, err := s.openSessions(ctx)
	if err != nil {
		httpx.WriteError(w, http.StatusServiceUnavailable, "暂时无法读取 Codex 额度，请确认此环境中的 Codex 已登录后重试。")
		return
	}
	defer c.Close()
	var result RateLimitsResponse
	if err := c.Call("account/rateLimits/read", map[string]any{}, &result); err != nil {
		httpx.WriteError(w, http.StatusServiceUnavailable, "暂时无法读取 Codex 额度；当前登录方式可能不支持额度查询，请稍后重试。")
		return
	}
	result.CheckedAt = time.Now().Unix()
	s.rateLimits = &result
	httpx.WriteJSON(w, http.StatusOK, result)
}

// Quota reads do not hold cache locks while starting a provider or doing network
// I/O. Every caller has a deadline, including when another refresh is slow.
func (s *Service) AgyQuotaHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	s.agyQuotaMu.Lock()
	cached, at := s.agyQuota, s.agyQuotaAt
	s.agyQuotaMu.Unlock()
	if cached != nil && time.Since(at) < time.Minute && r.URL.Query().Get("refresh") != "1" {
		httpx.WriteJSON(w, 200, map[string]any{"groups": cached})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 24*time.Second)
	defer cancel()
	var groups []agy.QuotaGroup
	var err error
	if s.Execution.Remote == nil {
		groups, err = agy.ReadQuota(ctx)
	} else {
		err = s.Execution.Remote.Call(ctx, execution.Request{Op: "agy-quota"}, &groups)
	}
	if err != nil {
		httpx.WriteError(w, 503, quotaError(err, agy.ErrQuotaTimeout, agy.ErrQuotaDNS, agy.ErrQuotaNetwork, agy.ErrQuotaAuth, agy.ErrQuotaCLI))
		return
	}
	s.agyQuotaMu.Lock()
	s.agyQuota, s.agyQuotaAt = groups, time.Now()
	s.agyQuotaMu.Unlock()
	httpx.WriteJSON(w, 200, map[string]any{"groups": groups})
}

func (s *Service) CursorUsageHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	s.cursorUsageMu.Lock()
	cached := s.cursorUsage
	s.cursorUsageMu.Unlock()
	if cached != nil && time.Since(time.Unix(cached.CheckedAt, 0)) < time.Minute && r.URL.Query().Get("refresh") != "1" {
		httpx.WriteJSON(w, 200, cached)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	var result *cursor.Usage
	var err error
	if s.Execution.Remote == nil {
		result, err = cursor.ReadUsage(ctx)
	} else {
		err = s.Execution.Remote.Call(ctx, execution.Request{Op: "cursor-usage"}, &result)
	}
	if err != nil {
		httpx.WriteError(w, 503, quotaError(err, cursor.ErrUsageUnavailable, cursor.ErrUsageAuth, cursor.ErrUsageNetwork, cursor.ErrUsageSchema))
		return
	}
	s.cursorUsageMu.Lock()
	s.cursorUsage = result
	s.cursorUsageMu.Unlock()
	httpx.WriteJSON(w, 200, result)
}

// Remote execution preserves error text rather than Go error identity. Match
// only approved provider messages so transport details and secrets stay private.
func quotaError(err error, fallback error, known ...error) string {
	for _, safe := range known {
		if err.Error() == safe.Error() {
			return safe.Error()
		}
	}
	return fallback.Error()
}
