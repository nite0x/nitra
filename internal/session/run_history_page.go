package session

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"time"

	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/store"
)

func (a *Service) historyIdentity(ctx context.Context) string {
	var cloud bool
	if err := a.Execution.Store.DB.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM codex_cloud_sessions)").Scan(&cloud); err == nil && cloud {
		auth, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		if client, err := a.cloudClient(auth); err == nil {
			return client.Identity()
		}
	}
	return ""
}

func (a *Service) UnreadRuns(ctx context.Context) ([]string, error) {
	return a.Execution.Store.UnreadSessions(ctx, a.historyIdentity(ctx))
}

type historyItem struct {
	Kind        string `json:"kind"`
	SessionName string `json:"session_name,omitempty"`
	RunOverview
}

func (a *Service) RunHistory(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	var cursor *store.RunCursor
	if encoded := q.Get("cursor"); encoded != "" {
		raw, err := base64.RawURLEncoding.DecodeString(encoded)
		if err != nil || json.Unmarshal(raw, &cursor) != nil || cursor == nil || cursor.Session == "" || cursor.ID == "" {
			httpx.WriteError(w, 400, "无效的分页游标")
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	receipts, err := a.Execution.Store.RunHistoryPage(ctx, a.historyIdentity(ctx), q.Get("q"), q.Get("filter"), cursor)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	items := []historyItem{}
	next := ""
	// Advance by the last database key even when that legacy snapshot
	// cannot be decoded. Never skip the next page of valid executions.
	if len(receipts) > store.HistoryPageSize {
		receipts = receipts[:store.HistoryPageSize]
		last := receipts[len(receipts)-1]
		data, _ := json.Marshal(store.RunCursor{End: last.EndedAt, Session: last.Session, ID: last.ID})
		next = base64.RawURLEncoding.EncodeToString(data)
	}
	for _, receipt := range receipts {
		var row RunOverview
		if err := json.Unmarshal(receipt.Snapshot, &row); err != nil || row.ID != receipt.ID || row.Session != receipt.Session {
			continue
		}
		row.restoreReceipt()
		row.applyLifecycle(receipt)
		// Only list metadata crosses this boundary, even for legacy snapshots.
		item := RunOverview{ID: row.ID, Session: row.Session, TurnID: row.TurnID, Provider: row.Provider,
			Title: redactExecutionText(row.Title), Project: redactExecutionText(receipt.Project), ProjectID: receipt.ProjectID,
			Started: row.Started, Ended: row.Ended, DurationMs: row.DurationMs, Status: row.Status,
			Historical: true, Unread: receipt.Unread, PinnedAt: receipt.PinnedAt, ReadOnly: a.Execution.ReadOnlySessions,
			Verification: row.Verification, Review: row.Review}
		if item.Title == "" {
			item.Title = redactExecutionText(receipt.Name)
		}
		items = append(items, historyItem{"agent", redactExecutionText(receipt.Name), item})
	}
	httpx.WriteJSON(w, 200, map[string]any{"rows": items, "next": next})
}
