package assistant

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/nite0x/nitra/internal/model"
)

// A topic survives native provider rotation. Only explicit topic dividers
// change the scope visible to new Bot grants.
type DispatchSource struct {
	ID, Topic     int64
	Segment, Text string
}

const topicSQL = "SELECT COALESCE(MAX(id),0) FROM yolu_assistant_timeline WHERE kind='topic_divider'"

func (s *Service) DispatchOrigin(ctx context.Context, reply int64) (src DispatchSource, err error) {
	if reply == 0 {
		if id, ok := topicID(ctx); ok {
			src.Topic = id
			src.Segment, err = s.topicSegment(ctx)
			return
		}
		err = s.Store.DB.QueryRowContext(ctx, "SELECT active_segment_id,("+topicSQL+") FROM yolu_assistant_profile WHERE id=1").Scan(&src.Segment, &src.Topic)
		return
	}
	// SendTurn commits this pair together, without intervening timeline rows.
	err = s.Store.DB.QueryRowContext(ctx, `SELECT u.id,u.segment_id,u.content,u.topic
 FROM yolu_assistant_timeline u JOIN yolu_assistant_timeline r ON r.id=u.id+1 AND r.segment_id=u.segment_id
 WHERE r.id=? AND r.kind='assistant_reply' AND u.kind='user_message'`, reply).Scan(&src.ID, &src.Segment, &src.Text, &src.Topic)
	return
}

type DispatchRound struct {
	State            DispatchState
	Request, Segment string
	Card             int64
	Done             bool
}

const selectDispatch = `SELECT r.card,r.request_id,t.segment_id,t.payload,r.notification IS NOT NULL
 FROM assistant_dispatch_rounds r JOIN yolu_assistant_timeline t ON t.id=r.card `

func (s *Service) Dispatches(ctx context.Context, topic int64, id string, round int, operation string) ([]DispatchRound, error) {
	where, args := "WHERE r.topic=?", []any{topic}
	if topic < 0 {
		where, args = "WHERE r.notification IS NULL", nil
	}
	if id != "" {
		where += " AND r.delegation_id=?"
		args = append(args, id)
	}
	if round > 0 {
		where += " AND r.round=?"
		args = append(args, round)
	}
	if operation != "" {
		where += " AND r.operation=?"
		args = append(args, operation)
	}
	rows, err := s.Store.DB.QueryContext(ctx, selectDispatch+where+" ORDER BY r.card DESC", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []DispatchRound
	for rows.Next() {
		var r DispatchRound
		var payload TimelinePayload
		var raw string
		if err = rows.Scan(&r.Card, &r.Request, &r.Segment, &raw, &r.Done); err != nil {
			return nil, err
		}
		if json.Unmarshal([]byte(raw), &payload) != nil || payload.Dispatch == nil {
			return nil, errors.New("invalid dispatch card")
		}
		r.State = *payload.Dispatch
		out = append(out, r)
	}
	return out, rows.Err()
}

// The card holds the immutable target snapshot and projected result. Persist
// the operation before crossing the provider boundary, even for manual sends.
func (s *Service) ReserveDispatch(ctx context.Context, src DispatchSource, key string, d DispatchState) (DispatchRound, error) {
	r := DispatchRound{State: d, Request: "bot-" + model.NewID(), Segment: src.Segment}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return r, err
	}
	defer tx.Rollback()
	db := turnStore{tx}
	ctx = WithTopic(ctx, src.Topic)
	if src.ID == 0 {
		if err = db.ensureTopic(ctx, src.Text); err != nil {
			return r, err
		}
		item, err := db.AppendTimeline(ctx, src.Segment, KindUserMessage, src.Text, TimelinePayload{})
		if err != nil {
			return r, err
		}
		src.ID = item.ID
	}
	item, err := db.AppendTimeline(ctx, src.Segment, KindDispatchCard, d.Title, TimelinePayload{Dispatch: &d})
	if err != nil {
		return r, err
	}
	r.Card = item.ID
	_, err = tx.ExecContext(ctx, `INSERT INTO assistant_dispatch_rounds(delegation_id,round,topic,source,operation,request_id,card) VALUES(?,?,?,?,?,?,?)`, d.DelegationID, d.Round, src.Topic, src.ID, key, r.Request, r.Card)
	if err != nil {
		return r, err
	}
	if err = tx.Commit(); err == nil {
		s.dispatchChanged(item.ID)
	}
	return r, err
}

func (s *Service) SaveDispatch(ctx context.Context, r DispatchRound, done bool) error {
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var topic int64
	err = tx.QueryRowContext(ctx, `SELECT topic FROM assistant_dispatch_rounds WHERE request_id=? AND card=? AND notification IS NULL`, r.Request, r.Card).Scan(&topic)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	d := r.State
	payload := TimelinePayload{Dispatch: &d}
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "UPDATE yolu_assistant_timeline SET payload=?,updated_at=? WHERE id=?", string(raw), nowUnixMilli(), r.Card)
	if err != nil {
		return err
	}
	latest := r.Card
	if done && d.GroupID != "" {
		if _, err = tx.ExecContext(ctx, "UPDATE assistant_dispatch_rounds SET notification=card WHERE card=?", r.Card); err != nil {
			return err
		}
	} else if done {
		// Delivery and terminal state commit atomically. Never put agent output
		// into timeline content (which is also used for fresh engine prompts).
		item, err := (turnStore{tx}).AppendTimeline(WithTopic(ctx, topic), r.Segment, KindDispatchCard, d.Title, payload)
		if err != nil {
			return err
		}
		latest = item.ID
		if _, err = tx.ExecContext(ctx, "UPDATE assistant_dispatch_rounds SET notification=? WHERE card=?", latest, r.Card); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err == nil {
		s.dispatchChanged(latest)
	}
	return err
}

func (s *Service) dispatchChanged(id int64) {
	var owner int64
	if id > 0 {
		_ = s.Store.DB.QueryRow("SELECT topic FROM yolu_assistant_timeline WHERE id=?", id).Scan(&owner)
	}
	unread, err := s.unreadTimeline(context.Background())
	s.broadcast(func(st *LiveState) {
		st.DispatchRevision++
		if owner == st.TopicID {
			st.LatestItemID = max(id, st.LatestItemID)
		}
		if err == nil {
			st.UnreadCount = unread
		}
	})
}

// DispatchPending commits the baseline and verifies the source still exists
// immediately before crossing the provider boundary.
func (s *Service) DispatchPending(ctx context.Context, r DispatchRound) error {
	raw, err := json.Marshal(TimelinePayload{Dispatch: &r.State})
	if err != nil {
		return err
	}
	result, err := s.Store.DB.ExecContext(ctx, `UPDATE yolu_assistant_timeline SET payload=? WHERE id=? AND EXISTS(SELECT 1 FROM assistant_dispatch_rounds r JOIN yolu_assistant_timeline u ON u.id=r.source WHERE r.request_id=? AND r.card=? AND r.notification IS NULL)`, string(raw), r.Card, r.Request, r.Card)
	if err != nil {
		return err
	}
	if n, _ := result.RowsAffected(); n != 1 {
		return errors.New("source deleted or dispatch closed")
	}
	return nil
}
