package app

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/nite0x/nitra/internal/platform"
	"github.com/nite0x/nitra/internal/store"
)

// Publish a verified copy in one rename. The original profile remains the
// rollback copy. Never merge two profiles or rewrite stored absolute paths.
func migrateProfile(old, dst string) error {
	if _, err := os.Lstat(dst); err == nil || !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	info, err := os.Lstat(old)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("expected a local directory at %s", old)
	}
	unlock, err := platform.LockDataDirectory(old)
	if err != nil {
		return fmt.Errorf("lock old profile: %w", err)
	}
	defer unlock()
	tmp, err := os.MkdirTemp(filepath.Dir(dst), ".nitra-migrate-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	err = filepath.WalkDir(old, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if path == old {
			return nil
		}
		rel, err := filepath.Rel(old, path)
		if err != nil {
			return err
		}
		if rel == "instance.lock" || rel == "service.json" || rel == "instance-url" || (filepath.Dir(rel) == "." && strings.HasPrefix(rel, ".service-") && strings.HasSuffix(rel, ".json")) {
			return nil
		}
		target := filepath.Join(tmp, rel)
		if d.IsDir() {
			return os.Mkdir(target, 0700)
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("cannot safely copy special file %s", rel)
		}
		return copyProfileFile(path, target, info.Mode())
	})
	if err != nil {
		return err
	}
	if _, err = os.Stat(filepath.Join(tmp, "worktree-hub.db")); err == nil {
		if err = checkProfileDB(tmp); err != nil {
			return err
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if _, err = os.Lstat(dst); !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("destination changed during migration: %s", dst)
	}
	return os.Rename(tmp, dst)
}

func checkProfileDB(dir string) error {
	s, err := store.OpenReadOnly(dir)
	if err != nil {
		return err
	}
	defer s.Close()
	var result string
	if err = s.DB.QueryRow("PRAGMA quick_check").Scan(&result); err != nil {
		return err
	}
	if result != "ok" {
		return fmt.Errorf("SQLite quick_check: %s", result)
	}
	return nil
}

func copyProfileFile(src, dst string, mode fs.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600|mode.Perm()&0100)
	if err != nil {
		return err
	}
	hash := sha256.New()
	_, err = io.Copy(io.MultiWriter(out, hash), in)
	if err == nil {
		err = out.Sync()
	}
	closeErr := out.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	check, err := os.Open(dst)
	if err != nil {
		return err
	}
	defer check.Close()
	actual := sha256.New()
	if _, err = io.Copy(actual, check); err != nil {
		return err
	}
	if !bytes.Equal(hash.Sum(nil), actual.Sum(nil)) {
		return fmt.Errorf("checksum mismatch for %s", src)
	}
	return nil
}
