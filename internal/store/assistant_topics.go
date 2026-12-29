package store

import "database/sql"

// The divider's rowid was already the stable scope of grants and dispatches.
// Zero names the undivided prefix. Notifications can arrive after any divider.
func migrateAssistantTopics(tx *sql.Tx) error {
	cols, err := tableColumns(tx, "yolu_assistant_timeline")
	if err != nil || cols["topic"] {
		return err
	}
	_, err = tx.Exec(`
 ALTER TABLE yolu_assistant_timeline ADD COLUMN topic INTEGER NOT NULL DEFAULT 0;
 CREATE INDEX assistant_topic_boundary ON yolu_assistant_timeline(kind,id);
 UPDATE yolu_assistant_timeline AS t SET topic=COALESCE(
 (SELECT max(id) FROM yolu_assistant_timeline WHERE kind='topic_divider' AND id<=t.id),0);
 UPDATE yolu_assistant_timeline AS t SET topic=r.topic FROM assistant_dispatch_rounds r WHERE t.id=r.card OR t.id=r.notification;
 UPDATE yolu_assistant_timeline AS t SET topic=g.topic FROM assistant_groups g WHERE t.id=g.card;
 UPDATE yolu_assistant_timeline AS t SET topic=a.topic FROM assistant_selections a WHERE t.id=a.item;
 CREATE INDEX assistant_topic_messages ON yolu_assistant_timeline(topic,id);
 CREATE TABLE assistant_topics(
 id INTEGER PRIMARY KEY, title TEXT NOT NULL, manual INTEGER NOT NULL DEFAULT 0,
 pinned INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, exchanged INTEGER NOT NULL,
 last_read INTEGER NOT NULL DEFAULT 0, segment TEXT NOT NULL DEFAULT '');
 CREATE INDEX assistant_topic_order ON assistant_topics(pinned DESC,exchanged DESC,id DESC);
 INSERT INTO assistant_topics(id,title,created,exchanged,last_read)
 SELECT topic,CASE WHEN topic=0 THEN '历史对话' ELSE COALESCE(
 (SELECT substr(content,1,40) FROM yolu_assistant_timeline WHERE topic=t.topic AND kind='user_message' ORDER BY id LIMIT 1),'历史对话') END,
 min(created_at),max(updated_at),(SELECT last_read_item_id FROM yolu_assistant_profile WHERE id=1)
 FROM yolu_assistant_timeline t GROUP BY topic HAVING count(*) FILTER(WHERE kind!='topic_divider')>0;
 -- Older engines inherited the same workspace prompt. Rebuild from scoped history.
 UPDATE yolu_assistant_segments SET status='rolled' WHERE status='active';
 ALTER TABLE assistant_once RENAME TO assistant_once_legacy;
 CREATE TABLE assistant_once(project TEXT NOT NULL, source INTEGER REFERENCES yolu_assistant_timeline(id) ON DELETE CASCADE,
 topic INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(topic,project));
 INSERT INTO assistant_once SELECT project,source,coalesce(t.topic,(SELECT coalesce(max(id),0) FROM yolu_assistant_timeline WHERE kind='topic_divider'))
 FROM assistant_once_legacy LEFT JOIN yolu_assistant_timeline t ON t.id=source;
 DROP TABLE assistant_once_legacy;
 `)
	return err
}
