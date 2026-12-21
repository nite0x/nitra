package store

import "database/sql"

func MigrateAssistantAccess(tx *sql.Tx) error {
	_, err := tx.Exec(`
 CREATE TABLE IF NOT EXISTS assistant_access (
 id INTEGER PRIMARY KEY CHECK(id=1), policy TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS assistant_once (
 project TEXT PRIMARY KEY, source INTEGER REFERENCES yolu_assistant_timeline(id) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS assistant_links (
 id TEXT PRIMARY KEY, topic INTEGER NOT NULL, environment TEXT NOT NULL, session TEXT NOT NULL, project TEXT NOT NULL, directory TEXT NOT NULL, provider TEXT NOT NULL, branch TEXT NOT NULL,run TEXT NOT NULL, created INTEGER NOT NULL,
 UNIQUE(topic,environment,session));
 CREATE TABLE IF NOT EXISTS assistant_selections (
 id TEXT PRIMARY KEY, source INTEGER NOT NULL REFERENCES yolu_assistant_timeline(id) ON DELETE CASCADE,
 item INTEGER NOT NULL UNIQUE REFERENCES yolu_assistant_timeline(id) ON DELETE CASCADE, topic INTEGER NOT NULL, UNIQUE(source));
 `)
	return err
}
