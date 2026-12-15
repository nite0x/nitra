package session

import (
	"encoding/json"
	"testing"
	"github.com/nite0x/nitra/internal/acp"
)

func TestSupplementEchoRequiresCompleteContent(t *testing.T) {
	d := &agySupplement{input: SteerTurnInput{Text: "hello world", Images: []string{"data:image/png;base64,eA=="}}, echo: make(chan struct{})}
	g := &agyPromptGroup{delivery: d, reducer: newACPUpdateReducer()}
	observe := func(content string) {
		g.observe(acp.SessionUpdate{SessionUpdate: "user_message_chunk", Content: json.RawMessage(content)})
	}
	observe(`{"type":"text","text":"hello "}`)
	observe(`{"type":"text","text":"world"}`)
	select {
	case <-d.echo:
		t.Fatal("confirmed without attachment")
	default:
	}
	observe(`{"type":"image","mimeType":"image/png","data":"eA=="}`)
	select {
	case <-d.echo:
	default:
		t.Fatal("complete echo not confirmed")
	}
	observe(`{"type":"text","text":"hello world"}`)
	if len(g.reducer.entries()) != 1 {
		t.Fatal("duplicate echo")
	}
}
