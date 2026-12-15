package app

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/nite0x/nitra/internal/issue"
	"github.com/nite0x/nitra/internal/task"
)

type taskTrackerFixture struct {
	mu               sync.Mutex
	comments         map[string][]map[string]any
	commentPosts     int
	transitionPosts  int
	rejectTransition bool
	uncertainComment bool
}

func (f *taskTrackerFixture) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if r.Header.Get("Authorization") != "Bearer task-fixture-credential" {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if strings.HasSuffix(r.URL.Path, "/comments") {
		if r.Method == "GET" {
			comments := f.comments[r.URL.Path]
			if comments == nil {
				comments = []map[string]any{}
			}
			_ = json.NewEncoder(w).Encode(comments)
			return
		}
		if r.Method == "POST" {
			var input struct {
				Body string `json:"body"`
			}
			_ = json.NewDecoder(r.Body).Decode(&input)
			f.commentPosts++
			comment := map[string]any{"id": f.commentPosts, "body": input.Body, "user": map[string]any{"id": 1, "login": "fixture"}, "created_at": "2026-12-01T00:00:00Z"}
			f.comments[r.URL.Path] = append(f.comments[r.URL.Path], comment)
			if f.uncertainComment {
				w.WriteHeader(http.StatusInternalServerError)
				_, _ = w.Write([]byte(`{"message":"response unavailable after acceptance"}`))
				return
			}
			w.WriteHeader(http.StatusCreated)
			_ = json.NewEncoder(w).Encode(comment)
			return
		}
	}
	if r.Method == "PATCH" {
		f.transitionPosts++
		if f.rejectTransition {
			f.rejectTransition = false
			w.WriteHeader(http.StatusUnprocessableEntity)
			_, _ = w.Write([]byte(`{"message":"state change rejected"}`))
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"id": 1, "number": 1, "title": "Issue", "body": "Requirement", "state": "closed", "created_at": "2026-12-01T00:00:00Z", "updated_at": "2026-12-02T00:00:00Z"})
		return
	}
	w.WriteHeader(http.StatusNotFound)
}

func deliveryTaskFixture(t *testing.T, count int) (*App, task.Task, *taskTrackerFixture, []string) {
	t.Helper()
	a, goal, _ := executionTaskFixture(t)
	tracker := &taskTrackerFixture{comments: map[string][]map[string]any{}}
	server := httptest.NewServer(tracker)
	t.Cleanup(server.Close)
	provider := issue.NewGitHubProvider(server.Client())
	provider.BaseURL = server.URL
	a.Issues.Registry = issue.NewRegistry()
	if err := a.Issues.Registry.Register(provider); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NITRA_TEST_TASK_DELIVERY", "task-fixture-credential")
	connection, err := a.Issues.SaveConnection(t.Context(), issue.Connection{ProviderID: "github", Name: "Controlled tracker", CredentialRef: "env:NITRA_TEST_TASK_DELIVERY", Enabled: true, AllowWrite: true, SyncIntervalSeconds: 0}, "")
	if err != nil {
		t.Fatal(err)
	}
	ids := []string{}
	for i := 1; i <= count; i++ {
		id := fmt.Sprintf("delivery-issue-%d", i)
		_, err := a.Execution.Store.DB.Exec(`INSERT INTO issues(id,connection_id,external_id,identifier,title,description,url,status,remote_status,created_at,updated_at,synced_at,metadata)VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			id, connection.ID, fmt.Sprintf("owner/repo#%d", i), fmt.Sprintf("#%d", i), "Issue", "Requirement", "https://example.invalid/issue", "open", "open", "2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z", `{"transition_options":[{"id":"open","name":"Open"},{"id":"closed","name":"Closed"}]}`)
		if err != nil {
			t.Fatal(err)
		}
		if err := a.Tasks.LinkIssue(t.Context(), goal.ID, id, false); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	goal, err = a.Tasks.Accept(t.Context(), goal.ID, true, "User inspected artifacts and accepted the result")
	if err != nil {
		t.Fatal(err)
	}
	return a, goal, tracker, ids
}

func TestTaskDeliveryRequiresPreviewAndConfirmationAndKeepsExecutionSuccess(t *testing.T) {
	a, goal, tracker, ids := deliveryTaskFixture(t, 1)
	tracker.rejectTransition = true
	input := taskDeliveryInput{RequestID: "deliver-result", IssueIDs: ids, Summary: "Implemented and reviewed the requested change", Status: "closed"}
	endpoint := "/api/tasks/" + goal.ID + "/delivery"
	if code, raw := call(t, a, "POST", endpoint, input); code != 400 {
		t.Fatalf("unconfirmed remote write accepted: %d %s", code, raw)
	}
	preview, err := a.previewTaskDelivery(t.Context(), goal.ID, input)
	if err != nil || len(preview.Deliveries) != 1 {
		t.Fatalf("preview: %#v %v", preview, err)
	}
	input.Confirmed, input.PreviewHash = true, "unreviewed-preview"
	if code, raw := call(t, a, "POST", endpoint, input); code != 409 {
		t.Fatalf("unreviewed remote payload accepted: %d %s", code, raw)
	}
	input.PreviewHash = preview.Hash
	code, raw := call(t, a, "POST", endpoint, input)
	var response struct {
		Deliveries []task.Delivery `json:"deliveries"`
	}
	if code != 200 || json.Unmarshal(raw, &response) != nil || len(response.Deliveries) != 1 || response.Deliveries[0].Status != "failed" || response.Deliveries[0].CommentID != "1" {
		t.Fatalf("partial remote receipt was lost: %d %s", code, raw)
	}
	if current, err := a.Tasks.Get(t.Context(), goal.ID); err != nil || current.Status != "completed" {
		t.Fatalf("delivery failure undid successful execution: %#v %v", current, err)
	}
	code, raw = call(t, a, "POST", endpoint, input)
	if code != 200 || json.Unmarshal(raw, &response) != nil || response.Deliveries[0].Status != "succeeded" {
		t.Fatalf("explicit delivery retry failed: %d %s", code, raw)
	}
	input.RequestID = "fresh-request-same-result"
	code, raw = call(t, a, "POST", endpoint, input)
	if code != 200 {
		t.Fatalf("deduplicated delivery: %d %s", code, raw)
	}
	tracker.mu.Lock()
	defer tracker.mu.Unlock()
	if tracker.commentPosts != 1 || tracker.transitionPosts != 2 {
		t.Fatalf("retry duplicated a successful comment: posts=%d transitions=%d", tracker.commentPosts, tracker.transitionPosts)
	}
}

func TestTaskDeliveryHandlesMultipleTargetsAndUncertainRemoteOutcome(t *testing.T) {
	a, goal, tracker, ids := deliveryTaskFixture(t, 2)
	input := taskDeliveryInput{RequestID: "multi-result", IssueIDs: ids, Summary: "One accepted result for two issues"}
	preview, err := a.previewTaskDelivery(t.Context(), goal.ID, input)
	if err != nil {
		t.Fatal(err)
	}
	input.Confirmed, input.PreviewHash = true, preview.Hash
	endpoint := "/api/tasks/" + goal.ID + "/delivery"
	code, raw := call(t, a, "POST", endpoint, input)
	var response struct {
		Deliveries []task.Delivery `json:"deliveries"`
	}
	if code != 200 || json.Unmarshal(raw, &response) != nil || len(response.Deliveries) != 2 || response.Deliveries[0].ID == response.Deliveries[1].ID {
		t.Fatalf("multiple target receipts collided: %d %s", code, raw)
	}
	tracker.mu.Lock()
	tracker.uncertainComment = true
	tracker.mu.Unlock()
	input = taskDeliveryInput{RequestID: "uncertain-write", IssueIDs: ids[:1], Summary: "An additional accepted result"}
	preview, err = a.previewTaskDelivery(t.Context(), goal.ID, input)
	if err != nil {
		t.Fatal(err)
	}
	input.Confirmed, input.PreviewHash = true, preview.Hash
	code, raw = call(t, a, "POST", endpoint, input)
	if code != 200 || json.Unmarshal(raw, &response) != nil || response.Deliveries[0].Status != "uncertain" {
		t.Fatalf("unknown remote outcome was treated as retryable failure: %d %s", code, raw)
	}
	input.RequestID = "do-not-repeat-uncertain"
	code, raw = call(t, a, "POST", endpoint, input)
	if code != 200 {
		t.Fatalf("uncertain deduplication: %d %s", code, raw)
	}
	tracker.mu.Lock()
	if tracker.commentPosts != 3 {
		t.Fatalf("uncertain remote write was repeated: %d", tracker.commentPosts)
	}
	tracker.mu.Unlock()
	resolved := "/api/tasks/" + goal.ID + "/deliveries/" + response.Deliveries[0].ID + "/resolve"
	if code, raw := call(t, a, "POST", resolved, map[string]any{"confirmed": false, "outcome": "succeeded"}); code != 400 {
		t.Fatalf("unconfirmed resolution accepted: %d %s", code, raw)
	}
	if code, raw := call(t, a, "POST", resolved, map[string]any{"confirmed": true, "outcome": "succeeded"}); code != 200 {
		t.Fatalf("observed remote outcome could not be resolved: %d %s", code, raw)
	}
}

func TestTaskDeliveryCapabilitiesExposeProviderStatesAndRejectUnlinkedTargets(t *testing.T) {
	a, goal, _, ids := deliveryTaskFixture(t, 1)
	if code, raw := call(t, a, "GET", "/api/tasks/"+goal.ID+"/delivery/capabilities", nil); code != 200 || !strings.Contains(string(raw), `"transitions":[{"id":"open"`) {
		t.Fatalf("provider capabilities missing: %d %s", code, raw)
	}
	if _, err := a.previewTaskDelivery(t.Context(), goal.ID, taskDeliveryInput{IssueIDs: []string{"unlinked"}, Summary: "Result"}); err == nil {
		t.Fatal("delivery accepted an unlinked target")
	}
	if _, err := a.previewTaskDelivery(t.Context(), goal.ID, taskDeliveryInput{IssueIDs: ids, Summary: "Result", Status: "unknown-workflow-state"}); err == nil {
		t.Fatal("delivery allowed an unavailable state before comment mutation")
	}
}
