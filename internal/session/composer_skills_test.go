package session

import (
	"context"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/codex"
)

func TestComposerSkillsScope(t *testing.T) {
	a := testApp(t)
	p := register(t, a, "Repo", repo(t, "repo", "master"))
	tree := newTestDirectory(t, a, p, "skills")
	calls := 0
	a.openSessions = func(context.Context) (codex.SessionClient, error) {
		return &fakeSessionClient{request: func(method string, params map[string]any) (any, error) {
			calls++
			if method != "skills/list" || !reflect.DeepEqual(params["cwds"], []string{tree.Path}) {
				t.Fatalf("unexpected lookup: %s %v", method, params)
			}
			return map[string]any{"data": []any{map[string]any{"skills": []composerSkill{{Name: "active", Enabled: true}, {Name: "disabled"}}}}}, nil
		}}, nil
	}
	endpoint := "/api/codex/composer-skills?project=" + url.QueryEscape(tree.ProjectID) + "&path="
	code, raw := call(t, a, "GET", endpoint+url.QueryEscape(tree.Path), nil)
	if code != 200 || !strings.Contains(string(raw), "active") || strings.Contains(string(raw), "disabled") {
		t.Fatalf("%d %s", code, raw)
	}
	code, _ = call(t, a, "GET", endpoint+url.QueryEscape(t.TempDir()), nil)
	if code != 409 || calls != 1 {
		t.Fatalf("unexpected scope access: %d %d", code, calls)
	}
}

func TestComposerCommandsCanBeWithdrawn(t *testing.T) {
	run := &ChatRun{}
	update := acp.SessionUpdate{SessionUpdate: "available_commands_update", AvailableCommands: []acp.Command{{Name: "custom"}}}
	run.observeCommands(update)
	first := run.snapshot()
	update.AvailableCommands = nil
	run.observeCommands(update)
	second := run.snapshot()
	if first.Commands == nil || (*first.Commands)[0].Name != "custom" || second.Commands == nil || len(*second.Commands) != 0 {
		t.Fatal("command list replacement failed")
	}
}
