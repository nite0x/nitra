package assistant

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/session"
)

type topicKey struct{}

func WithTopic(ctx context.Context, id int64) context.Context {
	return context.WithValue(ctx, topicKey{}, id)
}
func topicID(ctx context.Context) (int64, bool) {
	id, ok := ctx.Value(topicKey{}).(int64)
	return id, ok
}
func scope(ctx context.Context) int64 { id, _ := topicID(ctx); return id }

// A topic owns the existing provider runner, including its cancellation and
// approval channel. The parent routes MCP tokens and durable invalidations.
// HoldTopic keeps an HTTP request or stream attached to a single runner.
// Background turns and title jobs retain their own references.
func (s *Service) HoldTopic(ctx context.Context) func() {
	s.mu.Lock()
	child := s.topicLocked(ctx)
	if child != s {
		child.mu.Lock()
		child.holders++
		child.mu.Unlock()
	}
	s.mu.Unlock()
	return child.release
}

func (s *Service) release() {
	if s.parent == nil {
		return
	}
	root := s.parent
	root.mu.Lock()
	defer root.mu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.holders--
	if !root.closed && s.holders == 0 && root.children[s.topic] == s {
		delete(root.children, s.topic)
	}
}

func (s *Service) ForTopic(ctx context.Context) *Service {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.topicLocked(ctx)
}
func (s *Service) topicLocked(ctx context.Context) *Service {
	id, ok := topicID(ctx)
	if !ok || s.parent != nil {
		return s
	}
	if child := s.children[id]; child != nil {
		return child
	}
	child := &Service{Store: s.Store, DataDir: s.DataDir, MCPCommand: s.MCPCommand, Deps: s.Deps,
		openCodex: s.openCodex, openAgy: s.openAgy, openCursor: s.openCursor, openOpenCode: s.openOpenCode, openPi: s.openPi,
		grants: map[string]*grantEntry{}, shutdown: make(chan struct{}), closed: s.closed,
		parent: s, topic: id, state: LiveState{TopicID: id, Status: "idle", UnreadCount: s.state.UnreadCount, MemoryCount: s.state.MemoryCount}}
	if !s.closed {
		s.children[id] = child
	}
	return child
}
func (s *Service) scoped(ctx context.Context) context.Context {
	if s.parent != nil {
		return WithTopic(ctx, s.topic)
	}
	return ctx
}
func (s *Service) broadcast(fn func(*LiveState)) {
	if s.parent != nil {
		s.parent.broadcast(fn)
		return
	}
	s.notifyState(fn)
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, child := range s.children {
		child.notifyState(fn)
	}
}

func (db turnStore) ensureTopic(ctx context.Context, text string) error {
	title := session.InitialTitle(text)
	if title == "" {
		title = singleLineTrim(text, 40)
	}
	now := nowUnixMilli()
	_, err := db.ExecContext(ctx, `INSERT INTO assistant_topics(id,title,created,exchanged) VALUES(?,?,?,?)
 ON CONFLICT(id) DO UPDATE SET exchanged=excluded.exchanged,title=CASE WHEN manual=0 AND title='' THEN excluded.title ELSE title END`, scope(ctx), singleLineTrim(title, 40), now, now)
	return err
}

type Topic struct {
	ID        int64  `json:"id"`
	Title     string `json:"title"`
	Pinned    bool   `json:"pinned"`
	Exchanged int64  `json:"exchanged"`
	Unread    bool   `json:"unread"`
	Busy      bool   `json:"busy"`
	Snippet   string `json:"snippet,omitempty"`
}

func (s *Service) Topics(ctx context.Context, q string, offset int, id *int64) ([]Topic, error) {
	q = strings.TrimSpace(q)
	rows, err := s.Store.DB.QueryContext(ctx, `SELECT a.id,a.title,a.pinned,a.exchanged,
 EXISTS(SELECT 1 FROM yolu_assistant_timeline t WHERE t.topic=a.id AND t.id>a.last_read AND kind NOT IN ('user_message','topic_divider') AND json_extract(payload,'$.status') IS NOT 'streaming')
 OR EXISTS(SELECT 1 FROM assistant_groups WHERE topic=a.id AND unread=1),
 EXISTS(SELECT 1 FROM assistant_dispatch_rounds WHERE topic=a.id AND notification IS NULL) OR EXISTS(SELECT 1 FROM assistant_groups WHERE topic=a.id AND active=1),
 CASE WHEN ?1='' THEN '' ELSE coalesce((SELECT substr(content,max(1,instr(lower(content),lower(?1))-30),100)
 FROM yolu_assistant_timeline WHERE topic=a.id AND kind!='topic_divider' AND instr(lower(content),lower(?1))>0 ORDER BY id DESC LIMIT 1),'') END AS snippet
 FROM assistant_topics a WHERE (?2 IS NULL OR a.id=?2) AND (?1='' OR instr(lower(title),lower(?1))>0 OR snippet!='')
 ORDER BY pinned DESC,exchanged DESC,id DESC LIMIT 40 OFFSET ?3`, q, id, offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []Topic{}
	for rows.Next() {
		var t Topic
		if err := rows.Scan(&t.ID, &t.Title, &t.Pinned, &t.Exchanged, &t.Unread, &t.Busy, &t.Snippet); err != nil {
			return nil, err
		}
		s.mu.Lock()
		child := s.children[t.ID]
		s.mu.Unlock()
		if child != nil && child.LiveSnapshot().Busy {
			t.Busy = true
		}
		items = append(items, t)
	}
	return items, rows.Err()
}
func (s *Service) EditTopic(ctx context.Context, action, value string) error {
	id, ok := topicID(ctx)
	if !ok {
		return errors.New("missing topic")
	}
	if action == "open" {
		return s.Store.SaveSetting(ctx, "assistant.last", fmt.Sprint(id))
	}
	child := s.ForTopic(ctx)
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	switch action {
	case "rename":
		value = strings.TrimSpace(value)
		if value == "" || len([]rune(value)) > 120 {
			return errors.New("请输入 1 至 120 个字符")
		}
		_, err = tx.ExecContext(ctx, "UPDATE assistant_topics SET title=?,manual=1 WHERE id=?", value, id)
	case "pin", "unpin":
		_, err = tx.ExecContext(ctx, "UPDATE assistant_topics SET pinned=? WHERE id=?", action == "pin", id)
	case "delete", "clear":
		var active bool
		if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM assistant_dispatch_rounds WHERE topic=? AND notification IS NULL) OR EXISTS(SELECT 1 FROM assistant_groups WHERE topic=? AND active=1)`, id, id).Scan(&active); err != nil {
			return err
		}
		if active || child.LiveSnapshot().Busy {
			return errors.New("此话题仍有任务在执行，请等待完成或先停止任务")
		}
		for _, query := range []string{
			"DELETE FROM conversation_drafts WHERE key='nitra.bot.'||?",
			"DELETE FROM assistant_dispatch_rounds WHERE topic=?",
			"DELETE FROM assistant_groups WHERE topic=?",
			"DELETE FROM assistant_links WHERE topic=?",
			"DELETE FROM assistant_once WHERE topic=?",
			"DELETE FROM yolu_assistant_segments WHERE id IN (SELECT segment_id FROM yolu_assistant_timeline WHERE topic=? AND segment_id!='') AND NOT EXISTS (SELECT 1 FROM yolu_assistant_timeline WHERE segment_id=yolu_assistant_segments.id AND topic!=?1)",
			"DELETE FROM yolu_assistant_timeline WHERE topic=? AND kind!='topic_divider'",
			"UPDATE assistant_topics SET segment='',last_read=0,title=CASE WHEN manual THEN title ELSE '' END WHERE id=?",
		} {
			if _, err = tx.ExecContext(ctx, query, id); err != nil {
				return err
			}
		}
		if action == "delete" {
			if _, err = tx.ExecContext(ctx, "DELETE FROM settings WHERE key='assistant.last' AND value=?", fmt.Sprint(id)); err != nil {
				return err
			}
			_, err = tx.ExecContext(ctx, "DELETE FROM assistant_topics WHERE id=?", id)
		}
	default:
		return fmt.Errorf("unknown topic action %q", action)
	}
	if err != nil {
		return err
	}
	if err = tx.Commit(); err == nil {
		if action == "delete" || action == "clear" {
			child.notifyState(func(st *LiveState) {
				if !st.Busy {
					*st = LiveState{TopicID: id, Revision: st.Revision, DispatchRevision: st.DispatchRevision, Status: "idle", MemoryCount: st.MemoryCount}
				}
			})
			_ = os.Remove(filepath.Join(child.DataDir, "assistant-topics", fmt.Sprint(id), "AGENTS.md"))
		}
		s.dispatchChanged(0)
	}
	return err
}

func (s *Service) topicSegment(ctx context.Context) (string, error) {
	var seg string
	err := s.Store.DB.QueryRowContext(ctx, "SELECT segment FROM assistant_topics WHERE id=?", scope(ctx)).Scan(&seg)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return seg, err
}

var topicSearch = regexp.MustCompile(`(?i)(查找|检索|搜索|回顾|找一下|搜一下).{0,32}(话题|历史对话)|(?:search|find|look up).{0,32}(?:topics|bot history)`)

func topicExcerpts(matches []Topic, current int64) []map[string]string {
	var out []map[string]string
	for _, match := range matches {
		if match.ID == current {
			continue
		}
		out = append(out, map[string]string{"title": session.SafeExecutionLog(match.Title), "snippet": session.SafeExecutionLog(match.Snippet)})
		if len(out) == 5 {
			break
		}
	}
	return out
}

// The source row guards against a delayed title after clear/delete and ID reuse.
func (s *Service) generateTitle(source int64, model, text string) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	go func() {
		select {
		case <-s.shutdown:
			cancel()
		case <-ctx.Done():
		}
	}()
	dir, err := s.workspaceDir()
	if err != nil {
		return
	}
	input, _, _ := strings.Cut(text, "<reference ")
	if session.InitialTitle(input) == "" {
		return
	}
	name, err := s.Deps.Title(ctx, dir, model, input)
	if err != nil || strings.TrimSpace(name) == "" {
		return
	}
	result, err := s.Store.DB.ExecContext(ctx, `UPDATE assistant_topics SET title=? WHERE id=? AND manual=0 AND EXISTS(SELECT 1 FROM yolu_assistant_timeline WHERE id=? AND topic=assistant_topics.id)`, singleLineTrim(name, 40), s.topic, source)
	if err == nil {
		if n, _ := result.RowsAffected(); n == 1 {
			s.notifyState(func(st *LiveState) { st.DispatchRevision++ })
		}
	}
}
