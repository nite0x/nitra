package session

import (
	"context"
	"net/http"
	"slices"
	"time"

	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/store"
)

const (
	recentRunSeconds  = int64(24 * time.Hour / time.Second)
	readRunSeconds    = int64(30 * time.Minute / time.Second)
	stoppedRunSeconds = int64(10 * time.Minute / time.Second)
)

func validateReviewPolicy(policy string) error {
	switch policy {
	case "", "auto", "manual":
		return nil
	default:
		return conversationFailure(400, "", "不支持的验收策略")
	}
}

// Parent ownership must come from a validated dispatch, never from the
// caller's prose or an untrusted request ID prefix.
func requestedReviewPolicy(ctx context.Context, policy string) string {
	if _, delegated := ctx.Value(delegationKey{}).(DelegationScope); delegated && policy != "manual" {
		return "parent"
	}
	return policy
}

func (row RunOverview) needsAttention() bool {
	return row.RequestID != "" || row.Review == "pending" ||
		(row.Status == "failed" || row.Status == "errored") && !slices.Contains(row.Ignored, "execution_error") ||
		(row.Verification == "failed" || len(row.VerificationFailures) > 0) && !slices.Contains(row.Ignored, "verification_failed")
}

// The snapshot belongs to the provider. Always take mutable decisions from
// the receipt columns, including for a terminal run still in the live cache.
func (row *RunOverview) applyLifecycle(r store.RunReceipt) {
	row.Unread, row.UnreadAt, row.ReadAt = r.Unread, r.UnreadAt, r.ReadAt
	row.ReviewedAt, row.PinnedAt, row.DismissedAt = r.ReviewedAt, r.PinnedAt, r.DismissedAt
	row.Ignored = r.Ignored
	row.Review, row.VisibleUntil = "", 0
	if row.ReviewPolicy == "" {
		row.ReviewPolicy = "auto"
	}
	// The complete event log retains exploratory and recovered failures.
	// A terminal summary counts only the unresolved verification targets.
	if terminalStep(row.Status) {
		row.Failures = len(row.VerificationFailures)
	}
	if row.Verification == "" {
		row.Verification = "unknown"
	}
	if r.Historical {
		// A later user message supersedes non-blocking provider questions.
		// Blocking approvals prevent admission of a subsequent turn entirely.
		row.RequestID, row.RequestKind, row.WaitingSince, row.Attention, row.Approvals = "", "", 0, nil, nil
		row.CanRetry, row.CanStop, row.CanSteer = false, false, false
	}
	switch {
	case r.Reviewed:
		row.Review = "accepted"
	case row.Status == "completed" && row.ReviewPolicy == "manual":
		if r.Historical {
			row.Review = "changes_requested"
		} else if row.RequestID == "" {
			row.Review = "pending"
		}
	}
	// A parent may issue its own follow-up or retry. Keep the failed
	// round in history without duplicating its replacement on the board.
	row.Superseded = r.Historical && row.PinnedAt == 0 && (row.ReviewPolicy == "parent" || !row.needsAttention())
	if row.PinnedAt != 0 || row.needsAttention() || !terminalStep(row.Status) || row.Ended <= 0 {
		return
	}
	switch row.Status {
	case "stopped", "interrupted", "canceled", "cancelled":
		row.VisibleUntil = row.Ended + stoppedRunSeconds
	default:
		row.VisibleUntil = row.Ended + recentRunSeconds
		if row.ReadAt > 0 {
			row.VisibleUntil = min(row.VisibleUntil, max(row.Ended, row.ReadAt)+readRunSeconds)
		}
		// Explicit acceptance must still be observable after a long review.
		if row.ReviewedAt >= row.VisibleUntil {
			row.VisibleUntil = row.ReviewedAt + readRunSeconds
		}
	}
}

func (row RunOverview) visible(now int64) bool {
	if row.Superseded {
		return false
	}
	if row.needsAttention() || row.PinnedAt > 0 {
		return true
	}
	if row.DismissedAt > 0 {
		return false
	}
	return !terminalStep(row.Status) || now < row.VisibleUntil
}

func (a *Service) RunStateHandler(w http.ResponseWriter, r *http.Request) {
	if a.Execution.ReadOnlySessions {
		httpx.WriteError(w, http.StatusMethodNotAllowed, "当前环境为只读模式。")
		return
	}
	var in struct {
		Session   string `json:"session"`
		ID        string `json:"id"`
		Action    string `json:"action"`
		Attention string `json:"attention,omitempty"`
		UnreadAt  int64  `json:"unread_at,omitempty"`
	}
	if !httpx.Decode(w, r, &in) {
		return
	}
	if in.Session == "" || in.ID == "" {
		httpx.WriteError(w, 400, "缺少运行标识")
		return
	}
	// Summary enforces archive and cloud account boundaries before mutation.
	rows, err := a.RunSnapshots(r.Context(), RunQuery{Agent: in.Session, ID: in.ID, Summary: true, History: true})
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	if len(rows) == 1 && rows[0].ID == in.ID && rows[0].Session == in.Session &&
		((in.Action != "dismiss" && in.Action != "dismiss_read") || terminalStep(rows[0].Status) && !rows[0].needsAttention()) {
		ok, err := a.Execution.Store.UpdateRunState(r.Context(), in.Session, in.ID, in.Action, in.Attention, in.UnreadAt)
		if err != nil {
			httpx.DbError(w, err)
			return
		}
		if ok {
			a.runEvents.notify()
			httpx.WriteJSON(w, 200, map[string]bool{"ok": true})
			return
		}
	}
	httpx.WriteErrorCode(w, 409, "stale_run", "页面运行已变化，请重新打开对话后重试")
}
