package session

import (
	"context"
	"errors"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/model"
)

// CheckDispatchAuth checks the chosen provider only after authorization.
// Reuse the diagnostics RPCs without creating a session, refreshing tokens,
// prompting for login, or passing the request or project to the adapter.
func (s *Service) CheckDispatchAuth(ctx context.Context, provider string) error {
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	unavailable := errors.New("无法验证 Agent 登录状态，请检查连接及登录配置")
	switch {
	case provider == model.ProviderCodex:
		client, err := s.openSessions(ctx)
		if err != nil {
			return unavailable
		}
		defer client.Close()
		var account struct {
			Account      *struct{ Type string } `json:"account"`
			RequiresAuth *bool                  `json:"requiresOpenaiAuth"`
		}
		if client.Call("account/read", map[string]any{"refreshToken": false}, &account) != nil {
			return unavailable
		}
		if account.Account != nil && account.Account.Type != "" || account.RequiresAuth != nil && !*account.RequiresAuth {
			return nil
		}
		return errors.New("未检测到有效登录信息，请检查 codex login status")
	case model.IsACPProvider(provider):
		client, _, err := s.openACP(ctx, provider)
		if err != nil {
			return unavailable
		}
		defer client.Close()
		if err := client.Call(ctx, "session/list", map[string]any{}, &acp.SessionListResult{}); err != nil {
			if acp.IsAuthRequired(err) {
				return errors.New(acpLoginAdvice(provider))
			}
			return unavailable
		}
		return nil
	default:
		return unavailable
	}
}
