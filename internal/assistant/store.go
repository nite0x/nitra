package assistant

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

func nowUnixMilli() int64 { return time.Now().UnixMilli() }

// A terminal notification supersedes the original live card in the UI.
func (s *Service) unreadTimeline(ctx context.Context) (int, error) {
	var count int
	err := s.Store.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM yolu_assistant_timeline t
 WHERE (t.id>coalesce((SELECT last_read FROM assistant_topics WHERE id=t.topic),(SELECT last_read_item_id FROM yolu_assistant_profile WHERE id=1)) AND json_extract(t.payload,'$.status') IS NOT 'streaming' OR EXISTS(SELECT 1 FROM assistant_groups a WHERE a.card=t.id AND a.unread=1))
 AND NOT EXISTS(SELECT 1 FROM assistant_dispatch_rounds g WHERE g.card=t.id AND g.operation LIKE 'group/%')
 AND t.kind NOT IN ('user_message','topic_divider')
 AND NOT EXISTS(SELECT 1 FROM assistant_dispatch_rounds r WHERE r.card=t.id AND r.notification IS NOT NULL)`).Scan(&count)
	return count, err
}

func (s *Service) GetProfile(ctx context.Context) (Profile, error) {
	var p Profile
	var proactiveRaw string
	err := s.Store.DB.QueryRowContext(ctx, `
SELECT provider, model, reasoning_effort, active_segment_id, proactive_config, last_read_item_id, updated_at
FROM yolu_assistant_profile WHERE id = 1`).Scan(
		&p.Provider, &p.Model, &p.ReasoningEffort, &p.ActiveSegmentID, &proactiveRaw, &p.LastReadItemID, &p.UpdatedAt,
	)
	if err != nil {
		return Profile{}, err
	}
	if s.parent != nil {
		p.ActiveSegmentID, err = s.topicSegment(s.scoped(ctx))
		if err != nil {
			return p, err
		}
	}
	if proactiveRaw != "" {
		_ = json.Unmarshal([]byte(proactiveRaw), &p.Proactive)
	}
	p.Dispatch, err = s.DispatchPreferences(ctx)
	if err != nil {
		return Profile{}, err
	}
	p.UnreadCount, _ = s.unreadTimeline(ctx)
	_ = s.Store.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM yolu_assistant_memories WHERE deleted_at = 0`).Scan(&p.MemoryCount)
	return p, nil
}

func (s *Service) UpdateProfile(ctx context.Context, update ProfileUpdate) (Profile, error) {
	// Dispatch settings are shared by all topics. Never write back a stale
	// provider or active segment while updating them.
	if update.Dispatch != nil {
		if update.Provider != nil || update.Model != nil || update.ReasoningEffort != nil || update.Proactive != nil {
			return Profile{}, errors.New("请单独保存调度设置")
		}
		_, err := s.changeDispatch(ctx, func(p *DispatchPreferences) error {
			return decodeDispatch(update.Dispatch, p)
		})
		if err != nil {
			return Profile{}, err
		}
		return s.GetProfile(ctx)
	}
	current, err := s.GetProfile(ctx)
	if err != nil {
		return Profile{}, err
	}
	engineChanged := false
	if update.Provider != nil {
		provider, err := ValidateProvider(*update.Provider)
		if err != nil {
			return Profile{}, err
		}
		if provider != current.Provider {
			engineChanged = true
			current.Provider = provider
			// Clear model/effort unless caller also explicitly provided them for the new provider.
			if update.Model == nil {
				current.Model = ""
			}
			if update.ReasoningEffort == nil {
				current.ReasoningEffort = ""
			}
		}
	}
	if update.Model != nil {
		m := strings.TrimSpace(*update.Model)
		if len(m) > 200 {
			return Profile{}, errors.New("模型名称过长")
		}
		if m != current.Model {
			engineChanged = true
			current.Model = m
		}
	}
	if update.ReasoningEffort != nil {
		e := strings.TrimSpace(*update.ReasoningEffort)
		if len(e) > 64 {
			return Profile{}, errors.New("思考强度设置无效")
		}
		current.ReasoningEffort = e
	}
	if update.Proactive != nil {
		current.Proactive = *update.Proactive
	}
	if engineChanged && current.ActiveSegmentID != "" {
		_ = s.rollSegment(ctx, current.ActiveSegmentID)
		current.ActiveSegmentID = ""
	}
	proactiveRaw, _ := json.Marshal(current.Proactive)
	now := nowUnixMilli()
	_, err = s.Store.DB.ExecContext(ctx, `
UPDATE yolu_assistant_profile
SET provider=?, model=?, reasoning_effort=?, active_segment_id=?, proactive_config=?, updated_at=?
WHERE id = 1`,
		current.Provider, current.Model, current.ReasoningEffort, current.ActiveSegmentID, string(proactiveRaw), now,
	)
	if err != nil {
		return Profile{}, err
	}
	updated, err := s.GetProfile(ctx)
	if err == nil {
		s.broadcast(func(st *LiveState) {
			st.Provider = updated.Provider
			st.Model = updated.Model
			st.UnreadCount = updated.UnreadCount
			st.MemoryCount = updated.MemoryCount
		})
	}
	return updated, err
}

func (s *Service) MarkRead(ctx context.Context, upToID int64) (Profile, error) {
	ctx = s.scoped(ctx)
	if upToID <= 0 {
		_ = s.Store.DB.QueryRowContext(ctx, `SELECT COALESCE(MAX(id), 0) FROM yolu_assistant_timeline WHERE ?1 IS NULL OR topic=?1`, ctx.Value(topicKey{})).Scan(&upToID)
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return Profile{}, err
	}
	defer tx.Rollback()
	if id, ok := topicID(s.scoped(ctx)); ok {
		if _, err = tx.ExecContext(ctx, "UPDATE assistant_groups SET unread=0 WHERE topic=? AND card<=?", id, upToID); err != nil {
			return Profile{}, err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE assistant_topics SET last_read=max(last_read,?) WHERE id=?", upToID, id); err != nil {
			return Profile{}, err
		}
	} else {
		if _, err = tx.ExecContext(ctx, "UPDATE assistant_groups SET unread=0 WHERE unread=1 AND card<=?", upToID); err != nil {
			return Profile{}, err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE yolu_assistant_profile SET last_read_item_id=MAX(last_read_item_id,?),updated_at=? WHERE id=1", upToID, nowUnixMilli()); err != nil {
			return Profile{}, err
		}
	}
	if err = tx.Commit(); err != nil {
		return Profile{}, err
	}
	p, err := s.GetProfile(ctx)
	if err == nil {
		s.broadcast(func(st *LiveState) {
			st.UnreadCount = p.UnreadCount
		})
	}
	return p, err
}

func (s *Service) getSegment(ctx context.Context, id string) (Segment, error) {
	return turnStore{s.Store.DB}.getSegment(ctx, id)
}

func (db turnStore) getSegment(ctx context.Context, id string) (Segment, error) {
	var seg Segment
	err := db.QueryRowContext(ctx, `
SELECT id, provider, native_session_id, model, status, turn_count, summary, created_at, updated_at
FROM yolu_assistant_segments WHERE id = ?`, id).Scan(
		&seg.ID, &seg.Provider, &seg.NativeSessionID, &seg.Model, &seg.Status,
		&seg.TurnCount, &seg.Summary, &seg.CreatedAt, &seg.UpdatedAt,
	)
	return seg, err
}

func (s *Service) saveSegment(ctx context.Context, seg Segment) error {
	return turnStore{s.Store.DB}.saveSegment(ctx, seg)
}

func (db turnStore) saveSegment(ctx context.Context, seg Segment) error {
	_, err := db.ExecContext(ctx, `
INSERT INTO yolu_assistant_segments(id, provider, native_session_id, model, status, turn_count, summary, created_at, updated_at)
VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
 native_session_id = excluded.native_session_id,
 model = excluded.model,
 status = excluded.status,
 turn_count = excluded.turn_count,
 summary = excluded.summary,
 updated_at = excluded.updated_at`,
		seg.ID, seg.Provider, seg.NativeSessionID, seg.Model, seg.Status,
		seg.TurnCount, seg.Summary, seg.CreatedAt, seg.UpdatedAt,
	)
	return err
}

func (s *Service) setActiveSegment(ctx context.Context, segmentID string) error {
	return turnStore{s.Store.DB}.setActiveSegment(ctx, segmentID)
}

func (db turnStore) setActiveSegment(ctx context.Context, segmentID string) error {
	if id, ok := topicID(ctx); ok {
		_, err := db.ExecContext(ctx, "UPDATE assistant_topics SET segment=? WHERE id=?", segmentID, id)
		return err
	}
	_, err := db.ExecContext(ctx, `
UPDATE yolu_assistant_profile SET active_segment_id = ?, updated_at = ? WHERE id = 1`,
		segmentID, nowUnixMilli())
	return err
}

func (s *Service) rollSegment(ctx context.Context, segmentID string) error {
	return turnStore{s.Store.DB}.rollSegment(ctx, segmentID)
}

func (db turnStore) rollSegment(ctx context.Context, segmentID string) error {
	if segmentID == "" {
		return nil
	}
	_, err := db.ExecContext(ctx, `
UPDATE yolu_assistant_segments SET status = 'rolled', updated_at = ? WHERE id = ?`,
		nowUnixMilli(), segmentID)
	return err
}

func (s *Service) AppendTimeline(ctx context.Context, segmentID, kind, content string, payload TimelinePayload) (TimelineItem, error) {
	return turnStore{s.Store.DB}.AppendTimeline(ctx, segmentID, kind, content, payload)
}

func (db turnStore) AppendTimeline(ctx context.Context, segmentID, kind, content string, payload TimelinePayload) (TimelineItem, error) {
	raw, _ := json.Marshal(payload)
	now := nowUnixMilli()
	res, err := db.ExecContext(ctx, `
INSERT INTO yolu_assistant_timeline(segment_id, kind, content, payload, created_at, updated_at,topic)
VALUES(?, ?, ?, ?, ?, ?,coalesce(?,(`+topicSQL+`)))`, segmentID, kind, content, string(raw), now, now, ctx.Value(topicKey{}))
	if err != nil {
		return TimelineItem{}, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return TimelineItem{}, err
	}
	return TimelineItem{
		ID: id, SegmentID: segmentID, Kind: kind, Content: content,
		Payload: payload, CreatedAt: now, UpdatedAt: now,
	}, nil
}

func (s *Service) UpdateTimeline(ctx context.Context, id int64, content string, payload TimelinePayload) error {
	raw, _ := json.Marshal(payload)
	_, err := s.Store.DB.ExecContext(ctx, `
UPDATE yolu_assistant_timeline SET content = ?, payload = ?, updated_at = ? WHERE id = ?`,
		content, string(raw), nowUnixMilli(), id)
	return err
}

func (s *Service) ListTimeline(ctx context.Context, beforeID int64, limit int) ([]TimelineItem, bool, error) {
	if limit <= 0 || limit > 200 {
		limit = 60
	}
	ctx = s.scoped(ctx)
	where, args := "1", []any{}
	if id, ok := topicID(ctx); ok {
		where = "t.topic=? AND t.kind!='topic_divider' AND NOT EXISTS(SELECT 1 FROM assistant_dispatch_rounds g WHERE g.notification=t.id AND g.card!=t.id)"
		args = append(args, id)
	}
	if beforeID > 0 {
		where += " AND t.id<?"
		args = append(args, beforeID)
	}
	rows, err := s.Store.DB.QueryContext(ctx, `SELECT id,segment_id,kind,content,payload,created_at,updated_at,
 CASE WHEN kind='dispatch_card' THEN coalesce((SELECT u.content FROM assistant_dispatch_rounds r JOIN yolu_assistant_timeline u ON u.id=r.source WHERE r.card=t.id OR r.notification=t.id),'') ELSE '' END,
 kind='user_message' AND (EXISTS(SELECT 1 FROM assistant_dispatch_rounds r WHERE r.source=t.id AND r.operation LIKE 'manual/%') OR EXISTS(SELECT 1 FROM assistant_groups g WHERE g.source=t.id AND g.operation LIKE 'manual/%'))
 FROM yolu_assistant_timeline t WHERE `+where+`
 AND NOT EXISTS(SELECT 1 FROM assistant_dispatch_rounds g WHERE g.card=t.id AND g.operation LIKE 'group/%')
 ORDER BY id DESC LIMIT ?`, append(args, limit+1)...)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	items := []TimelineItem{}
	for rows.Next() {
		var item TimelineItem
		var raw string
		if err := rows.Scan(&item.ID, &item.SegmentID, &item.Kind, &item.Content, &raw, &item.CreatedAt, &item.UpdatedAt, &item.Instruction, &item.ManualDispatch); err != nil {
			return nil, false, err
		}
		if raw != "" {
			_ = json.Unmarshal([]byte(raw), &item.Payload)
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	// Reverse to ascending chronological order.
	for i, j := 0, len(items)-1; i < j; i, j = i+1, j-1 {
		items[i], items[j] = items[j], items[i]
	}
	return items, hasMore, nil
}

func (s *Service) ListMemories(ctx context.Context, query, category string, limit int) ([]Memory, error) {
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	query = strings.TrimSpace(query)
	category = strings.TrimSpace(strings.ToLower(category))

	var rows *sql.Rows
	var err error
	if query == "" {
		sqlText := `
SELECT id, topic_key, category, title, content, pinned, source, source_item_id, created_at, updated_at, EXISTS(SELECT 1 FROM assistant_memory_exclusions x WHERE x.id=yolu_assistant_memories.id)
FROM yolu_assistant_memories WHERE deleted_at = 0`
		args := []any{}
		if category != "" {
			sqlText += ` AND category = ?`
			args = append(args, category)
		}
		sqlText += ` ORDER BY pinned DESC, updated_at DESC, id DESC LIMIT ?`
		args = append(args, limit)
		rows, err = s.Store.DB.QueryContext(ctx, sqlText, args...)
	} else if utf8.RuneCountInString(query) >= 3 && !strings.ContainsAny(query, "\"*()") {
		// Use FTS5 trigram index for 3+ character queries (Chinese and English).
		ftsQuery := `"` + strings.ReplaceAll(query, `"`, `""`) + `"`
		sqlText := `
SELECT m.id, m.topic_key, m.category, m.title, m.content, m.pinned, m.source, m.source_item_id, m.created_at, m.updated_at, EXISTS(SELECT 1 FROM assistant_memory_exclusions x WHERE x.id=m.id)
FROM yolu_assistant_memories m
JOIN yolu_assistant_memories_fts f ON f.rowid = m.id
WHERE m.deleted_at = 0 AND yolu_assistant_memories_fts MATCH ?`
		args := []any{ftsQuery}
		if category != "" {
			sqlText += ` AND m.category = ?`
			args = append(args, category)
		}
		sqlText += ` ORDER BY m.pinned DESC, m.updated_at DESC, m.id DESC LIMIT ?`
		args = append(args, limit)
		rows, err = s.Store.DB.QueryContext(ctx, sqlText, args...)
	} else {
		// Short 1-2 char queries or punctuation-rich terms: direct substring search.
		sqlText := `
SELECT id, topic_key, category, title, content, pinned, source, source_item_id, created_at, updated_at, EXISTS(SELECT 1 FROM assistant_memory_exclusions x WHERE x.id=yolu_assistant_memories.id)
FROM yolu_assistant_memories
WHERE deleted_at = 0 AND (instr(lower(title), lower(?)) > 0 OR instr(lower(content), lower(?)) > 0 OR instr(lower(topic_key), lower(?)) > 0)`
		args := []any{query, query, query}
		if category != "" {
			sqlText += ` AND category = ?`
			args = append(args, category)
		}
		sqlText += ` ORDER BY pinned DESC, updated_at DESC, id DESC LIMIT ?`
		args = append(args, limit)
		rows, err = s.Store.DB.QueryContext(ctx, sqlText, args...)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []Memory{}
	for rows.Next() {
		var m Memory
		var pinned int
		if err := rows.Scan(&m.ID, &m.TopicKey, &m.Category, &m.Title, &m.Content, &pinned, &m.Source, &m.SourceItemID, &m.CreatedAt, &m.UpdatedAt, &m.Excluded); err != nil {
			return nil, err
		}
		m.Pinned = pinned != 0
		list = append(list, m)
	}
	return list, rows.Err()
}

func (s *Service) GetMemory(ctx context.Context, id int64) (Memory, error) {
	var m Memory
	var pinned int
	err := s.Store.DB.QueryRowContext(ctx, `
SELECT id, topic_key, category, title, content, pinned, source, source_item_id, created_at, updated_at, EXISTS(SELECT 1 FROM assistant_memory_exclusions x WHERE x.id=yolu_assistant_memories.id)
FROM yolu_assistant_memories WHERE id = ? AND deleted_at = 0`, id).Scan(
		&m.ID, &m.TopicKey, &m.Category, &m.Title, &m.Content, &pinned, &m.Source, &m.SourceItemID, &m.CreatedAt, &m.UpdatedAt, &m.Excluded,
	)
	m.Pinned = pinned != 0
	return m, err
}

func (s *Service) UpsertMemory(ctx context.Context, input MemoryUpsertInput) (Memory, string, error) {
	title := strings.TrimSpace(input.Title)
	content := strings.TrimSpace(input.Content)
	if title == "" || content == "" {
		return Memory{}, "", errors.New("记忆标题和内容不能为空")
	}
	if len(title) > 240 || len(content) > 8000 {
		return Memory{}, "", errors.New("记忆标题或内容超出长度限制")
	}
	category := NormalizeCategory(input.Category)
	topicKey := strings.ToLower(strings.TrimSpace(input.TopicKey))
	if len(topicKey) > 120 {
		topicKey = topicKey[:120]
	}
	source := input.Source
	if source != "manual" {
		source = "auto"
	}
	now := nowUnixMilli()

	// Locate existing active memory by explicit ID or matching topic_key.
	var existingID int64
	var existingPinned bool
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return Memory{}, "", err
	}
	defer tx.Rollback()
	if input.ID > 0 {
		err = tx.QueryRowContext(ctx, "SELECT id,pinned FROM yolu_assistant_memories WHERE id=? AND deleted_at=0", input.ID).Scan(&existingID, &existingPinned)
		if err != nil {
			return Memory{}, "", err
		}
	}
	if existingID == 0 && topicKey != "" {
		var pinned int
		err := tx.QueryRowContext(ctx, `
SELECT id, pinned FROM yolu_assistant_memories WHERE topic_key = ? AND deleted_at = 0`, topicKey).Scan(&existingID, &pinned)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return Memory{}, "", err
		}
		existingPinned = pinned != 0
	}

	pinnedVal := 0
	if input.Pinned != nil {
		if *input.Pinned {
			pinnedVal = 1
		}
	} else if existingPinned {
		pinnedVal = 1
	}

	action := "updated"
	if existingID > 0 {
		_, err := tx.ExecContext(ctx, `
UPDATE yolu_assistant_memories
SET topic_key = CASE WHEN ? <> '' THEN ? ELSE topic_key END,
    category = ?, title = ?, content = ?, pinned = ?,
    source = CASE WHEN ? = 'manual' THEN 'manual' ELSE source END,
    source_item_id = CASE WHEN ? > 0 THEN ? ELSE source_item_id END,
    updated_at = ?
WHERE id = ? AND deleted_at = 0`,
			topicKey, topicKey, category, title, content, pinnedVal, source, input.SourceItemID, input.SourceItemID, now, existingID,
		)
		if err != nil {
			return Memory{}, "", err
		}
	} else {
		action = "created"
		res, err := tx.ExecContext(ctx, `
INSERT INTO yolu_assistant_memories(topic_key, category, title, content, pinned, source, source_item_id, created_at, updated_at, deleted_at)
VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
			topicKey, category, title, content, pinnedVal, source, input.SourceItemID, now, now,
		)
		if err != nil {
			return Memory{}, "", fmt.Errorf("保存个人记忆失败：%w", err)
		}
		existingID, err = res.LastInsertId()
		if err != nil {
			return Memory{}, "", err
		}
	}
	if input.Excluded != nil {
		if *input.Excluded {
			_, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO assistant_memory_exclusions(id) VALUES(?)", existingID)
		} else {
			_, err = tx.ExecContext(ctx, "DELETE FROM assistant_memory_exclusions WHERE id=?", existingID)
		}
		if err != nil {
			return Memory{}, "", err
		}
	}
	if err = tx.Commit(); err != nil {
		return Memory{}, "", err
	}
	m, err := s.GetMemory(ctx, existingID)
	if err == nil {
		s.refreshMemoryCount(ctx)
	}
	return m, action, err
}

func (s *Service) DeleteMemory(ctx context.Context, id int64) (Memory, error) {
	m, err := s.GetMemory(ctx, id)
	if err != nil {
		return Memory{}, err
	}
	_, err = s.Store.DB.ExecContext(ctx, `
UPDATE yolu_assistant_memories SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at = 0`,
		nowUnixMilli(), nowUnixMilli(), id)
	if err == nil {
		s.refreshMemoryCount(ctx)
	}
	return m, err
}

func (s *Service) refreshMemoryCount(ctx context.Context) {
	var count int
	if err := s.Store.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM yolu_assistant_memories WHERE deleted_at = 0`).Scan(&count); err == nil {
		s.broadcast(func(st *LiveState) { st.MemoryCount = count })
	}
}

func (s *Service) ListWatches(ctx context.Context) ([]Watch, error) {
	rows, err := s.Store.DB.QueryContext(ctx, `
SELECT id, kind, title, config, status, next_run_at, last_triggered_at, created_at, updated_at
FROM yolu_assistant_watches WHERE status <> 'canceled' ORDER BY created_at DESC LIMIT 100`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []Watch{}
	for rows.Next() {
		var w Watch
		var cfg string
		if err := rows.Scan(&w.ID, &w.Kind, &w.Title, &cfg, &w.Status, &w.NextRunAt, &w.LastTriggeredAt, &w.CreatedAt, &w.UpdatedAt); err != nil {
			return nil, err
		}
		if cfg == "" {
			cfg = "{}"
		}
		w.Config = json.RawMessage(cfg)
		list = append(list, w)
	}
	return list, rows.Err()
}

// turnStore runs segment and timeline writes on the same transaction when accepting a message.
type turnStore struct{ turnDB }
type turnDB interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}
