package assistant

import (
	"context"
	"encoding/json"
	"errors"
)

// The private state includes instructions. Only the bounded display projection
// is ever written to the timeline or returned to a model.
type GroupRecord struct {
	ID, Operation string
	Origin        DispatchSource
	Version, Card int64
	State         []byte
}

func (s *Service) Groups(ctx context.Context, topic int64, id, key string) ([]GroupRecord, error) {
	rows, err := s.Store.DB.QueryContext(ctx, `SELECT g.id,g.operation,g.topic,g.source,t.segment_id,t.content,g.card,g.version,g.state
 FROM assistant_groups g JOIN yolu_assistant_timeline t ON t.id=g.source
 WHERE (g.topic=? OR (?<0 AND g.active=1)) AND (?='' OR g.id=?) AND (?='' OR g.operation=?) ORDER BY g.card DESC`, topic, topic, id, id, key, key)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []GroupRecord
	for rows.Next() {
		var r GroupRecord
		if err = rows.Scan(&r.ID, &r.Operation, &r.Origin.Topic, &r.Origin.ID, &r.Origin.Segment, &r.Origin.Text, &r.Card, &r.Version, &r.State); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// Claim and publish a revision together. A stale worker cannot replace a
// cancellation, a newer attempt, or the result of a different round.
func (s *Service) SaveGroup(ctx context.Context, r *GroupRecord, title string, active bool, view any) error {
	display, err := json.Marshal(view)
	if err != nil {
		return err
	}
	payload := TimelinePayload{Group: display}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	db := turnStore{tx}
	if r.Version == 0 {
		var topic int64
		if err = tx.QueryRowContext(ctx, topicSQL).Scan(&topic); err != nil {
			return err
		}
		if topic != r.Origin.Topic {
			return errors.New("Bot topic changed")
		}
		if r.Origin.ID == 0 {
			item, err := db.AppendTimeline(ctx, r.Origin.Segment, KindUserMessage, r.Origin.Text, TimelinePayload{})
			if err != nil {
				return err
			}
			r.Origin.ID = item.ID
		}
		item, err := db.AppendTimeline(ctx, r.Origin.Segment, KindDispatchCard, title, payload)
		if err != nil {
			return err
		}
		r.Card = item.ID
		_, err = tx.ExecContext(ctx, "INSERT INTO assistant_groups(id,operation,topic,source,card,version,active,state) VALUES(?,?,?,?,?,1,?,?)", r.ID, r.Operation, r.Origin.Topic, r.Origin.ID, r.Card, active, string(r.State))
		if err != nil {
			return err
		}
	} else {
		result, err := tx.ExecContext(ctx, "UPDATE assistant_groups SET version=version+1,state=?,unread=(active=1 AND ?=0),active=? WHERE id=? AND version=?", string(r.State), active, active, r.ID, r.Version)
		if err != nil {
			return err
		}
		if n, _ := result.RowsAffected(); n != 1 {
			return errors.New("stale or deleted group")
		}
		raw, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE yolu_assistant_timeline SET payload=?,updated_at=? WHERE id=?", string(raw), nowUnixMilli(), r.Card); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	r.Version++
	s.dispatchChanged(r.Card)
	return nil
}
