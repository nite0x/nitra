package execution

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBrowseWorkspaceLocalAndRemoteBoundaries(t *testing.T) {
	root := t.TempDir()
	os.MkdirAll(filepath.Join(root, "src"), 0700)
	os.MkdirAll(filepath.Join(root, ".git"), 0700)
	os.WriteFile(filepath.Join(root, "src", "你好.ts"), []byte("<script>inert</script>\n"), 0600)
	os.WriteFile(filepath.Join(root, "binary"), []byte{0, 1, 2}, 0600)
	os.WriteFile(filepath.Join(root, "large"), make([]byte, TextPreviewLimit+1), 0600)
	outside := filepath.Join(t.TempDir(), "secret")
	os.WriteFile(outside, []byte("outside"), 0600)
	hasLink := os.Symlink(outside, filepath.Join(root, "link")) == nil
	os.Symlink(filepath.Join(root, ".git"), filepath.Join(root, "metadata"))
	contexts := []context.Context{context.Background(), WithClient(context.Background(), streamTestClient(t))}
	for _, ctx := range contexts {
		result, err := BrowseWorkspace(ctx, root, "", false)
		if err != nil {
			t.Fatal(err)
		}
		entries := result.(DirectoryPreview).Entries
		if len(entries) == 0 || !entries[0].Directory {
			t.Fatalf("directories not first: %+v", entries)
		}
		for _, entry := range entries {
			if entry.Name == ".git" {
				t.Fatal("git metadata exposed")
			}
		}
		result, err = BrowseWorkspace(ctx, root, "src/你好.ts", true)
		if err != nil || result.(FilePreview).Text != "<script>inert</script>\n" {
			t.Fatalf("file=%+v err=%v", result, err)
		}
		bad := []string{"../secret", outside, ".git", "src/../binary", "metadata", "binary", "large"}
		if hasLink {
			bad = append(bad, "link")
		}
		for _, path := range bad {
			if _, err := BrowseWorkspace(ctx, root, path, true); err == nil {
				t.Errorf("read accepted %q", path)
			}
		}
	}
}

func TestTextPreviewLimits(t *testing.T) {
	root := t.TempDir()
	report := "<!doctype html>" + strings.Repeat("a", 1<<20)
	for _, name := range []string{"report.HTML", "report.htm", "report.txt"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(report), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, ctx := range []context.Context{context.Background(), WithClient(context.Background(), streamTestClient(t))} {
		for _, name := range []string{"./report.HTML", "report.htm", "report.txt"} {
			result, err := BrowseWorkspace(ctx, root, name, true)
			if err != nil || result.(FilePreview).Text != report {
				t.Fatalf("failed to read complete report %s: %v", name, err)
			}
		}
		if file, err := ReadWorkspaceText(ctx, "report.txt", []string{root}); err != nil || file.Text != report {
			t.Fatalf("workspace text preview: %v", err)
		}
	}
	if err := os.Truncate(filepath.Join(root, "report.htm"), TextPreviewLimit+1); err != nil {
		t.Fatal(err)
	}
	if _, err := BrowseWorkspace(context.Background(), root, "report.htm", true); err == nil || !strings.Contains(err.Error(), "10 MiB") {
		t.Fatalf("missing HTML size error: %v", err)
	}
}

func TestTextPreviewBoundary(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "log.md")
	if err := os.WriteFile(path, []byte(strings.Repeat("a", 10<<20)), 0600); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if file, err := ReadFilePreview(ctx, path, []string{root}); err != nil || len(file.Text) != 10<<20 {
		t.Fatalf("at limit: %v", err)
	}
	if err := os.Truncate(path, (10<<20)+1); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadWorkspaceText(ctx, path, []string{root}); err == nil || !strings.Contains(err.Error(), "10 MiB") {
		t.Fatalf("above limit: %v", err)
	}
}
