package session

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nite0x/nitra/internal/codex"
)

// The design kit is optional, external test input. Its commands are fed to
// the event reducer as inert JSON. No test invokes a provider or shell.
type kitCase struct {
	Group, Name string
	Input       struct {
		Command, Status, Answer, Question string
		Changes, Dirty, NetFiles          []string
		Failures                          int
		Accepted, Superseded              bool
	}
	Expected struct {
		Title, Destination string
		Steps              int
		Forbidden          []string
	}
}

func kitCases(t *testing.T, group string) []kitCase {
	t.Helper()
	dir := os.Getenv("NITRA_RUN_KIT")
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			t.Skip("NITRA_RUN_KIT is unset")
		}
		dir = filepath.Join(home, "Downloads", "Nitra-Run-Kit")
	}
	data, err := os.ReadFile(filepath.Join(dir, "fixtures.json"))
	if os.IsNotExist(err) && os.Getenv("NITRA_RUN_KIT") == "" {
		t.Skip("Set NITRA_RUN_KIT to the extracted design kit")
	}
	if err != nil {
		t.Fatal(err)
	}
	var all, selected []kitCase
	if err := json.Unmarshal(data, &all); err != nil {
		t.Fatal(err)
	}
	for _, tc := range all {
		if tc.Group == group {
			selected = append(selected, tc)
		}
	}
	if len(selected) == 0 {
		t.Fatal("No cases in group", group)
	}
	return selected
}

func TestRunKitCommands(t *testing.T) {
	results := map[string]RunStep{}
	for _, tc := range kitCases(t, "command") {
		t.Run(tc.Name, func(t *testing.T) {
			r := &ChatRun{session: "s", state: ChatState{ID: "run", TurnID: "turn", Busy: true, Status: "running"}}
			body, _ := json.Marshal(map[string]any{"threadId": "s", "turnId": "turn", "item": map[string]any{"type": "commandExecution", "id": "call", "command": tc.Input.Command, "status": "completed"}})
			r.handle(codex.Event{Method: "item/completed", Params: body})
			a := &Service{}
			a.chats = map[string]*ChatRun{"s": r}
			rows := a.RunOverviews(t.Context(), "")
			if len(rows) != 1 || len(rows[0].Steps) != tc.Expected.Steps {
				t.Fatal(rows)
			}
			raw, _ := json.Marshal(rows[0])
			for _, value := range tc.Expected.Forbidden {
				if strings.Contains(string(raw), value) {
					t.Error("forbidden data in summary")
				}
			}
			step := rows[0].Steps[0]
			if step.Action == "command" && tc.Expected.Title != "执行终端命令" {
				t.Errorf("lost action for %s", tc.Expected.Title)
			}
			results[tc.Name] = step
		})
	}
	if out := os.Getenv("NITRA_RUN_COMMAND_STEPS"); out != "" {
		data, err := json.Marshal(results)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(out, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestRunKitReview(t *testing.T) {
	for _, tc := range kitCases(t, "run") {
		t.Run(tc.Name, func(t *testing.T) {
			a := testApp(t).Service
			// Legacy fixtures predate automatic completion. Only explicit
			// review examples exercise the optional manual policy.
			policy := "auto"
			if tc.Input.Accepted || tc.Expected.Destination == "review" {
				policy = "manual"
			}
			r := turnWithPolicy(t, a, "s", "run", policy)
			r.cwd = t.TempDir()
			in := tc.Input
			if in.NetFiles != nil || in.Dirty != nil {
				before, after := fileSnapshot{files: map[string]string{}}, fileSnapshot{files: map[string]string{}}
				for _, path := range in.Dirty {
					before.files[path] = "same"
					after.files[path] = "same"
				}
				for _, path := range in.NetFiles {
					after.files[path] = "changed"
				}
				r.baseline = map[string]fileSnapshot{r.cwd: before}
				r.finalSnapshots = map[string]fileSnapshot{r.cwd: after}
			}
			r.change(func(s *ChatState) {
				s.Status = in.Status
				s.Busy = false
				if in.Failures > 0 {
					s.Entries = append(s.Entries, HistoryEntry{ID: "fail", TurnID: s.TurnID, Kind: "command", Status: "failed"})
				}
				for _, path := range in.Changes {
					s.Entries = append(s.Entries, HistoryEntry{ID: "edit", TurnID: s.TurnID, Kind: "change", Status: "completed", FileChanges: []HistoryFileChange{{Path: path, Additions: 1}}})
				}
				s.Entries = append(s.Entries, HistoryEntry{ID: "answer", TurnID: s.TurnID, Kind: "assistant", Text: in.Answer})
				if in.Question != "" {
					s.Entries = append(s.Entries, HistoryEntry{ID: "ask", TurnID: s.TurnID, Kind: "assistant", Delivery: "async", Questions: []ChatQuestion{{ID: "1", Header: in.Question}}})
				}
			})
			a.finishRun(r)
			if in.Accepted && reviewStatus(a, "run") != 200 {
				t.Fatal("review failed")
			}
			want := 1
			if in.Superseded {
				next := monitoredTurn(t, a, "s", "next")
				defer a.finishRun(next)
				want++
			}
			check := func(service *Service) {
				row := snapshots(t, service, RunQuery{History: true}, want)[want-1]
				if row.ID != "run" {
					t.Fatal(row)
				}
				var destination string
				switch {
				case row.Historical:
					destination = "history"
				case row.RequestKind != "":
					destination = row.RequestKind
				case row.Review == "pending":
					destination = "review"
				default:
					destination = row.Status
				}
				expected := tc.Expected.Destination
				if expected == "history" && !in.Superseded && in.Status == "completed" {
					expected = "completed"
				}
				if destination != expected {
					t.Errorf("got %s want %s", destination, expected)
				}
				if destination == "review" && len(row.Files) == 1 && row.Files[0].Additions != 1 {
					t.Error("replayed edit counted twice")
				}
			}
			check(a)
			b := New(a.Execution)
			defer b.Close()
			check(b)
		})
	}
}

// Accept only an explicitly selected, pre-sanitized provider capture, never a
// user's rollout directory. The adapter retains real chronology, operation
// categories and completion evidence without replaying a single command.
func TestRunKitProviderReplay(t *testing.T) {
	sample := os.Getenv("NITRA_RUN_CODEX_EVENTS")
	if sample == "" {
		t.Skip("set NITRA_RUN_CODEX_EVENTS to a sanitized array of Codex item events")
	}
	raw, err := os.ReadFile(sample)
	if err != nil {
		t.Fatal(err)
	}
	var events []codexHistoryEntry
	if err = json.Unmarshal(raw, &events); err != nil || len(events) == 0 {
		t.Fatal("invalid provider capture", err)
	}
	a := testApp(t)
	r := monitoredTurn(t, a.Service, "s", "provider-replay")
	turn := events[0].TurnID
	r.change(func(s *ChatState) { s.TurnID = turn })
	expected := map[string]bool{}
	failures := 0
	for n, event := range events {
		item := event.Item
		if event.TurnID != turn || item.ID == "" || item.Command != "" || len(item.Argv) > 0 || item.AggregatedOutput != nil || item.Text != "" || item.Cwd != "" {
			t.Fatal("expected one de-identified provider turn with no raw payloads")
		}
		if item.Type == "commandExecution" {
			if !expected[item.ID] && (item.Status == "failed" || item.ExitCode != nil && *item.ExitCode != 0) {
				failures++
			}
			expected[item.ID] = true
		}
		params, err := json.Marshal(map[string]any{"threadId": "s", "turnId": turn, "item": item, "startedAtMs": event.StartedAtMs, "completedAtMs": event.CompletedAtMs})
		if err != nil {
			t.Fatal(err)
		}
		frame := codex.Event{Method: "item/completed", Sequence: uint64(n + 1), Params: params}
		r.handle(frame)
		r.handle(frame)
	}
	row := snapshots(t, a.Service, RunQuery{Cards: true}, 1)[0]
	if len(expected) == 0 || row.StepCount != len(expected) || row.Failures != failures {
		t.Fatalf("unexpected evidence: %d steps, %d failures", row.StepCount, row.Failures)
	}
	status, data := call(t, a, "GET", "/api/sessions/s/chat", nil)
	var chat ChatState
	if status != 200 || json.Unmarshal(data, &chat) != nil || len(chat.Entries) != row.StepCount {
		t.Fatal("chat snapshot did not match provider call count", status, len(chat.Entries))
	}
	for i, step := range row.Steps {
		entry := chat.Entries[len(chat.Entries)-len(row.Steps)+i]
		if entry.Step == nil || entry.Step.ID != step.ID || entry.Step.Action != step.Action || entry.Step.Status != step.Status || entry.Step.Label != step.Label || entry.RunID != row.ID {
			t.Fatalf("conversation and card differ at %d", i)
		}
	}
	// Replaying individual events is not evidence of a completed turn.
	r.change(func(s *ChatState) { s.Status = "unknown"; s.Busy = false })
	a.finishRun(r)
	b := New(a.Execution)
	defer b.Close()
	saved := snapshots(t, b, RunQuery{History: true}, 1)[0]
	if saved.StepCount != row.StepCount || saved.Failures != row.Failures || saved.Review != "" || saved.CanRetry || saved.Status != "unknown" {
		t.Fatal("provider snapshot lost on restart")
	}
	t.Logf("replayed %d provider events, %d distinct calls, %d failed calls", len(events), row.StepCount, row.Failures)
}
