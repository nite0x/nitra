package session

import (
	"context"
	"testing"

	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/model"
)

func TestCheckDispatchAuth(t *testing.T) {
	for _, tc := range []struct {
		response map[string]any
		allowed  bool
	}{
		{map[string]any{"requiresOpenaiAuth": true}, false},
		{map[string]any{}, false},
		{map[string]any{"requiresOpenaiAuth": false}, true},
		{map[string]any{"account": map[string]string{"type": "chatgpt"}}, true},
	} {
		s := &Service{openSessions: func(context.Context) (codex.SessionClient, error) {
			return &fakeSessionClient{request: func(method string, params map[string]any) (any, error) {
				if method != "account/read" || params["refreshToken"] != false || len(params) != 1 {
					t.Fatalf("unexpected probe %s %v", method, params)
				}
				return tc.response, nil
			}}, nil
		}}
		if err := s.CheckDispatchAuth(t.Context(), model.ProviderCodex); (err == nil) != tc.allowed {
			t.Fatalf("response %v, err %v", tc.response, err)
		}
	}
}
