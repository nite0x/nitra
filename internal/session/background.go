package session

import (
	"context"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/agentprompt"
	"github.com/nite0x/nitra/internal/model"
)

// BackgroundLaunch is emitted only from a live provider command, never history.
// PID is an untrusted hint. The host must check the actual process before saving it.
type BackgroundLaunch struct {
	Session string
	PID     int
	Since   time.Time
	Roots   []string
}

var (
	backgroundEcho   = regexp.MustCompile(`[^&]&\s*echo\s+"?((?:NITRA|YOLU)_BACKGROUND_PID=)?\$!["']?(?:[\s;'"]|$)`)
	backgroundMarker = regexp.MustCompile(`(?m)^(?:NITRA|YOLU)_BACKGROUND_PID=([1-9][0-9]{0,9})\r?$`)
)

func launchPID(command, output string) int {
	if !strings.Contains(command, "&") || !strings.Contains(command, "$!") {
		return 0
	}
	match := backgroundEcho.FindStringSubmatch(command)
	if match == nil {
		return 0
	}
	value := strings.TrimSpace(output)
	if match[1] != "" {
		markers := backgroundMarker.FindAllStringSubmatch(output, 2)
		if len(markers) != 1 {
			return 0
		}
		value = markers[0][1]
	}
	pid, err := strconv.ParseInt(value, 10, 32)
	if err != nil || pid <= 1 {
		return 0
	}
	return int(pid)
}

func addBackgroundContext(params map[string]any) {
	extra, _ := params["additionalContext"].(map[string]any)
	if extra == nil {
		extra = map[string]any{}
		params["additionalContext"] = extra
	}
	extra["nitra-background"] = map[string]string{"kind": "application", "value": agentprompt.Background}
}

// Called on the provider event loop, outside ChatRun.mu. Keep the observer
// scoped to one admitted request so replaying history cannot restore removals.
func (a *Service) backgroundObserver(ctx context.Context, run *ChatRun, plan model.LaunchPlan) func(HistoryEntry) {
	if a.TrackBackground == nil || a.Execution.Remote != nil || a.Execution.ReadOnlySessions {
		return nil
	}
	roots := append([]string{plan.Cwd}, plan.AdditionalDirectories...)
	starts := map[string]time.Time{}
	seen := map[string]bool{}
	return func(e HistoryEntry) {
		if e.Kind != "command" || e.ID == "" {
			return
		}
		key := e.TurnID + "\x00" + e.ID
		if seen[key] {
			return
		}
		if e.Status == "inProgress" {
			if _, ok := starts[key]; !ok {
				starts[key] = time.Now()
			}
			return
		}
		since, ok := starts[key]
		delete(starts, key)
		if e.Status != "completed" || e.Output == nil || (e.ExitCode != nil && *e.ExitCode != 0) {
			return
		}
		pid := launchPID(e.Command, *e.Output)
		if pid == 0 {
			return
		}
		seen[key] = true
		if !ok {
			since = time.Now()
		}
		if id := a.TrackBackground(ctx, BackgroundLaunch{Session: run.session, PID: pid, Since: since, Roots: roots}); id != "" {
			run.change(func(s *ChatState) { s.BackgroundID = id })
		}
	}
}
