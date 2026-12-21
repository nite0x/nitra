package assistant

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/model"
)

func TestBotAccessOneSendOnly(t *testing.T) {
	ctx := t.Context()
	svc := newTestService(t)
	p := AccessPolicy{Once: []string{"local/demo"}}
	if err := svc.SetAccess(ctx, p); err != nil {
		t.Fatal(err)
	}
	engine := model.ProviderAgy
	if _, err := svc.UpdateProfile(ctx, ProfileUpdate{Provider: &engine}); err != nil {
		t.Fatal(err)
	}
	svc.openAgy = func(context.Context, ...string) (acp.Client, acp.InitializeResult, error) {
		return &fakeACPClient{events: make(chan acp.Message, 2), replyText: "ok"}, acp.InitializeResult{}, nil
	}
	if _, _, err := svc.SendRequest(ctx, "", false, "bad"); err == nil {
		t.Fatal("expected invalid request")
	}
	item, _, err := svc.SendRequest(ctx, "check", false, "good")
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []int64{0, item.ID, item.ID + 1} {
		p, err := svc.Access(WithSource(ctx, id))
		if err != nil || len(p.Once) != 0 || p.Allows("local", "demo") != (id == item.ID) {
			t.Fatal(id, p, err)
		}
	}
}

func TestBotAccessReservedMemoryIsPrivate(t *testing.T) {
	s := newTestService(t)
	ctx := t.Context()
	mem, _, err := s.UpsertMemory(ctx, MemoryUpsertInput{TopicKey: "bot-project/secret", Title: "private", Content: "value"})
	if err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{KindUserMessage, KindAssistantReply} {
		item, err := s.AppendTimeline(ctx, "seg", kind, "记住这个", TimelinePayload{})
		if err != nil {
			t.Fatal(err)
		}
		if kind != KindAssistantReply {
			continue
		}
		token, revoke := s.issueGrant(ctx, item.ID)
		defer revoke()
		for _, req := range []ToolRequest{
			{Tool: "personal_memory_upsert", Input: json.RawMessage(`{"topic_key":" BOT-PROJECT/secret","title":"a","content":"b"}`)},
			{Tool: "personal_memory_upsert", Input: json.RawMessage(fmt.Sprintf(`{"id":%d,"title":"a","content":"b"}`, mem.ID))},
			{Tool: "personal_memory_delete", Input: json.RawMessage(fmt.Sprintf(`{"id":%d}`, mem.ID))},
		} {
			if _, status, err := s.ExecuteTool(ctx, token, req); status != 403 || err == nil {
				t.Fatal(req.Tool, status, err)
			}
		}
	}
}
