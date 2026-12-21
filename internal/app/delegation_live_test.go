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
	a, file, backend := liveProbe(t)
	svc := a.Assistant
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

func liveProbe(t *testing.T) (*App, string, *httptest.Server) {
	a := testApp(t)
	dir := repo(t, "probe", "main")
	register(t, a, "BotProbe", dir)
	file := filepath.Join(dir, "sample.txt")
	if err := os.WriteFile(file, []byte("colur=blue"), 0644); err != nil {
		t.Fatal(err)
	}
	backend := httptest.NewServer(a.handler())
	t.Cleanup(backend.Close)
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

	return a, file, backend
}

// Exercise the private MCP server, the real Bot and separate Codex sessions.
func TestProbePlan(t *testing.T) {
	if os.Getenv("TEST_NITRA_PLAN") != "1" {
		t.Skip()
	}
	a, file, _ := liveProbe(t)
	if err := os.WriteFile(filepath.Join(filepath.Dir(file), "test.sh"), []byte("set -eu\ngrep -Fx color=blue sample.txt\n"), 0600); err != nil {
		t.Fatal(err)
	}
	// Establish a tracked, clean fixture so an independent reviewer can compare
	// the actual one-line diff against HEAD.
	testGit(t, filepath.Dir(file), "add", "sample.txt", "test.sh")
	testGit(t, filepath.Dir(file), "commit", "-m", "Seed disposable verification fixture")
	_, _, err := a.Assistant.SendMessage(t.Context(), "BotProbe 项目本地 main 分支，请让 Codex 修复 sample.txt 中拼错的 colur 为 color，保留原值，再让 Codex 运行 sh test.sh 验证，最后让 Codex 独立只读审查。请通过 agent_plan 提交三个串行步骤。")
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Minute)
	for time.Now().Before(deadline) {
		time.Sleep(time.Second)
		groups, err := a.delegations.groupViews(t.Context(), 0)
		if err != nil {
			t.Fatal(err)
		}
		if len(groups) == 0 {
			if !a.Assistant.LiveSnapshot().Busy {
				t.Fatal("Bot ended without creating the requested plan")
			}
			continue
		}
		g := groups[0]
		if g.Status == "running" {
			continue
		}
		for _, v := range readGroup(t, a.delegations).Steps {
			t.Log(v.Stage, v.Agent, v.Status, v.Error)
			if v.Dispatch != nil {
				t.Log(v.Dispatch.Verification, v.Dispatch.Evidence, v.Dispatch.Summary)
			}
		}
		if len(g.Steps) != 3 || g.Status != "completed" {
			t.Fatal(g.Summary)
		}
		if b, err := os.ReadFile(file); err != nil || string(b) != "color=blue" {
			t.Fatal(string(b), err)
		}
		return
	}
	t.Fatal("timed out waiting for plan")
}
