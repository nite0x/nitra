package app

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/nite0x/nitra/internal/platform"
	"github.com/nite0x/nitra/internal/store"
)

func TestNitraProfileMigration(t *testing.T) {
	root := t.TempDir()
	old, dst := filepath.Join(root, "worktree-hub"), filepath.Join(root, "nitra")
	if err := migrateProfile(old, dst); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(dst); !os.IsNotExist(err) {
		t.Fatal("fresh install copied a nonexistent profile")
	}
	if err := os.MkdirAll(filepath.Join(old, "memory"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"memory/engram.db", "service.json", "instance-url"} {
		if err := os.WriteFile(filepath.Join(old, name), []byte("old-data"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	s, err := store.Open(old)
	if err != nil {
		t.Fatal(err)
	}
	const saved = "/repos/yolu/分支"
	if _, err = s.DB.Exec("INSERT INTO settings(key,value) VALUES('migration-test',?)", saved); err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	unlock, err := platform.LockDataDirectory(old)
	if err != nil {
		t.Fatal(err)
	}
	err = migrateProfile(old, dst)
	unlock()
	if err == nil {
		t.Fatal("copied a locked profile")
	}
	if err = migrateProfile(old, dst); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"service.json", "instance-url", "instance.lock"} {
		if _, err = os.Stat(filepath.Join(dst, name)); !os.IsNotExist(err) {
			t.Fatal("copied runtime state", name)
		}
	}
	for _, dir := range []string{old, dst} {
		data, err := os.ReadFile(filepath.Join(dir, "memory", "engram.db"))
		if err != nil || string(data) != "old-data" {
			t.Fatal(dir, err)
		}
		db, err := store.Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		var value string
		if err = db.DB.QueryRow("SELECT value FROM settings WHERE key='migration-test'").Scan(&value); err != nil || value != saved {
			t.Fatal(value, err)
		}
		if err = db.Close(); err != nil {
			t.Fatal(err)
		}
	}
	target := filepath.Join(dst, "memory", "engram.db")
	if err = os.WriteFile(target, []byte("new"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = migrateProfile(old, dst); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(target); err != nil || string(data) != "new" {
		t.Fatal("overwrote new data", err)
	}
}

func TestNitraMigrationRollback(t *testing.T) {
	root := t.TempDir()
	old, dst := filepath.Join(root, "legacy"), filepath.Join(root, "nitra")
	if err := os.Mkdir(old, 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(old, "worktree-hub.db")
	if err := os.WriteFile(file, []byte("not a database"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := migrateProfile(old, dst); err == nil {
		t.Fatal("published corrupt database")
	}
	if data, err := os.ReadFile(file); err != nil || string(data) != "not a database" {
		t.Fatal("legacy data changed", err)
	}
	if entries, err := os.ReadDir(root); err != nil || len(entries) != 1 {
		t.Fatal("staging directory leaked", entries, err)
	}
}
