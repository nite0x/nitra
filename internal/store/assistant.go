package store

import "database/sql"

// MigrateAssistant creates the tables for Nitra's single persistent personal
// assistant, its underlying engine segments, continuous timeline, SQLite FTS5
// personal memories, and proactive watch rules.
func MigrateAssistant(tx *sql.Tx) error {
	_, err := tx.Exec(`
CREATE TABLE IF NOT EXISTS yolu_assistant_profile (
 id INTEGER PRIMARY KEY CHECK(id = 1),
 provider TEXT NOT NULL DEFAULT 'codex' CHECK(provider IN ('codex','agy','cursor')),
 model TEXT NOT NULL DEFAULT '',
 reasoning_effort TEXT NOT NULL DEFAULT '',
 active_segment_id TEXT NOT NULL DEFAULT '',
 proactive_config TEXT NOT NULL DEFAULT '{}',
 last_read_item_id INTEGER NOT NULL DEFAULT 0,
 updated_at INTEGER NOT NULL DEFAULT 0);
INSERT OR IGNORE INTO yolu_assistant_profile(id, provider, model, reasoning_effort, active_segment_id, proactive_config, last_read_item_id, updated_at)
 VALUES(1, 'codex', '', '', '', '{}', 0, 0);

CREATE TABLE IF NOT EXISTS yolu_assistant_segments (
 id TEXT PRIMARY KEY,
 provider TEXT NOT NULL CHECK(provider IN ('codex','agy','cursor')),
 native_session_id TEXT NOT NULL DEFAULT '',
 model TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','rolled')),
 turn_count INTEGER NOT NULL DEFAULT 0,
 summary TEXT NOT NULL DEFAULT '',
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL);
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
	return err
}
