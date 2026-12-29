package store

import (
	"database/sql"
	"strings"
)

const assistantEngineSchema = `
CREATE TABLE IF NOT EXISTS yolu_assistant_profile (
 id INTEGER PRIMARY KEY CHECK(id = 1),
 provider TEXT NOT NULL DEFAULT 'codex' CHECK(provider IN ('codex','agy','cursor','opencode','pi')),
 model TEXT NOT NULL DEFAULT '',
 reasoning_effort TEXT NOT NULL DEFAULT '',
 active_segment_id TEXT NOT NULL DEFAULT '',
 proactive_config TEXT NOT NULL DEFAULT '{}',
 last_read_item_id INTEGER NOT NULL DEFAULT 0,
 updated_at INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS yolu_assistant_segments (
 id TEXT PRIMARY KEY,
 provider TEXT NOT NULL CHECK(provider IN ('codex','agy','cursor','opencode','pi')),
 native_session_id TEXT NOT NULL DEFAULT '',
 model TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','rolled')),
 turn_count INTEGER NOT NULL DEFAULT 0,
 summary TEXT NOT NULL DEFAULT '',
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL);
`

// SQLite cannot alter a CHECK constraint in place. Rebuild only tables
// with the original three-provider constraint inside the startup transaction.
func migrateAssistantEngines(tx *sql.Tx) error {
	for _, table := range []struct{ name, columns string }{
		{"yolu_assistant_profile", "id, provider, model, reasoning_effort, active_segment_id, proactive_config, last_read_item_id, updated_at"},
		{"yolu_assistant_segments", "id, provider, native_session_id, model, status, turn_count, summary, created_at, updated_at"},
	} {
		var ddl string
		err := tx.QueryRow("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?", table.name).Scan(&ddl)
		if err == sql.ErrNoRows {
			continue
		}
		if err != nil {
			return err
		}
		if !strings.Contains(ddl, "provider IN ('codex','agy','cursor')") {
			continue
		}
		old := table.name + "_legacy"
		if _, err := tx.Exec("ALTER TABLE " + table.name + " RENAME TO " + old + ";" +
			assistantEngineSchema +
			"INSERT INTO " + table.name + " (" + table.columns + ") SELECT " + table.columns + " FROM " + old + "; DROP TABLE " + old); err != nil {
			return err
		}
	}
	return nil
}

// MigrateAssistant creates the tables for Nitra's single persistent personal
// assistant, its underlying engine segments, continuous timeline, SQLite FTS5
// personal memories, and proactive watch rules.
func MigrateAssistant(tx *sql.Tx) error {
	if err := migrateAssistantEngines(tx); err != nil {
		return err
	}
	_, err := tx.Exec(assistantEngineSchema + `
INSERT OR IGNORE INTO yolu_assistant_profile(id, provider, model, reasoning_effort, active_segment_id, proactive_config, last_read_item_id, updated_at)
 VALUES(1, 'codex', '', '', '', '{}', 0, 0);

CREATE INDEX IF NOT EXISTS yolu_assistant_segments_status ON yolu_assistant_segments(status, updated_at);

CREATE TABLE IF NOT EXISTS yolu_assistant_timeline (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 segment_id TEXT NOT NULL DEFAULT '',
 kind TEXT NOT NULL CHECK(kind IN ('user_message','assistant_reply','proactive_alert','briefing','action_proposal','dispatch_card','topic_divider')),
 content TEXT NOT NULL DEFAULT '',
 payload TEXT NOT NULL DEFAULT '{}',
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS yolu_assistant_timeline_segment ON yolu_assistant_timeline(segment_id, id);

CREATE TABLE IF NOT EXISTS assistant_groups (
 id TEXT PRIMARY KEY, operation TEXT NOT NULL UNIQUE,
 topic INTEGER NOT NULL, source INTEGER NOT NULL REFERENCES yolu_assistant_timeline(id) ON DELETE CASCADE,
 card INTEGER NOT NULL UNIQUE REFERENCES yolu_assistant_timeline(id) ON DELETE CASCADE,
 version INTEGER NOT NULL, active INTEGER NOT NULL, unread INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS assistant_groups_active ON assistant_groups(active,topic);

CREATE TABLE IF NOT EXISTS assistant_send_requests (
 request_id TEXT PRIMARY KEY,
 reply INTEGER NOT NULL UNIQUE REFERENCES yolu_assistant_timeline(id) ON DELETE CASCADE,
 new_topic INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS assistant_dispatch_rounds (
 delegation_id TEXT NOT NULL,
 round INTEGER NOT NULL CHECK(round>0),
 topic INTEGER NOT NULL,
 source INTEGER NOT NULL REFERENCES yolu_assistant_timeline(id) ON DELETE CASCADE,
 operation TEXT NOT NULL UNIQUE,
 request_id TEXT NOT NULL UNIQUE,
 card INTEGER NOT NULL UNIQUE REFERENCES yolu_assistant_timeline(id) ON DELETE CASCADE,
 notification INTEGER UNIQUE REFERENCES yolu_assistant_timeline(id),
 PRIMARY KEY(delegation_id,round));
CREATE INDEX IF NOT EXISTS assistant_dispatch_topic ON assistant_dispatch_rounds(topic,card);
CREATE TRIGGER IF NOT EXISTS assistant_delete_dispatch_cards
 BEFORE DELETE ON yolu_assistant_timeline WHEN OLD.kind='user_message'
 BEGIN
 DELETE FROM yolu_assistant_timeline WHERE id IN (
 SELECT card FROM assistant_groups WHERE source=OLD.id
 UNION SELECT card FROM assistant_dispatch_rounds WHERE source=OLD.id AND operation LIKE 'group/%');
 END;

CREATE TABLE IF NOT EXISTS yolu_assistant_memories (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 topic_key TEXT NOT NULL DEFAULT '',
 category TEXT NOT NULL DEFAULT 'fact' CHECK(category IN ('preference','goal','workflow','fact','project_note')),
 title TEXT NOT NULL,
 content TEXT NOT NULL,
 pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
 source TEXT NOT NULL DEFAULT 'auto' CHECK(source IN ('auto','manual')),
 source_item_id INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 deleted_at INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS assistant_memory_exclusions (id INTEGER PRIMARY KEY REFERENCES yolu_assistant_memories(id) ON DELETE CASCADE);
CREATE UNIQUE INDEX IF NOT EXISTS yolu_assistant_memories_topic
 ON yolu_assistant_memories(topic_key) WHERE deleted_at = 0 AND topic_key <> '';
CREATE INDEX IF NOT EXISTS yolu_assistant_memories_active
 ON yolu_assistant_memories(deleted_at, pinned DESC, updated_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS yolu_assistant_memories_fts USING fts5(
 title,
 content,
 content='yolu_assistant_memories',
 content_rowid='id',
 tokenize='trigram');

CREATE TRIGGER IF NOT EXISTS yolu_assistant_memories_ai AFTER INSERT ON yolu_assistant_memories BEGIN
 INSERT INTO yolu_assistant_memories_fts(rowid, title, content) VALUES (new.id, new.title, new.content);
END;
CREATE TRIGGER IF NOT EXISTS yolu_assistant_memories_ad AFTER DELETE ON yolu_assistant_memories BEGIN
 INSERT INTO yolu_assistant_memories_fts(yolu_assistant_memories_fts, rowid, title, content) VALUES('delete', old.id, old.title, old.content);
END;
CREATE TRIGGER IF NOT EXISTS yolu_assistant_memories_au AFTER UPDATE ON yolu_assistant_memories BEGIN
 INSERT INTO yolu_assistant_memories_fts(yolu_assistant_memories_fts, rowid, title, content) VALUES('delete', old.id, old.title, old.content);
 INSERT INTO yolu_assistant_memories_fts(rowid, title, content) VALUES (new.id, new.title, new.content);
END;

CREATE TABLE IF NOT EXISTS yolu_assistant_watches (
 id TEXT PRIMARY KEY,
 kind TEXT NOT NULL CHECK(kind IN ('session_group_done','daily_briefing','stalled_approval','dirty_worktree')),
 title TEXT NOT NULL DEFAULT '',
 config TEXT NOT NULL DEFAULT '{}',
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','triggered','paused','canceled')),
 next_run_at INTEGER NOT NULL DEFAULT 0,
 last_triggered_at INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS yolu_assistant_watches_active ON yolu_assistant_watches(status, next_run_at);`)
	if err != nil {
		return err
	}
	if err := MigrateAssistantAccess(tx); err != nil {
		return err
	}
	return migrateAssistantTopics(tx)
}
