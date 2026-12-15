package session

import (
	"context"
	"errors"
	"net"
	"strings"

	"github.com/nite0x/nitra/internal/acp"
)

// Provider lookup failures do not mean the saved Nitra conversation is missing.
// Keep HTTP 503 so readers retain the conversation and can retry or import it
// through the provider's native UI (for example, Antigravity's Other tab).
func acpHistoryErrorCode(err error) string {
	if acp.IsAuthRequired(err) {
		return "history_auth_required"
	}
	if acpTimedOut(err) {
		return "history_timeout"
	}
	message := strings.ToLower(err.Error())
	var rpc *acp.RPCError
	if errors.As(err, &rpc) && (strings.Contains(message, "session not found") || strings.Contains(message, "conversation not found")) {
		return "history_session_unavailable"
	}
	return "history_unavailable"
}

// ACP implementations may report a remote deadline in the JSON-RPC message.
func acpTimedOut(err error) bool {
	if err == nil {
		return false
	}
	message := strings.ToLower(err.Error())
	var timeout net.Error
	return errors.Is(err, context.DeadlineExceeded) || errors.As(err, &timeout) && timeout.Timeout() ||
		strings.Contains(message, "context deadline exceeded") || strings.Contains(message, "timed out") || strings.Contains(message, "i/o timeout")
}
