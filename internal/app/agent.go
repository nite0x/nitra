package app

import (
	"io"

	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/session"
)

func runExecutionAgent(input io.Reader, output io.Writer) error {
	return execution.RunAgent(input, output, execution.AgentHooks{WatchHistory: session.WatchCodexHistoryRaw, TerminalConflict: session.TerminalSessionConflict})
}
