//go:build darwin || linux

package app

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"testing"
	"time"
	"github.com/nite0x/nitra/internal/session"
)

func TestBackgroundTracking(t *testing.T) {
	a := testApp(t)
	for _, id := range []string{"one", "two"} {
		if _, err := a.Execution.Store.DB.Exec("INSERT INTO sessions(id,name,cwd,created_at,updated_at,source) VALUES(?, 'Test', ?,1,1,'test')", id, t.TempDir()); err != nil {
			t.Fatal(err)
		}
	}
	log := t.TempDir() + "/batch.log"
	f, err := os.Create(log)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	cmd := exec.Command("/bin/sleep", "90")
	cmd.Stdout = f
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	pid := cmd.Process.Pid
	handler := a.handler()
	req := func(method, path, body string, status int) string {
		t.Helper()
		r := httptest.NewRequest(method, "http://localhost:4317/api/sessions/"+path, strings.NewReader(body))
		r.Header.Set("X-CSRF-Token", a.token)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	input := fmt.Sprintf(`{"pid":%d,"title":"Batch"}`, pid)
	var created struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal([]byte(req("POST", "one/background", input, 201)), &created); err != nil {
		t.Fatal(err)
	}
	req("POST", "one/background", input, 409)
	req("DELETE", "two/background/"+created.ID, "", 200)
	if strings.Contains(req("GET", "two/background", "", 200), "Batch") {
		t.Fatal("cross-session leak")
	}
	f.WriteString(strings.Repeat("a", 40000) + "finished")
	tail := func() string { return req("GET", "one/background?tail="+created.ID, "", 200) }
	if s := tail(); !strings.Contains(s, "finished") || !strings.Contains(s, "running") || len(s) > 36000 {
		t.Fatal("missing or unbounded log", s[:min(len(s), 350)])
	}
	if err := os.Rename(log, log+".old"); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(log, []byte("replacement"), 0600)
	if s := tail(); !strings.Contains(s, "log_unavailable") || strings.Contains(s, "replacement") {
		t.Fatal(s)
	}
	if _, err := a.Execution.Store.DB.Exec("UPDATE background_tracks SET started=started-1"); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(tail(), "exited") {
		t.Fatal("PID reuse")
	}
	req("DELETE", "one/background/"+created.ID, "", 200)
	if strings.Contains(tail(), "Batch") {
		t.Fatal("still tracked")
	}
	if err := cmd.Process.Signal(os.Signal(syscall.Signal(0))); err != nil {
		t.Fatal(err)
	}
}

func TestAgentBackgroundScope(t *testing.T) {
	a := testApp(t)
	cwd := t.TempDir()
	if _, err := a.Execution.Store.DB.Exec("INSERT INTO sessions(id,name,cwd,created_at,updated_at,source) VALUES('agent','Test',?,1,1,'test')", cwd); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("/bin/sleep", "60")
	cmd.Dir = cwd
	since := time.Now()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	launch := session.BackgroundLaunch{PID: cmd.Process.Pid, Session: "agent", Since: since, Roots: []string{t.TempDir()}}
	if a.trackAgentBackground(t.Context(), launch) != "" {
		t.Fatal("accepted unrelated directory")
	}
	launch.Roots = []string{cwd}
	launch.Since = since.Add(time.Minute)
	if a.trackAgentBackground(t.Context(), launch) != "" {
		t.Fatal("accepted earlier process")
	}
	launch.Since = since
	if a.trackAgentBackground(t.Context(), launch) == "" {
		t.Fatal("missing registration")
	}
	if a.trackAgentBackground(t.Context(), launch) != "" {
		t.Fatal("duplicate registration")
	}
}
