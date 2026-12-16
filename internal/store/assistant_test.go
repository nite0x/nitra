package store

import (
	"database/sql"
	"path/filepath"
	"strings"
	"testing"
)

func TestAssistantEngineMigration(t *testing.T) {
	for _, mode := range []string{"fresh", "legacy"} {
		t.Run(mode, func(t *testing.T) {
			dir := t.TempDir()
			if mode == "legacy" {
				db, err := sql.Open("sqlite", filepath.Join(dir, "nitra.db"))
				if err != nil {
					t.Fatal(err)
				}
				legacy := strings.ReplaceAll(assistantEngineSchema, ",'opencode','pi'", "")
				_, err = db.Exec(legacy + `
 CREATE INDEX yolu_assistant_segments_status ON yolu_assistant_segments(status,updated_at);
 INSERT INTO yolu_assistant_profile(id,provider,active_segment_id,last_read_item_id) VALUES(1,'cursor','old',42);
 INSERT INTO yolu_assistant_segments(id,provider,native_session_id,created_at,updated_at) VALUES('old','cursor','native',1,2);`)
				db.Close()
				if err != nil {
					t.Fatal(err)
				}
			}
			s, err := Open(dir)
			if err != nil {
				t.Fatal(err)
			}
			defer s.Close()
			if mode == "legacy" {
				var native string
				if err := s.DB.QueryRow(`SELECT native_session_id FROM yolu_assistant_profile p JOIN yolu_assistant_segments s ON p.active_segment_id=s.id WHERE p.provider='cursor' AND p.last_read_item_id=42`).Scan(&native); err != nil || native != "native" {
					t.Fatalf("lost segment: %q %v", native, err)
				}
			}
			for _, provider := range []string{"pi", "opencode"} {
				if _, err := s.DB.Exec("UPDATE yolu_assistant_profile SET provider=?", provider); err != nil {
					t.Fatal(err)
				}
				if _, err := s.DB.Exec("INSERT INTO yolu_assistant_segments(id,provider,created_at,updated_at) VALUES(?,?,1,2)", provider, provider); err != nil {
					t.Fatal(err)
				}
			}
			if err := s.migrate(); err != nil {
				t.Fatal(err)
			}
			var count int
			if err := s.DB.QueryRow(`SELECT count(*) FROM yolu_assistant_segments INDEXED BY yolu_assistant_segments_status WHERE status='active' AND provider IN ('pi','opencode')`).Scan(&count); err != nil || count != 2 {
				t.Fatalf("segments after migration: %d %v", count, err)
			}
			if _, err := s.DB.Exec("UPDATE yolu_assistant_profile SET provider='unknown'"); err == nil {
				t.Fatal("accepted unknown provider")
			}
		})
	}
}
