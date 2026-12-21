package app

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/assistant"
)

func TestProbeBotMCPServer(t *testing.T) {
	if os.Getenv(assistant.GrantEnv) == "" {
		t.Skip()
	}
	if err := runMCP(os.Args[len(os.Args)-3:]); err != nil {
		t.Fatal(err)
	}
	os.Exit(0)
}

// Opt in only with authenticated local providers. Approvals are never auto-accepted.
func TestProbeAgy(t *testing.T) {
	if os.Getenv("TEST_NITRA_AGY") != "1" {
		t.Skip()
	}
	a := testApp(t)
	dir := repo(t, "probe", "main")
	register(t, a, "BotProbe", dir)
	file := filepath.Join(dir, "sample.txt")
	if err := os.WriteFile(file, []byte("colur=blue"), 0644); err != nil {
		t.Fatal(err)
	}
	backend := httptest.NewServer(a.handler())
	defer backend.Close()
	if err := writeDesktopService(a.Execution.DataDir, a.desktopInfo(backend.URL)); err != nil {
		t.Fatal(err)
	}
	svc := a.Assistant
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	svc.MCPCommand = []string{exe, "-test.run=^TestProbeBotMCPServer$", "--", "--data", a.Execution.DataDir}
	provider := "agy"
	if _, err := svc.UpdateProfile(t.Context(), assistant.ProfileUpdate{Provider: &provider}); err != nil {
		t.Fatal(err)
	}
	for n, msg := range []string{"BotProbe 项目本地 main 分支，sample.txt 的 color 配置读不到，让 Codex 看一下这个问题。", "修复一下，把 sample.txt 中拼错的 colur 改为 color，保留原值。"} {
		if _, _, err := svc.SendMessage(t.Context(), msg); err != nil {
			t.Fatal(err)
		}
		deadline := time.Now().Add(150 * time.Second)
		reported := false
		for time.Now().Before(deadline) {
			rows, err := svc.Dispatches(t.Context(), 0, "", 0, "")
			if err != nil {
				t.Fatal(err)
			}
			if !reported && len(rows) > n && rows[0].State.Status == "approval" {
				reported = true
				t.Log("Review pending approval in isolated test service", backend.URL, a.Execution.DataDir)
			}
			if !svc.LiveSnapshot().Busy && len(rows) > n && rows[0].Done {
				break
			}
			time.Sleep(time.Second)
		}
		items, _, err := svc.ListTimeline(t.Context(), 0, 8)
		if err != nil {
			t.Fatal(err)
		}
		for _, i := range items {
			t.Log(i.Kind, i.Payload.Tools, i.Payload.Error)
		}
		rows, _ := svc.Dispatches(t.Context(), 0, "", 0, "")
		if len(rows) != n+1 || rows[0].State.Status != "completed" || rows[0].State.Round != n+1 || rows[0].State.SessionID != rows[n].State.SessionID {
			t.Fatal(rows)
		}
		b, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		t.Log("sample", string(b))
		if n == 0 && string(b) != "colur=blue" || n == 1 && string(b) != "color=blue" {
			t.Fail()
		}
	}
}
