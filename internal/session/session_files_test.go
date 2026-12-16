package session

import (
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nite0x/nitra/internal/execution"
)

func TestSessionFilePreviewResolvesLinesAndRemoteEnvironment(t *testing.T) {
	for _, remote := range []bool{false, true} {
		t.Run(map[bool]string{false: "local", true: "remote"}[remote], func(t *testing.T) {
			a, _, c, _ := chatFixture(t)
			if remote {
				a.Execution.Remote = testWorkspaceClient(t)
			}
			file := filepath.Join(c.cwd, "预览 file.go")
			if err := os.WriteFile(file, []byte(strings.Repeat("正文\r\n", 600)+"末行"), 0600); err != nil {
				t.Fatal(err)
			}
			code, raw := call(t, a, "GET", "/api/sessions/session/file?path="+url.QueryEscape("预览 file.go")+"&line=350", nil)
			var v struct {
				Path  string   `json:"path"`
				Lines []string `json:"lines"`
				Start int      `json:"start_line"`
				Total int      `json:"total_lines"`
				Line  int      `json:"line"`
			}
			if code != 200 || json.Unmarshal(raw, &v) != nil || v.Path != file || v.Line != 350 || v.Total != 601 || v.Start != 150 || len(v.Lines) != 401 || v.Lines[0] != "正文" {
				t.Fatalf("%d %s", code, raw)
			}
			if code, raw = call(t, a, "GET", "/api/sessions/session/file?path="+url.QueryEscape(file)+"&line=900", nil); code != 200 || !strings.Contains(string(raw), `"line":601`) {
				t.Fatalf("%d %s", code, raw)
			}
			if code, _ := call(t, a, "GET", "/api/sessions/session/file?path=missing", nil); code != 400 {
				t.Fatal(code)
			}
			if code, _ := call(t, a, "GET", "/api/sessions/session/file?path=missing&line=-1", nil); code != 400 {
				t.Fatal(code)
			}
		})
	}
}

func TestSessionFilePreviewAllowsExplicitOutsideFilesAndRestrictsFileTypes(t *testing.T) {
	a, _, c, _ := chatFixture(t)
	extra := t.TempDir()
	outside := t.TempDir()
	if err := a.Execution.Store.SaveSessionDirectories("session", []string{extra}); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{filepath.Join(extra, "allowed.txt"), filepath.Join(outside, "secret.txt")} {
		if err := os.WriteFile(path, []byte("example"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if code, raw := call(t, a, "GET", "/api/sessions/session/file?path="+url.QueryEscape(filepath.Join(extra, "allowed.txt")), nil); code != 200 {
		t.Fatalf("%d %s", code, raw)
	}
	if err := os.Symlink(filepath.Join(outside, "secret.txt"), filepath.Join(c.cwd, "escape")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(c.cwd, "binary"), []byte{0, 1, 2}, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(c.cwd, "large"), []byte(strings.Repeat("a", execution.TextPreviewLimit+1)), 0600); err != nil {
		t.Fatal(err)
	}
	if code, raw := call(t, a, "GET", "/api/sessions/session/file?path="+url.QueryEscape(filepath.Join(outside, "secret.txt")), nil); code != 200 {
		t.Fatalf("outside reference: %d %s", code, raw)
	}
	for _, path := range []string{"escape", "binary", "large", c.cwd} {
		if code, raw := call(t, a, "GET", "/api/sessions/session/file?path="+url.QueryEscape(path), nil); code != 400 {
			t.Fatalf("%s: %d %s", path, code, raw)
		}
	}
}

func TestSessionFileBrowserPreviewsOutsideTextAndTreeImages(t *testing.T) {
	for _, remote := range []bool{false, true} {
		t.Run(map[bool]string{false: "local", true: "remote"}[remote], func(t *testing.T) {
			a, _, c, _ := chatFixture(t)
			if remote {
				a.Execution.Remote = testWorkspaceClient(t)
			}
			outside := filepath.Join(t.TempDir(), "external notes.md")
			if err := os.WriteFile(outside, []byte("外部文件全文\n<script>inert</script>"), 0600); err != nil {
				t.Fatal(err)
			}
			base := "/api/sessions/session/files?"
			code, raw := call(t, a, "GET", base+"file="+url.QueryEscape(outside), nil)
			var preview struct {
				Text, Format string
				DataURL      string `json:"data_url"`
			}
			if code != 200 || json.Unmarshal(raw, &preview) != nil || preview.Text != "外部文件全文\n<script>inert</script>" || preview.Format != "file" {
				t.Fatalf("%d %s", code, raw)
			}
			// The same image is reachable from a tree entry or an absolute link.
			image := filepath.Join(c.cwd, "tree image.png")
			if err := os.WriteFile(image, []byte("\x89PNG\r\n\x1a\n"+strings.Repeat("\x00", 16)), 0600); err != nil {
				t.Fatal(err)
			}
			for _, path := range []string{"tree image.png", image} {
				code, raw := call(t, a, "GET", base+"file="+url.QueryEscape(path), nil)
				if code != 200 || json.Unmarshal(raw, &preview) != nil || preview.Format != "image" || !strings.HasPrefix(preview.DataURL, "data:image/png;base64,") {
					t.Fatalf("%d %s", code, raw)
				}
			}
			if code, raw := call(t, a, "GET", base+"path="+url.QueryEscape(filepath.Dir(outside))+"&dir=", nil); code == 200 {
				t.Fatalf("preview registered outside directory: %s", raw)
			}
		})
	}
}

func TestChatWebLinksOpenExternallyWithoutNavigatingApp(t *testing.T) {
	a, _, _, _ := chatFixture(t)
	opened := ""
	a.openExternal = func(u string) error { opened = u; return nil }
	path := "/api/sessions/session/open-link"
	if code, raw := call(t, a, "POST", path, map[string]string{"url": "https://example.com/docs#section"}); code != 200 || opened != "https://example.com/docs#section" {
		t.Fatalf("%d %s %s", code, raw, opened)
	}
	for _, u := range []string{"javascript:alert(1)", "file:///tmp/a.txt", "/relative"} {
		if code, _ := call(t, a, "POST", path, map[string]string{"url": u}); code != 400 {
			t.Fatal(u, code)
		}
	}
}

func TestSessionDirectoryBrowserUsesOnlySavedRoots(t *testing.T) {
	for _, remote := range []bool{false, true} {
		t.Run(map[bool]string{false: "local", true: "remote"}[remote], func(t *testing.T) {
			a, _, c, _ := chatFixture(t)
			if remote {
				a.Execution.Remote = testWorkspaceClient(t)
			}
			os.MkdirAll(filepath.Join(c.cwd, "src"), 0700)
			os.WriteFile(filepath.Join(c.cwd, "src", "read.go"), []byte("package reference\n"), 0600)
			extra := t.TempDir()
			os.WriteFile(filepath.Join(extra, "extra.txt"), []byte("approved root"), 0600)
			a.Execution.Store.SaveSessionDirectories("session", []string{extra})
			base := "/api/sessions/session/files?"
			for _, q := range []string{"dir=src", "file=src/read.go", "path=" + url.QueryEscape(extra) + "&file=extra.txt"} {
				code, raw := call(t, a, "GET", base+q, nil)
				if code != 200 {
					t.Fatalf("%s: %d %s", q, code, raw)
				}
			}
			for _, q := range []string{"file=../outside", "file=.git/config", "path=" + url.QueryEscape(t.TempDir()) + "&dir="} {
				if code, raw := call(t, a, "GET", base+q, nil); code == 200 {
					t.Fatalf("unsafe root read %s: %s", q, raw)
				}
			}
			if code, _ := call(t, a, "GET", "/api/sessions/missing/files", nil); code == 200 {
				t.Fatal("unknown session accepted")
			}
		})
	}
}
