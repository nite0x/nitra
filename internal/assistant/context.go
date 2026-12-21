package assistant

import (
	"context"
	"database/sql"
	"regexp"
	"sort"
	"strings"
	"unicode"
)

var explicitMemory = regexp.MustCompile(`(?i)^(请|帮我|请帮我|please\s+)?(记住|记下|保存偏好|忘记|删除记忆|/remember|remember\b|forget\b|save my preference\b)`)

func ExplicitMemoryText(text string) bool { return explicitMemory.MatchString(strings.TrimSpace(text)) }

func (s *Service) ExplicitMemory(ctx context.Context, reply int64) bool {
	src, err := s.DispatchOrigin(ctx, reply)
	return err == nil && ExplicitMemoryText(src.Text)
}

// ContextMemories scopes selection before ranking. Unscoped project notes
// and preferences inferred by previous Bot versions are never forwarded.
func (s *Service) ContextMemories(ctx context.Context, prefix, query string) ([]Memory, error) {
	rows, err := s.Store.DB.QueryContext(ctx, `SELECT id,topic_key,category,title,content,pinned,source,source_item_id,created_at,updated_at
 FROM yolu_assistant_memories m WHERE deleted_at=0 AND NOT (topic_key LIKE 'bot-project/%/engram/%' AND content='[Engram]')
 AND NOT EXISTS(SELECT 1 FROM assistant_memory_exclusions x WHERE x.id=m.id)
 AND ((?<>'' AND instr(topic_key,?)=1) OR
 (category='preference' AND source='manual' AND topic_key NOT LIKE 'bot-project/%'))
 ORDER BY updated_at DESC,id DESC`, prefix, prefix)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	words := strings.FieldsFunc(strings.ToLower(query), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) })
	var items []Memory
	score := map[int64]int{}
	for rows.Next() {
		var m Memory
		if err := rows.Scan(&m.ID, &m.TopicKey, &m.Category, &m.Title, &m.Content, &m.Pinned, &m.Source, &m.SourceItemID, &m.CreatedAt, &m.UpdatedAt); err != nil {
			return nil, err
		}
		if prefix != "" && strings.HasPrefix(m.TopicKey, prefix) {
			score[m.ID] += 4
		}
		if m.Pinned {
			score[m.ID] += 2
		}
		text := strings.ToLower(m.Title + " " + m.Content)
		for _, w := range words[:min(len(words), 32)] {
			if len(w) > 1 && strings.Contains(text, w) {
				score[m.ID]++
			}
		}
		items = append(items, m)
	}
	sort.SliceStable(items, func(i, j int) bool { return score[items[i].ID] > score[items[j].ID] })
	return items[:min(len(items), 5)], rows.Err()
}

// SkipProviderMemory respects both exclusions and user corrections. A local
// correction supersedes the external preview without modifying the sidecar.
func (s *Service) SkipProviderMemory(ctx context.Context, key string) bool {
	var skip bool
	err := s.Store.DB.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM yolu_assistant_memories m WHERE topic_key=? AND deleted_at=0 AND (content<>'[Engram]' OR EXISTS(SELECT 1 FROM assistant_memory_exclusions x WHERE x.id=m.id)))`, key).Scan(&skip)
	return err != nil || skip
}

func (s *Service) DispatchMemorySource(ctx context.Context, id string, round int) (DispatchState, error) {
	var topic int64
	err := s.Store.DB.QueryRowContext(ctx, `SELECT topic FROM assistant_dispatch_rounds WHERE delegation_id=? AND round=?`, id, round).Scan(&topic)
	if err != nil {
		return DispatchState{}, err
	}
	rows, err := s.Dispatches(ctx, topic, id, round, "")
	if err != nil {
		return DispatchState{}, err
	}
	if len(rows) != 1 {
		return DispatchState{}, sql.ErrNoRows
	}
	return rows[0].State, nil
}

func (s *Service) ExcludeMemory(ctx context.Context, id int64) (Memory, error) {
	if _, err := s.Store.DB.ExecContext(ctx, `INSERT OR IGNORE INTO assistant_memory_exclusions(id) SELECT id FROM yolu_assistant_memories WHERE id=? AND deleted_at=0`, id); err != nil {
		return Memory{}, err
	}
	return s.GetMemory(ctx, id)
}
