package session

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/nite0x/nitra/internal/codex"
)

func TestComposerPreviewScopeAndExpansion(t *testing.T) {
	a := testApp(t)
	a.composerExpiry = time.Now().Add(time.Minute)
	a.methods = map[string]bool{"mcpServerStatus/list": true, "mcpServer/resource/read": true}
	reads := 0
	environment := "first"
	a.openSessions = func(context.Context) (codex.SessionClient, error) {
		return &fakeSessionClient{request: func(method string, p map[string]any) (any, error) {
			switch method {
			case "mcpServerStatus/list":
				return map[string]any{"data": []any{map[string]any{"name": "docs", "environmentId": environment, "resourceTemplates": []any{map[string]string{"name": "item", "uriTemplate": "docs://guide/{page}{?lang}"}}}}}, nil
			case "mcpServer/resource/read":
				reads++
				if p["environmentId"] != "first" || p["server"] != "docs" || p["uri"] != "docs://guide/a%2Fb?lang=zh%20CN" {
					t.Fatal(p)
				}
				return json.RawMessage(`{"contents":[{"text":"line one\r\nline two","_meta":{"secret":"hidden"}}]}`), nil
			default:
				t.Fatal(method)
				return nil, nil
			}
		}}, nil
	}
	const path = "/api/codex/composer-resources"
	code, data := call(t, a, "GET", path+"?kind=mcp", nil)
	var refs []composerReference
	if code != 200 || json.Unmarshal(data, &refs) != nil || len(refs) != 1 || refs[0].Resource == nil || reads != 0 {
		t.Fatalf("%d %s", code, data)
	}
	resource := refs[0].Resource
	if strings.Join(resource.Variables, ",") != "page,lang" {
		t.Fatal(resource)
	}
	post := func(args map[string]string, want int) {
		code, data := call(t, a, "POST", path+"/read", map[string]any{"id": resource.ID, "values": args})
		if code != want || strings.Contains(string(data), "secret") {
			t.Fatalf("%d %s", code, data)
		}
		if code == 200 && !strings.Contains(string(data), "line two") {
			t.Fatal(string(data))
		}
	}
	post(map[string]string{"extra": "x"}, 400)
	post(map[string]string{"page": "a/b", "lang": "zh CN"}, 200)
	environment = "second"
	post(nil, 409)
	delete(a.methods, "mcpServer/resource/read")
	post(nil, 409)
	if reads != 1 {
		t.Fatal(reads)
	}
}

func TestComposerPreviewBoundedContent(t *testing.T) {
	r := newMCPResource("thread", "docs", "", "docs://a", false)
	c := &fakeSessionClient{request: func(method string, p map[string]any) (any, error) {
		if p["threadId"] != "thread" || p["uri"] != "docs://a" {
			t.Fatal(p)
		}
		return map[string]any{"contents": []any{
			map[string]string{"text": strings.Repeat("界", 6000)},
			map[string]string{"blob": base64.StdEncoding.EncodeToString([]byte("<script>not an image</script>")), "mimeType": "image/png"},
			map[string]string{"blob": "iVBORw0KGgo="},
		}}, nil
	}}
	preview, err := r.read(c, r.uri)
	if err != nil || len(preview.Parts) != 3 || !preview.Truncated || !utf8.ValidString(preview.Quote) || len(*preview.Parts[0].Text) > 16<<10 || preview.Parts[1].Image != "" || !strings.HasPrefix(preview.Parts[2].Image, "data:image/png;") {
		t.Fatalf("preview err %v", err)
	}
}
