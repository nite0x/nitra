package session

import (
	"path"
	"slices"
	"strconv"
	"strings"

	"github.com/nite0x/nitra/internal/model"
)

// Resolve replays by provider identity in first-received order. A missing ID
// gets a distinct source ordinal, never a hash of mutable content or a command.
func executionEntries(entries []HistoryEntry) []HistoryEntry {
	positions := make(map[[3]string]int, len(entries))
	out := make([]HistoryEntry, 0, len(entries))
	for i, e := range entries {
		if e.ID == "" {
			e.ID = "~source:" + strconv.Itoa(i)
		}
		key := [3]string{e.RunID, e.TurnID, e.ID}
		if n, ok := positions[key]; ok {
			previous := out[n]
			if previous.Revision > e.Revision || terminalStep(previous.Status) && !terminalStep(e.Status) {
				continue
			}
			out[n] = mergeExecutionEntry(previous, e)
			continue
		}
		positions[key] = len(out)
		out = append(out, e)
	}
	return out
}

func terminalStep(status string) bool {
	switch status {
	case "completed", "succeeded", "failed", "errored", "error", "exited", "interrupted", "declined", "stopped", "canceled", "cancelled", "shutdown":
		return true
	}
	return false
}

func mergeExecutionEntry(previous, current HistoryEntry) HistoryEntry {
	if current.Output == nil {
		current.Output = previous.Output
	}
	if current.Command == "" {
		current.Command = previous.Command
	}
	if current.Cwd == "" {
		current.Cwd = previous.Cwd
	}
	if len(current.argv) == 0 {
		current.argv = previous.argv
	}
	if current.Kind == "change" && len(current.FileChanges) == 0 {
		current.FileChanges, current.Text = previous.FileChanges, previous.Text
	}
	if current.StartedAtMs == nil {
		current.StartedAtMs = previous.StartedAtMs
	}
	if len(current.CommandActions) == 0 {
		current.CommandActions = previous.CommandActions
	}
	if len(current.Children) == 0 {
		current.Children = previous.Children
	}
	return current
}

// The selected conversation and the board use this exact public vocabulary.
// No command, output, directory, tool input or private reasoning is part of it.
func executionStep(e HistoryEntry) *RunStep {
	step := &RunStep{ID: e.TurnID + "|" + e.ID, Kind: e.Kind, Status: e.Status, Duration: e.DurationMs, StartedAtMs: e.StartedAtMs, CompletedAtMs: e.CompletedAtMs}
	switch e.Kind {
	case "command":
		step.ExitCode = e.ExitCode
	case "activity", "tool":
		if e.ActivityType == "heartbeat" || e.ActivityType == "transport" || e.Tool == "" && e.Text == "" && e.ActivityType == "" && len(e.FileChanges) == 0 && len(e.CommandActions) == 0 {
			return nil
		}
		step.Kind = "activity"
		if len(e.FileChanges) > 0 {
			step.Kind = "change"
		}
	case "change":
	default:
		return nil
	}
	if step.Kind == "change" {
		step.Action, step.Label = changeAction(e)
	} else {
		step.Action, step.Label, step.ActionCount = executionAction(e)
		if step.Action == "command" && e.Kind == "command" {
			step.Action, step.Program = commandSummary(e.Command, e.argv)
		}
	}
	if step.StartedAtMs != nil && *step.StartedAtMs <= 0 {
		step.StartedAtMs = nil
	}
	if step.CompletedAtMs != nil && *step.CompletedAtMs <= 0 {
		step.CompletedAtMs = nil
	}
	if step.Duration != nil && *step.Duration <= 0 {
		step.Duration = nil
	}
	if step.Duration == nil && step.StartedAtMs != nil && step.CompletedAtMs != nil && *step.CompletedAtMs > *step.StartedAtMs {
		d := *step.CompletedAtMs - *step.StartedAtMs
		step.Duration = &d
	}
	if e.ExitCode != nil && *e.ExitCode != 0 || e.Status == "error" || e.Status == "errored" {
		step.Status = "failed"
	}
	if step.Status == "" && (e.ExitCode != nil || step.CompletedAtMs != nil) {
		step.Status = "completed"
	}
	return step
}

type runRoot struct {
	directory     string
	dir, binding  string
	readOnly      bool
	before, after fileSnapshot
	snapshots     bool
}

func (r *ChatRun) runRootsLocked(cwd string) []runRoot {
	dirs := map[string]bool{}
	if cwd != "" {
		dirs[cwd] = true
	}
	for dir := range r.configured {
		dirs[dir] = true
	}
	for dir := range r.baseline {
		dirs[dir] = true
	}
	roots := make([]runRoot, 0, len(dirs))
	for dir := range dirs {
		before, b := r.baseline[dir]
		after, a := r.finalSnapshots[dir]
		roots = append(roots, runRoot{
			directory: dir,
			dir:       executionPath(dir), binding: r.configured[dir].id,
			readOnly: r.configured[dir].access == model.SessionBindingRead,
			before:   before, after: after,
			snapshots: b && a && before.err == "" && after.err == "" && before.git == after.git,
		})
	}
	// A nested checkout owns its files even when an ancestor is also bound.
	slices.SortFunc(roots, func(a, b runRoot) int { return len(b.dir) - len(a.dir) })
	return roots
}

func executionPath(value string) string {
	if value == "" {
		return ""
	}
	value = strings.ReplaceAll(value, "\\", "/")
	if len(value) > 2 && value[1] == ':' && value[2] == '/' {
		value = strings.ToLower(value[:1]) + value[1:]
	}
	return path.Clean(value)
}

func absoluteExecutionPath(value string) bool {
	return strings.HasPrefix(value, "/") || len(value) > 2 && value[1] == ':' && value[2] == '/'
}

func (row *RunOverview) resolveChange(e HistoryEntry, file HistoryFileChange) (HistoryFileChange, bool) {
	name := executionPath(file.Path)
	if name == "" || name == "." || strings.ContainsAny(name, "\x00\r\n") {
		return HistoryFileChange{}, false
	}
	if !absoluteExecutionPath(name) {
		base := executionPath(e.Cwd)
		if !absoluteExecutionPath(base) {
			base = executionPath(row.Cwd)
		}
		if base != "" {
			name = path.Join(base, name)
		}
	}
	// A nested binding owns its path. Veto fully reverted edits.
	if absoluteExecutionPath(name) {
		for _, root := range row.roots {
			rel, ok := strings.CutPrefix(name, strings.TrimSuffix(root.dir, "/")+"/")
			if !ok || rel == "" {
				continue
			}
			if root.snapshots && root.before.files[rel] == root.after.files[rel] {
				_, before := root.before.files[rel]
				_, after := root.after.files[rel]
				if before == after {
					return HistoryFileChange{}, true
				}
			}
			file.BindingID = root.binding
			name = rel
			break
		}
	}
	if absoluteExecutionPath(name) || name == ".." || strings.HasPrefix(name, "../") || redactExecutionText(name) != name {
		return HistoryFileChange{}, false
	}
	file.Path = name
	if !file.TurnDiff && file.Additions == 0 && file.Deletions == 0 || file.Additions < 0 || file.Deletions < 0 {
		file.Additions, file.Deletions, file.CountsUnknown = 0, 0, true
	}
	return file, true
}

func (row *RunOverview) collectSteps(entries []HistoryEntry, log, detail bool) {
	if detail {
		row.Summary = redactExecutionText(lastResult(entries))
	}
	var checks verificationChecks
	if reportsChecks(row.Status) {
		checks = make(verificationChecks)
	}
	files := map[[2]string]HistoryFileChange{}
	for _, e := range executionEntries(entries) {
		step := executionStep(e)
		if step == nil {
			continue
		}
		if step.Status == "failed" {
			row.Failures++
		}
		switch step.Kind {
		case "command":
			row.Commands++
			if checks != nil {
				checks.observe(e, *step, row.Cwd)
			}
			if log && e.Output != nil {
				text := redactExecutionText(*e.Output)
				text = text[max(0, len(text)-(32<<10)):]
				text = row.Output + "\n" + text
				row.Output = text[max(0, len(text)-(32<<10)):]
			}
		case "change":
			if step.Status != "completed" && step.Status != "succeeded" {
				break
			}
			if len(e.FileChanges) == 0 {
				row.ChangeScopeUnknown = true
			}
			for _, change := range e.FileChanges {
				f, known := row.resolveChange(e, change)
				if !known {
					row.ChangeScopeUnknown = true
					continue
				}
				if f.Path == "" {
					continue
				}
				key := [2]string{f.BindingID, f.Path}
				// Only combine independent, explicit patch deltas. Recorded
				// totals from several edits are not a net working-tree diff.
				if prev, seen := files[key]; seen {
					if prev.delta && f.delta {
						f.Additions += prev.Additions
						f.Deletions += prev.Deletions
					} else {
						f.Additions, f.Deletions, f.delta = 0, 0, false
					}
					f.CountsUnknown = true
				}
				files[key] = f
			}
		case "activity":
			if detail && (e.ActivityType == "plan" || e.Tool == "计划") {
				row.Plan = redactExecutionText(e.Text)
			}
		}
		row.Steps = append(row.Steps, *step)
	}
	// Shell tools need not emit fileChange events. Compare frozen working
	// copies, never the current checkout or the entire diff against HEAD.
	if row.Status == "completed" && row.Commands > 0 {
		for _, root := range row.roots {
			if root.readOnly {
				continue
			}
			if !root.snapshots {
				row.ChangeScopeUnknown = true
				continue
			}
			for _, rel := range changedSince(root.before, root.after) {
				if !root.workingFileChanged(rel) {
					continue
				}
				f, ok := row.resolveChange(HistoryEntry{}, HistoryFileChange{Path: path.Join(root.dir, rel)})
				if !ok {
					row.ChangeScopeUnknown = true
					continue
				}
				if f.Path == "" || f.BindingID != root.binding || f.Path != rel {
					continue
				}
				key := [2]string{f.BindingID, f.Path}
				if net, known := root.after.changes[rel]; known {
					net.Path, net.BindingID = f.Path, f.BindingID
					files[key] = net
				} else if _, exists := files[key]; !exists {
					files[key] = f
				}
			}
		}
	}
	if checks != nil {
		row.finishChecks(checks)
	}
	row.StepCount = len(row.Steps)
	if row.StepCount > 100 {
		// Keep running calls even when newer completed calls saturate the tail.
		// Reserve at least three slots for the actual last completed actions.
		chosen := make([]bool, row.StepCount)
		remaining := 100
		for i := row.StepCount - 1; i >= 0 && remaining > 97; i-- {
			if terminalStep(row.Steps[i].Status) {
				chosen[i] = true
				remaining--
			}
		}
		for i := row.StepCount - 1; i >= 0 && remaining > 0; i-- {
			if !terminalStep(row.Steps[i].Status) && row.Steps[i].Status != "" {
				chosen[i] = true
				remaining--
			}
		}
		for i := row.StepCount - 1; i >= 0 && remaining > 0; i-- {
			if !chosen[i] {
				chosen[i] = true
				remaining--
			}
		}
		steps := make([]RunStep, 0, 100)
		for i, step := range row.Steps {
			if chosen[i] {
				steps = append(steps, step)
			}
		}
		row.Steps = steps
	}
	for _, file := range files {
		row.Files = append(row.Files, file)
	}
	slices.SortFunc(row.Files, func(a, b HistoryFileChange) int {
		if a.BindingID != b.BindingID {
			return strings.Compare(a.BindingID, b.BindingID)
		}
		return strings.Compare(a.Path, b.Path)
	})
}
