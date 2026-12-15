package session

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/codex"
)

type commandClient struct {
	*fakeLiveClient
	method     string
	parameters map[string]any
}

func (c *commandClient) Call(ctx context.Context, method string, params, out any) error {
	switch method {
	case "thread/compact/start", "review/start", "thread/goal/set", "thread/goal/get", "thread/goal/clear":
		c.method = method
		c.parameters = params.(map[string]any)
		switch method {
		case "review/start":
			return json.Unmarshal([]byte(`{"turn":{"id":"review-id"}}`), out)
		case "thread/compact/start":
			c.event("turn/started", map[string]any{"threadId": "other", "turn": map[string]string{"id": "foreign"}})
			c.event("turn/started", map[string]any{"turn": map[string]string{"id": "compact-id"}})
		case "thread/goal/clear":
			return json.Unmarshal([]byte(`{"cleared":true}`), out)
		case "thread/goal/set":
			if c.parameters["status"] == "active" {
				c.event("turn/started", map[string]any{"turn": map[string]string{"id": "goal-id"}})
				return json.Unmarshal([]byte(`{"goal":{"objective":"test","status":"active"}}`), out)
			}
			return json.Unmarshal([]byte(`{"goal":{"objective":"test","status":"paused"}}`), out)
		}
		return nil
	default:
		return c.fakeLiveClient.Call(ctx, method, params, out)
	}
}

func TestComposerNativeRPC(t *testing.T) {
	for _, tc := range []struct{ name, arg, method, turn string }{
		{"review", "", "review/start", "review-id"}, {"review", "validate tests", "review/start", "review-id"},
		{"compact", "", "thread/compact/start", "compact-id"},
		{"goal", "", "thread/goal/get", ""}, {"goal", "test", "thread/goal/set", "goal-id"}, {"goal", "pause", "thread/goal/set", ""}, {"goal", "resume", "thread/goal/set", "goal-id"}, {"goal", "clear", "thread/goal/clear", ""},
	} {
		t.Run(tc.name+"_"+tc.arg, func(t *testing.T) {
			a, _, base, endpoint := chatFixture(t)
			client := &commandClient{fakeLiveClient: base}
			a.openLive = func(context.Context) (codex.LiveClient, error) { return client, nil }
			a.methods = map[string]bool{tc.method: true}
			a.composerExpiry = time.Now().Add(time.Minute)
			input := map[string]string{"text": "/" + tc.name + " " + tc.arg, "native_command": tc.name, "request_id": "action"}
			if code, raw := call(t, a, "POST", endpoint, input); code != 202 {
				t.Fatalf("%d %s", code, raw)
			}
			state := awaitChat(t, a, func(s ChatState) bool { return !s.Busy || s.Status == "running" })
			if state.Error != "" || state.TurnID != tc.turn || client.method != tc.method || client.parameters["threadId"] != "session" || client.startParams != nil {
				t.Fatalf("%+v %s %v", state, client.method, client.parameters)
			}
			if tc.name == "review" {
				target := client.parameters["target"].(map[string]any)
				if tc.arg == "" && target["type"] != "uncommittedChanges" || tc.arg != "" && target["instructions"] != tc.arg {
					t.Fatal(target)
				}
			}
			if tc.name == "goal" && tc.arg != "" && client.parameters["origin"] != "user" {
				t.Fatal(client.parameters)
			}
			if tc.turn != "" {
				id := tc.turn
				if tc.name == "goal" {
					client.event("turn/completed", map[string]any{"turn": map[string]string{"id": id, "status": "completed"}})
					id = "next"
					client.event("turn/started", map[string]any{"turn": map[string]string{"id": id}})
					client.event("thread/goal/updated", map[string]any{"goal": map[string]string{"status": "complete", "objective": "test"}})
				}
				client.event("turn/completed", map[string]any{"turn": map[string]string{"id": id, "status": "completed"}})
				state = awaitChat(t, a, func(s ChatState) bool { return !s.Busy })
				if state.TurnID != id {
					t.Fatal(state)
				}
			}
			if state.Status != "completed" || tc.name == "goal" && state.Notice == "" {
				t.Fatal(state)
			}
		})
	}
}

func TestComposerNativeUnsupported(t *testing.T) {
	a, _, _, endpoint := chatFixture(t)
	a.methods = map[string]bool{"review/start": true}
	a.composerExpiry = time.Now().Add(time.Minute)
	for _, text := range []string{"/compact", "/review"} {
		code, _ := call(t, a, "POST", endpoint, map[string]string{"text": text, "native_command": "compact", "request_id": "action"})
		if code < 400 || a.ChatFor("session") != nil {
			t.Fatalf("invalid action accepted: %d", code)
		}
	}
}

func TestComposerResourceInventory(t *testing.T) {
	pages := 0
	c := &fakeSessionClient{request: func(method string, p map[string]any) (any, error) {
		if method == "plugin/installed" {
			return json.RawMessage(`{"marketplaces":[{"name":"market","plugins":[{"id":"a@market","name":"A","enabled":true,"installed":true},{"id":"b","name":"B","installed":true,"enabled":false}]}]}`), nil
		}
		if method != "mcpServerStatus/list" || p["threadId"] != "test" {
			t.Fatal(method, p)
		}
		pages++
		if p["cursor"] == "next" {
			return json.RawMessage(`{"data":[{"name":"beta","resourceTemplates":[{"name":"sample","uriTemplate":"docs://host/{id}"}]}]}`), nil
		}
		return json.RawMessage(`{"data":[{"name":"alpha","runtimeStatus":"connected","httpUrl":"hidden","resources":[{"name":"note","uri":"docs://example/note"},{"name":"bad","uri":"https://key:secret@host/" }]},{"name":"off","runtimeStatus":"disabled","resources":[{"name":"no","uri":"hidden"}]}],"nextCursor":"next"}`), nil
	}}
	plugins, err := pluginReferences(c, map[string]bool{"plugin/installed": true}, nil)
	if err != nil || len(plugins) != 1 || plugins[0].Text != "[@A](plugin://a@market)" {
		t.Fatal(plugins, err)
	}
	refs, err := mcpReferences(c, "test")
	raw, _ := json.Marshal(refs)
	if err != nil || len(refs) != 2 || pages != 2 || strings.Contains(string(raw), "secret") || strings.Contains(string(raw), "hidden") {
		t.Fatal(refs, err)
	}
}

func TestComposerNativeCapabilitiesFollowSchema(t *testing.T) {
	methods := map[string]bool{"review/start": true, "thread/goal/set": true, "mcpServerStatus/list": true}
	catalog := codexComposer(methods, nil)
	commands := catalog["native"].([]nativeCommand)
	if len(commands) != 1 || commands[0].Name != "review" || catalog["plugins"] != false || catalog["mcp"] != true {
		t.Fatal(catalog)
	}
}

func TestComposerMCPFallbackStaysOnConnection(t *testing.T) {
	calls := 0
	c := &fakeSessionClient{request: func(method string, p map[string]any) (any, error) {
		calls++
		if method != "mcpServerStatus/list" {
			t.Fatal(method)
		}
		if calls == 1 {
			if p["threadId"] != "saved" {
				t.Fatal(p)
			}
			return nil, fmt.Errorf("thread not found: saved")
		}
		if p["threadId"] != nil {
			t.Fatal(p)
		}
		return json.RawMessage(`{"data":[{"name":"local","resources":[{"name":"note","uri":"docs://note"}]}]}`), nil
	}}
	refs, err := mcpReferences(c, "saved")
	if err != nil || calls != 2 || len(refs) != 1 {
		t.Fatal(refs, err)
	}
}
