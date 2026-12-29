package session

import (
	"context"
	"testing"

	"github.com/nite0x/nitra/internal/acp"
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

type dispatchProbeClient struct {
	*fakeACPClient
	failure error
}

func (p *dispatchProbeClient) Call(ctx context.Context, method string, params any, out any) error {
	if p.failure != nil {
		return p.failure
	}
	return p.fakeACPClient.Call(ctx, method, params, out)
}

func TestCheckDispatchAuthACPMetadataOnly(t *testing.T) {
	probe := &dispatchProbeClient{fakeACPClient: newFakeACPClient("")}
	s := &Service{openCursor: func(context.Context, ...string) (acp.Client, acp.InitializeResult, error) {
		return probe, acp.InitializeResult{}, nil
	}}
	if err := s.CheckDispatchAuth(t.Context(), model.ProviderCursor); err != nil || len(probe.calls) != 1 || probe.calls[0] != "session/list" {
		t.Fatalf("metadata probe: %v %v", probe.calls, err)
	}
	probe = &dispatchProbeClient{fakeACPClient: newFakeACPClient(""), failure: &acp.RPCError{Code: -32000, Message: "private provider details"}}
	if err := s.CheckDispatchAuth(t.Context(), model.ProviderCursor); err == nil || err.Error() != acpLoginAdvice(model.ProviderCursor) {
		t.Fatalf("expected safe login advice, got %v", err)
	}
}
