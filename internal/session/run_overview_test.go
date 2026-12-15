package session

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/nite0x/nitra/internal/codex"
)

func TestRunOverviewFiltersActivity(t *testing.T) {
	a := &Service{}
	r := &ChatRun{session: "parent", state: ChatState{ID: "request", TurnID: "turn", Status: "running", Busy: true}}
	a.chats = map[string]*ChatRun{"parent": r}
	send := func(item string) {
		r.handle(codex.Event{Method: "item/completed", Params: []byte(`{"threadId":"parent","turnId":"turn","item":` + item + `}`)})
	}
	send(`{"id":"1","type":"collabAgentToolCall","receiverThreadIds":["worker"],"agentsStates":{"worker":{"status":"running","message":"PRIVATE"}},"prompt":"PRIVATE","tool":"spawnAgent","status":"completed"}`)
	send(`{"id":"2","type":"subAgentActivity","agentThreadId":"worker","kind":"completed","agentPath":"review"}`)
	send(`{"id":"3","type":"commandExecution","command":"make PRIVATE","aggregatedOutput":"test log","status":"completed","exitCode":2}`)
	send(`{"id":"4","type":"fileChange","changes":[{"path":"file.go","diff":"@@ -1 +1 @@\n-old\n+new"}],"status":"completed"}`)
	r.state.Approvals = []ChatApproval{{Title: "Review", Details: "PRIVATE"}}
	rows := a.RunOverviews(t.Context(), "")
	data, _ := json.Marshal(rows)
	if len(rows) != 1 || strings.Contains(string(data), "PRIVATE") || strings.Contains(string(data), "test log") {
		t.Fatal(string(data))
	}
	row := rows[0]
	if len(row.Children) != 1 || row.Children[0].Status != "completed" || row.Children[0].Path != "review" || row.Failures != 1 || row.Commands != 1 || len(row.Files) != 1 || row.Files[0].Additions != 1 || len(row.Pulse) == 0 || len(row.Attention) != 1 {
		t.Fatal(string(data))
	}
	if !strings.Contains(a.RunOverviews(t.Context(), "parent")[0].Output, "test log") {
		t.Fatal("missing selected log")
	}
}
