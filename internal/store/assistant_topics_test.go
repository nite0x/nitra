package store

import (
	"database/sql"
	"testing"
)

func TestAssistantTopicMigration(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`
 CREATE TABLE yolu_assistant_timeline(id INTEGER PRIMARY KEY,kind TEXT,content TEXT,created_at INTEGER,updated_at INTEGER);
 INSERT INTO yolu_assistant_timeline VALUES(1,'user_message','新话题',1,1),(2,'dispatch_card','initial',2,2),(3,'topic_divider','boundary',3,3),(4,'user_message','next',4,4),(5,'dispatch_card','late',5,5);
 CREATE TABLE assistant_dispatch_rounds(topic INTEGER,card INTEGER,notification INTEGER);
 INSERT INTO assistant_dispatch_rounds VALUES(0,2,5);
 CREATE TABLE assistant_groups(topic INTEGER,card INTEGER);
 CREATE TABLE assistant_selections(topic INTEGER,item INTEGER);
 CREATE TABLE yolu_assistant_profile(id INTEGER,last_read_item_id INTEGER);
 INSERT INTO yolu_assistant_profile VALUES(1,2);
 CREATE TABLE yolu_assistant_segments(status TEXT);
 CREATE TABLE assistant_once(project TEXT,source INTEGER);
 CREATE TABLE assistant_topics(id INTEGER);`)
	if err != nil {
		t.Fatal(err)
	}
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if migrateAssistantTopics(tx) == nil {
		t.Fatal("expected failure")
	}
	if err = tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	if cols, err := tableColumns(db, "yolu_assistant_timeline"); err != nil || cols["topic"] {
		t.Fatal("partial migration")
	}
	if _, err = db.Exec("DROP TABLE assistant_topics"); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		tx, err = db.Begin()
		if err != nil {
			t.Fatal(err)
		}
		if err = migrateAssistantTopics(tx); err != nil {
			t.Fatal(err)
		}
		if err = tx.Commit(); err != nil {
			t.Fatal(err)
		}
	}
	var ids string
	if err = db.QueryRow("SELECT group_concat(topic,',') FROM (SELECT topic FROM yolu_assistant_timeline ORDER BY id)").Scan(&ids); err != nil || ids != "0,0,3,3,0" {
		t.Fatal(ids, err)
	}
	var count int
	if err = db.QueryRow("SELECT count(*) FROM assistant_topics WHERE (id=0 AND title='历史对话') OR (id=3 AND title='next')").Scan(&count); err != nil || count != 2 {
		t.Fatal(count, err)
	}
}
