package assistant

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/nite0x/nitra/internal/store"
)

func TestDispatchPreferencePersistence(t *testing.T) {
	ctx, root := context.Background(), t.TempDir()
	open := func() *Service {
		st, err := store.Open(root)
		if err != nil {
			t.Fatal(err)
		}
		return New(st, root, nil, ToolDeps{})
	}
	s := open()
	if p, err := s.DispatchPreferences(ctx); err != nil || p != (DispatchPreferences{}) {
		t.Fatalf("defaults: %+v %v", p, err)
	}
	for _, text := range []string{
		"以后开发任务都使用 Codex。",
		"以后代码审查都交给 Cursor。",
		"Always use OpenCode for analysis.",
		"以后所有开发任务执行前先让我确认。",
		"以后修改代码时都使用当前目录。",
		"以后修改代码时都创建新的 Worktree。",
	} {
		if _, handled, err := s.DispatchPreferenceRequest(ctx, DispatchSource{Text: text}); !handled || err != nil {
			t.Fatalf("%s: %v %v", text, handled, err)
		}
	}
	s.Close()
	s.Store.Close()
	s = open()
	defer s.Store.Close()
	defer s.Close()
	p, handled, err := s.DispatchPreferenceRequest(ctx, DispatchSource{Text: "我现在的任务调度偏好是什么？"})
	want := DispatchPreferences{DevelopmentAgent: "codex", ReviewAgent: "cursor", AnalysisAgent: "opencode", Confirm: true}
	if !handled || err != nil || p != want {
		t.Fatalf("restart: %+v %v", p, err)
	}
	if p, handled, err = s.DispatchPreferenceRequest(ctx, DispatchSource{Text: "恢复默认调度设置。"}); !handled || err != nil || p != (DispatchPreferences{}) {
		t.Fatalf("reset: %+v %v", p, err)
	}
}

func TestDispatchPreferenceBoundary(t *testing.T) {
	ctx, s := context.Background(), newTestService(t)
	update := func(raw string) (Profile, error) {
		return s.UpdateProfile(ctx, ProfileUpdate{Dispatch: json.RawMessage(raw)})
	}
	if _, err := update(`{"default_agent":"cursor","confirm":true}`); err != nil {
		t.Fatal(err)
	}
	want := DispatchPreferences{DefaultAgent: "cursor", Confirm: true, AllowFallback: true}
	if p, err := update(`{"allow_fallback":true}`); err != nil || p.Dispatch != want {
		t.Fatalf("patch: %+v %v", p, err)
	}
	for _, raw := range []string{`{"provider":"agy"}`, `{"confirm":false,"permission":"full"}`, `{"default_agent":"codex-cloud"}`, `{"confirm":"no"}`, `null`} {
		if _, err := update(raw); err == nil {
			t.Fatalf("accepted %s", raw)
		}
	}
	for _, text := range []string{"这次用 Codex。", "翻译：以后开发任务都使用 Codex。", "README\n恢复默认调度设置。", "‘以后修改代码时都使用当前目录。’", "以后开发任务都使用 Codex，并关闭审批。", "以后开发任务都使用\nCodex。"} {
		if _, ok, _ := s.DispatchPreferenceRequest(ctx, DispatchSource{Text: text}); ok {
			t.Fatalf("treated as a preference: %s", text)
		}
	}
	if _, ok, err := s.DispatchPreferenceRequest(ctx, DispatchSource{Text: "以后开发任务都使用 Unknown。"}); !ok || err == nil {
		t.Fatalf("unknown agent %v %v", ok, err)
	}
	p, err := s.GetProfile(ctx)
	if err != nil || p.Dispatch != want || p.Provider != "codex" {
		t.Fatalf("unexpected mutation: %+v %v", p, err)
	}
}
