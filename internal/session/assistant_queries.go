package session

import (
	"context"
	"net/url"
	"sort"
	"strings"

	"github.com/nite0x/nitra/internal/model"
)

type AssistantSessionItem struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Provider      string `json:"provider"`
	Cwd           string `json:"cwd"`
	EnvironmentID string `json:"environment_id"`
	Status        string `json:"status"`
	Busy          bool   `json:"busy"`
	Approvals     int    `json:"approvals,omitempty"`
	UpdatedAt     int64  `json:"updated_at"`
	OpenURL       string `json:"open_url"`
}

type AssistantSessionDetail struct {
	AssistantSessionItem
	Bindings      []model.SessionProjectBinding `json:"bindings,omitempty"`
	Error         string                        `json:"error,omitempty"`
	RecentEntries []map[string]string           `json:"recent_entries,omitempty"`
}

type AssistantSearchMatch struct {
	SessionID     string `json:"session_id"`
	SessionName   string `json:"session_name"`
	Provider      string `json:"provider"`
	EnvironmentID string `json:"environment_id"`
	Snippet       string `json:"snippet"`
	OpenURL       string `json:"open_url"`
}

func sessionOpenURL(id, envID string) string {
	if envID == "" {
		envID = "local"
	}
	q := url.Values{"session": {id}, "environment": {envID}}
	return "#/sessions?" + q.Encode()
}

func (a *Service) AssistantListSessions(_ context.Context, envID, statusFilter, query string, limit int, allowed func(string) bool) ([]AssistantSessionItem, error) {
	if envID == "" {
		envID = "local"
	}
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	records, err := a.Execution.Store.Sessions()
	if err != nil {
		return nil, err
	}
	statusFilter = strings.ToLower(strings.TrimSpace(statusFilter))
	query = strings.ToLower(strings.TrimSpace(query))

	items := make([]AssistantSessionItem, 0, len(records))
	for _, rec := range records {
		if rec.Archived || rec.NitraAssistant || !allowed(rec.ID) {
			continue
		}
		status := "idle"
		busy := false
		approvals := 0
		if run := a.ChatFor(rec.ID); run != nil {
			snap := run.snapshot()
			if snap.Status != "" {
				status = snap.Status
			}
			busy = snap.Busy
			approvals = len(snap.Approvals)
		}
		if statusFilter != "" {
			switch statusFilter {
			case "active", "running":
				if !busy && status != "running" && status != "starting" {
					continue
				}
			case "waiting":
				if status != "waiting" && approvals == 0 {
					continue
				}
			case "failed":
				if status != "failed" {
					continue
				}
			default:
				if status != statusFilter {
					continue
				}
			}
		}
		if query != "" {
			haystack := strings.ToLower(rec.Name + "\n" + rec.Cwd + "\n" + rec.Provider + "\n" + rec.ID)
			if !strings.Contains(haystack, query) {
				continue
			}
		}
		items = append(items, AssistantSessionItem{
			ID:            rec.ID,
			Name:          rec.Name,
			Provider:      model.NormalizeProvider(rec.Provider),
			Cwd:           rec.Cwd,
			EnvironmentID: envID,
			Status:        status,
			Busy:          busy,
			Approvals:     approvals,
			UpdatedAt:     rec.UpdatedAt,
			OpenURL:       sessionOpenURL(rec.ID, envID),
		})
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].Busy != items[j].Busy {
			return items[i].Busy
		}
		return items[i].UpdatedAt > items[j].UpdatedAt
	})
	if len(items) > limit {
		items = items[:limit]
	}
	return items, nil
}

func (a *Service) AssistantGetSessionSummary(_ context.Context, envID, sessionID string) (AssistantSessionDetail, error) {
	if envID == "" {
		envID = "local"
	}
	rec, err := a.Execution.Store.Session(sessionID)
	if err != nil {
		return AssistantSessionDetail{}, err
	}
	bindings, _ := a.Execution.Store.SessionBindings(sessionID)
	detail := AssistantSessionDetail{
		AssistantSessionItem: AssistantSessionItem{
			ID:            rec.ID,
			Name:          rec.Name,
			Provider:      model.NormalizeProvider(rec.Provider),
			Cwd:           rec.Cwd,
			EnvironmentID: envID,
			Status:        "idle",
			UpdatedAt:     rec.UpdatedAt,
			OpenURL:       sessionOpenURL(rec.ID, envID),
		},
		Bindings: bindings,
	}
	if run := a.ChatFor(rec.ID); run != nil {
		snap := run.snapshot()
		if snap.Status != "" {
			detail.Status = snap.Status
		}
		detail.Busy = snap.Busy
		detail.Approvals = len(snap.Approvals)
		detail.Error = snap.Error
		start := len(snap.Entries) - 6
		if start < 0 {
			start = 0
		}
		for _, entry := range snap.Entries[start:] {
			if strings.TrimSpace(entry.Text) == "" {
				continue
			}
			text := entry.Text
			if len([]rune(text)) > 400 {
				text = string([]rune(text)[:400]) + "…"
			}
			detail.RecentEntries = append(detail.RecentEntries, map[string]string{
				"kind": entry.Kind,
				"text": text,
			})
		}
	}
	return detail, nil
}

func (a *Service) AssistantSearchConversations(ctx context.Context, envID, query string, limit int, allowed func(string) bool) ([]AssistantSearchMatch, error) {
	if envID == "" {
		envID = "local"
	}
	if limit <= 0 || limit > 40 {
		limit = 15
	}
	index, err := a.searchIndex()
	if err != nil {
		return nil, err
	}
	records, sources, err := a.searchSources(ctx, "", false)
	if err != nil {
		return nil, err
	}
	byID := map[string]model.Session{}
	for _, r := range records {
		if !r.Archived && !r.NitraAssistant && allowed(r.ID) {
			byID[r.ID] = r
		}
	}
	visible := sources[:0]
	for _, source := range sources {
		if _, ok := byID[source.ID]; ok {
			visible = append(visible, source)
		}
	}
	matches, _, err := index.store.Query(ctx, query, visible)
	if err != nil {
		return nil, err
	}
	out := make([]AssistantSearchMatch, 0, min(len(matches), limit))
	for _, m := range matches {
		if len(out) >= limit {
			break
		}
		rec := byID[m.Source.ID]
		out = append(out, AssistantSearchMatch{
			SessionID:     m.Source.ID,
			SessionName:   rec.Name,
			Provider:      model.NormalizeProvider(rec.Provider),
			EnvironmentID: envID,
			Snippet:       m.Snippet,
			OpenURL:       sessionOpenURL(m.Source.ID, envID),
		})
	}
	return out, nil
}
