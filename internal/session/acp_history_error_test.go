package session

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/apitypes"
	"github.com/nite0x/nitra/internal/model"
)

type historyFailureClient struct {
	*fakeACPClient
	err error
}

func (c *historyFailureClient) Call(ctx context.Context, method string, params any, out any) error {
	if method == "session/load" {
		return c.err
	}
	return c.fakeACPClient.Call(ctx, method, params, out)
}

func TestACPHistoryFailuresRetainConversationAndExposeRecoveryCode(t *testing.T) {
	cases := []struct {
		name string
		err  error
		code string
	}{
		{"local deadline", fmt.Errorf("loading: %w", context.DeadlineExceeded), "history_timeout"},
		{"upstream deadline", &acp.RPCError{Code: -32603, Message: "Failed to load session: Get https://example.invalid: context deadline exceeded"}, "history_timeout"},
		{"provider lookup", &acp.RPCError{Code: -32002, Message: "Session not found: history-session"}, "history_session_unavailable"},
		{"wrapped lookup", fmt.Errorf("load: %w", &acp.RPCError{Code: -32002, Message: "Conversation not found"}), "history_session_unavailable"},
		{"login", &acp.RPCError{Code: -32000, Message: "Authentication required"}, "history_auth_required"},
		{"other missing resource", &acp.RPCError{Code: -32603, Message: "File not found"}, "history_unavailable"},
		{"disconnected", errors.New("ACP disconnected"), "history_unavailable"},
	}
	for _, provider := range []string{model.ProviderAgy, model.ProviderCursor} {
		t.Run(provider, func(t *testing.T) {
			a, q, _, _ := chatFixture(t)
			record := model.Session{ID: "history-session", Provider: provider, Name: "Retained conversation", Cwd: q.Path, Source: provider}
			if err := a.Execution.Store.SaveSession(record); err != nil {
				t.Fatal(err)
			}
			client := &historyFailureClient{fakeACPClient: newFakeACPClient(q.Path)}
			client.sessionID = record.ID
			open := func(context.Context, ...string) (acp.Client, acp.InitializeResult, error) {
				return client, acp.InitializeResult{}, nil
			}
			a.openAgy, a.openCursor = open, open
			for _, tc := range cases {
				t.Run(tc.name, func(t *testing.T) {
					client.err = tc.err
					status, raw := call(t, a, "GET", "/api/sessions/"+record.ID+"/history", nil)
					var response apitypes.APIErrorResponse
					if status != 503 || json.Unmarshal(raw, &response) != nil || response.Code != tc.code {
						t.Fatalf("%d %s", status, raw)
					}
					if response.Error == "" {
						t.Fatal("missing diagnostic details")
					}
					saved, err := a.Execution.Store.Session(record.ID)
					if err != nil || saved.Name != record.Name || saved.Provider != provider {
						t.Fatalf("lost conversation: %+v %v", saved, err)
					}
				})
			}
			client.err = nil
			if status, raw := call(t, a, "GET", "/api/sessions/"+record.ID+"/history", nil); status != 200 {
				t.Fatalf("retry failed: %d %s", status, raw)
			}
		})
	}
}
