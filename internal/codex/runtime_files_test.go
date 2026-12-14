package codex

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestRuntimeFilesDetectsNPMPackageUpdate(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	if err := os.Mkdir(bin, 0700); err != nil {
		t.Fatal(err)
	}
	entry := filepath.Join(bin, "codex.js")
	manifest := filepath.Join(dir, "package.json")
	for _, file := range []string{entry, manifest} {
		if err := os.WriteFile(file, []byte("old"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, cmd := range []*exec.Cmd{
		exec.CommandContext(context.Background(), entry, "app-server"),
		exec.CommandContext(context.Background(), "node", entry, "app-server"),
	} {
		before := runtimeFiles(cmd)
		if !sameRuntime(before, runtimeFiles(cmd)) {
			t.Fatal("unchanged npm installation differs")
		}
		next := manifest + ".next"
		if err := os.WriteFile(next, []byte("new"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(next, manifest); err != nil {
			t.Fatal(err)
		}
		if sameRuntime(before, runtimeFiles(cmd)) {
			t.Fatal("package update with unchanged JS launcher was missed")
		}
	}
}
