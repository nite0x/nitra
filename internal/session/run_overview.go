package session

import (
	"context"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/model"
)

type RunChild struct {
	ID     string `json:"id"`
	Path   string `json:"path,omitempty"`
	Model  string `json:"model,omitempty"`
	Status string `json:"status"`
}

func (run *ChatRun) observeChildren(item codexHistoryItem) {
	if run.children == nil {
		run.children = make(map[string]RunChild)
	}
	add := func(id, status string) {
		if id == "" || id == run.session {
			return
		}
		child := run.children[id]
		child.ID = id
		if status != "" {
			child.Status = status
		}
		if child.Status == "" {
			child.Status = "unknown"
		}
		if item.AgentPath != "" {
			child.Path = item.AgentPath
		}
		if item.AgentModel != "" {
			child.Model = item.AgentModel
		}
		run.children[id] = child
	}
	if item.Type == "subAgentActivity" {
		status := item.AgentKind
		if status == "started" || status == "interacted" {
			status = "running"
		}
		add(item.AgentThreadID, status)
		return
	}
	for _, id := range item.ReceiverIDs {
		add(id, "")
	}
	for id, st := range item.AgentStates {
		add(id, st.Status)
	}
}

type RunStep struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"`
	Label    string `json:"label"`
	Status   string `json:"status"`
	Duration *int64 `json:"duration,omitempty"`
}

type RunOverview struct {
	ID        string              `json:"id"`
	Session   string              `json:"session"`
	Cwd       string              `json:"cwd"`
	Provider  string              `json:"provider"`
	Title     string              `json:"title"`
	Status    string              `json:"status"`
	Started   int64               `json:"started"`
	Pulse     []int64             `json:"pulse,omitempty"`
	Attention []string            `json:"attention,omitempty"`
	Steps     []RunStep           `json:"steps,omitempty"`
	Children  []RunChild          `json:"children,omitempty"`
	Files     []HistoryFileChange `json:"files,omitempty"`
	Commands  int                 `json:"commands"`
	Failures  int                 `json:"failures"`
	Output    string              `json:"output,omitempty"`
}

// Copy live state without opening provider sessions. Only the selected run
// includes output. Never publish private messages, arguments or approval payloads.
func (a *Service) RunOverviews(ctx context.Context, tail string) []RunOverview {
	a.chatMu.Lock()
	a.pruneCompletedLocked(time.Now())
	runs := make([]*ChatRun, 0, len(a.chats))
	for _, r := range a.chats {
		runs = append(runs, r)
	}
	a.chatMu.Unlock()
	out := []RunOverview{}
	for _, r := range runs {
		r.mu.Lock()
		state := r.snapshotLocked()
		row := RunOverview{ID: state.ID, Session: r.session, Cwd: r.cwd, Provider: model.NormalizeProvider(r.provider), Title: state.SessionName, Status: state.Status, Started: r.admittedAt, Pulse: append([]int64(nil), r.activityTimes...)}
		for _, child := range r.children {
			row.Children = append(row.Children, child)
		}
		r.mu.Unlock()
		if row.Provider == model.ProviderCodexCloud {
			continue
		}
		sort.Slice(row.Children, func(i, j int) bool { return row.Children[i].ID < row.Children[j].ID })
		for _, approval := range state.Approvals {
			row.Attention = append(row.Attention, approval.Title)
		}
		if err := a.decorateAsyncQuestions(ctx, row.Session, state.Entries); err == nil {
			for i := len(state.Entries) - 1; i >= 0; i-- {
				e := state.Entries[i]
				if e.Kind == "user" {
					break
				}
				if e.Delivery == "async" && len(e.Questions) > 0 && e.QuestionStatus != "accepted" && e.QuestionStatus != "skipped" {
					row.Attention = append(row.Attention, e.Questions[0].Header)
				}
			}
		}
		files := map[string]HistoryFileChange{}
		for _, e := range state.Entries {
			step := RunStep{ID: e.TurnID + "|" + e.ID, Kind: e.Kind, Status: e.Status, Duration: e.DurationMs}
			switch e.Kind {
			case "command":
				row.Commands++
				if e.ExitCode != nil && *e.ExitCode != 0 || e.Status == "failed" {
					row.Failures++
					step.Status = "failed"
				}
				if fields := strings.Fields(e.Command); len(fields) > 0 {
					step.Label = filepath.Base(fields[0])
				}
				if tail == row.Session && tail != "" && e.Output != nil {
					text := *e.Output
					text = text[max(0, len(text)-(32<<10)):]
					text = row.Output + "\n" + text
					row.Output = text[max(0, len(text)-(32<<10)):]
				}
			case "activity":
				step.Label = e.Tool
			case "change":
				for _, f := range e.FileChanges {
					if e.Status == "failed" || f.Path == "" {
						continue
					}
					sum := files[f.Path]
					sum.Path = f.Path
					sum.Additions += f.Additions
					sum.Deletions += f.Deletions
					files[f.Path] = sum
				}
			default:
				continue
			}
			row.Steps = append(row.Steps, step)
		}
		if len(row.Steps) > 100 {
			row.Steps = row.Steps[len(row.Steps)-100:]
		}
		for _, file := range files {
			row.Files = append(row.Files, file)
		}
		sort.Slice(row.Files, func(i, j int) bool { return row.Files[i].Path < row.Files[j].Path })
		out = append(out, row)
	}
	return out
}
