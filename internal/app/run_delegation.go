package app

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"

	"github.com/nite0x/nitra/internal/assistant"
)

// The host owns dispatches even when a target's receipts live in a WSL
// database. Only the environment router can supply this lookup context.
type runOriginKey struct{}
type runOrigin struct {
	bot         *assistant.Service
	environment string
}

type runDelegation struct {
	BatchID string `json:"batch_id"`
	Title   string `json:"title"`
	Source  string `json:"source"`
}

// An admission is only a candidate. Require the persisted dispatch to agree
// on environment, target conversation and original request before grouping.
// Missing or deleted cards leave the original runs independently actionable.
func (a *App) attachRunDelegations(ctx context.Context, runs []liveRun) error {
	host := runOrigin{a.Assistant, "local"}
	if a.Execution.Remote != nil {
		host, _ = ctx.Value(runOriginKey{}).(runOrigin)
	}
	if host.bot == nil || host.environment == "" {
		return nil
	}
	var requests []string
	targets := make(map[[2]string][]int)
	for i, row := range runs {
		id := row.DispatchRequest
		if id == "" || row.Session == "" || row.Kind != "agent" || row.Historical {
			continue
		}
		key := [2]string{row.Session, id}
		requests = append(requests, id)
		targets[key] = append(targets[key], i)
	}
	if len(requests) == 0 {
		return nil
	}
	raw, err := json.Marshal(requests)
	if err != nil {
		return err
	}
	// A retry can replace an entire conversation. Check the current
	// dispatch on the public step card, never the private plan history.
	rows, err := host.bot.Store.DB.QueryContext(ctx, `SELECT r.request_id,r.source,r.delegation_id,r.round,c.payload,
 COALESCE(g.id,''),COALESCE(t.content,''),COALESCE(g.operation,r.operation)
 FROM assistant_dispatch_rounds r
 JOIN yolu_assistant_timeline c ON c.id=r.card AND c.kind='dispatch_card'
 LEFT JOIN assistant_groups g ON g.id=CASE WHEN json_valid(c.payload) THEN json_extract(c.payload,'$.dispatch.group_id') END AND g.source=r.source
 LEFT JOIN yolu_assistant_timeline t ON t.id=g.card
 WHERE r.request_id IN (SELECT value FROM json_each(?))
 AND (g.id IS NULL OR EXISTS (
   SELECT 1 FROM json_each(CASE WHEN json_valid(t.payload) THEN t.payload END,'$.group.steps') step
   WHERE json_extract(step.value,'$.id')=json_extract(c.payload,'$.dispatch.step_id')
     AND json_extract(step.value,'$.dispatch.delegation_id')=r.delegation_id
     AND json_extract(step.value,'$.dispatch.round')=r.round
 ))`, string(raw))
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var request, delegation, payload, group, title, operation string
		var source int64
		var round int
		if err := rows.Scan(&request, &source, &delegation, &round, &payload, &group, &title, &operation); err != nil {
			return err
		}
		var card assistant.TimelinePayload
		if json.Unmarshal([]byte(payload), &card) != nil || card.Dispatch == nil {
			continue
		}
		d := card.Dispatch
		if source <= 0 || d.EnvironmentID != host.environment || d.RunID != request || d.GroupID != group ||
			d.DelegationID != delegation || d.Round != round {
			continue
		}
		link := runDelegation{BatchID: "local:source:" + strconv.FormatInt(source, 10), Source: "Nitra Bot"}
		if strings.HasPrefix(operation, "manual/") {
			link.Source = "Nitra"
		}
		if group != "" {
			link.BatchID = "local:group:" + group
		} else {
			// Never use the originating user prompt as a card label.
			title = d.Title
		}
		link.Title = clipContext(strings.TrimSpace(title), 256)
		for _, i := range targets[[2]string{d.SessionID, request}] {
			// An explicit Bot link to a pre-existing conversation grants
			// no ownership of the user's later independent turns.
			if d.Linked && runs[i].ID != request {
				continue
			}
			runs[i].Delegation = &link
			if d.Automatic && runs[i].ID == request && link.Title != "" {
				runs[i].Title = link.Title
			}
		}
	}
	return rows.Err()
}
