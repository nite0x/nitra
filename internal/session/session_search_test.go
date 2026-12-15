package session

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/search"
)

func TestMessageSearchDiscoversUnopenedHistoryAndRefreshes(t *testing.T) {
	a := testApp(t)
	var revision atomic.Int64
	revision.Store(1)
	a.openSessions = func(context.Context) (codex.SessionClient, error) {
		return &fakeSessionClient{request: func(method string, params map[string]any) (any, error) {
			session := codex.Session{ID: "unopened", Name: "Old native conversation", Cwd: a.Execution.Root, UpdatedAt: revision.Load(), HistoryMode: "paginated"}
			switch method {
			case "thread/list":
				if params["archived"] == true {
					return codex.SessionPage{Data: []codex.Session{}}, nil
				}
				return codex.SessionPage{Data: []codex.Session{session}}, nil
			case "thread/read":
				return map[string]any{"thread": session}, nil
			case "thread/items/list":
				if params["cursor"] == "older" {
					return map[string]any{"data": []any{map[string]any{"turnId": "t1", "item": map[string]any{"id": "u", "type": "userMessage", "content": []any{map[string]any{"type": "text", "text": "更早的权限需求"}}}}}}, nil
				}
				text := "登录权限修复完成"
				if revision.Load() > 1 {
					text = "数据库迁移完成"
				}
				return map[string]any{"nextCursor": "older", "data": []any{
					map[string]any{"turnId": "t2", "item": map[string]any{"id": "a", "type": "agentMessage", "text": text}},
					map[string]any{"turnId": "t2", "item": map[string]any{"id": "secret", "type": "reasoning", "text": "SECRET_THOUGHT"}},
				}}, nil
			default:
				return nil, fmt.Errorf("indexing invoked mutation %s", method)
			}
		}}, nil
	}
	read := func(query string) ([]byte, int, bool) {
		t.Helper()
		code, raw := call(t, a, "GET", "/api/sessions/search/messages?q="+url.QueryEscape(query), nil)
		var response struct {
			Matches  []json.RawMessage `json:"matches"`
			Indexing bool              `json:"indexing"`
		}
		if code != 200 || json.Unmarshal(raw, &response) != nil {
			t.Fatalf("%d %s", code, raw)
		}
		return raw, len(response.Matches), response.Indexing
	}
	_, _, _ = read("")
	deadline := time.Now().Add(5 * time.Second)
	for {
		raw, count, indexing := read("登录权限")
		if count == 1 && !indexing {
			if !strings.Contains(string(raw), `"message_id":"a"`) || !strings.Contains(string(raw), `"turn_id":"t2"`) {
				t.Fatal(string(raw))
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("backfill: %s", raw)
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, count, _ := read("更早"); count != 1 {
		t.Fatal("pagination not indexed")
	}
	if _, count, _ := read("SECRET_THOUGHT"); count != 0 {
		t.Fatal("reasoning indexed")
	}
	revision.Store(2)
	a.invalidateSessionCatalog()
	a.searchIndexer.wake <- struct{}{}
	deadline = time.Now().Add(5 * time.Second)
	for {
		raw, count, indexing := read("数据库迁移")
		if count == 1 && !indexing {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("refresh: %s", raw)
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, count, _ := read("登录权限"); count != 0 {
		t.Fatal("obsolete message remains searchable")
	}
}

func TestACPHistoryPreservesLongVisibleTextForSearch(t *testing.T) {
	reducer := newACPUpdateReducer()
	reducer.fullText = true
	text := strings.Repeat("中文", 150000) + "末尾搜索词"
	reducer.startTurn(text, nil, "native-user")
	if got := reducer.entries()[0].Text; got != text {
		t.Fatal("saved text truncated")
	}
	cache, err := search.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer cache.Close()
	source := search.Source{ID: "acp", Provider: "cursor"}
	job, _, err := cache.Begin(context.Background(), source, 1)
	if err != nil {
		t.Fatal(err)
	}
	if err := cache.Page(context.Background(), source, job, []search.Message{{ID: "user", TurnID: "hist-1", Kind: "user", Text: reducer.entries()[0].Text}}, ""); err != nil {
		t.Fatal(err)
	}
	matches, _, err := cache.Query(context.Background(), "末尾搜索词", []search.Source{source})
	if err != nil || len(matches) != 1 {
		t.Fatalf("long text search: %+v %v", matches, err)
	}
}

// Keep UpdatedAt fixed: a retry must invalidate the cached revision rather than
// accidentally succeeding through the provider's timestamp or ten-minute scan.
func TestSearchDirtyMarkersSurviveBusyFailureAndConcurrentCompletion(t *testing.T) {
	a := testApp(t)
	ctx := context.Background()
	directory := t.TempDir()
	cache, err := search.Open(directory)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { cache.Close() }()
	index := &conversationIndexer{store: cache, dirty: map[string]bool{}, wake: make(chan struct{}, 1)}
	text := "original searchable message"
	var duringRead func()
	a.openSessions = func(context.Context) (codex.SessionClient, error) {
		return &fakeSessionClient{request: func(method string, params map[string]any) (any, error) {
			record := codex.Session{ID: "fixed", Cwd: a.Execution.Root, UpdatedAt: 1, HistoryMode: "paginated"}
			switch method {
			case "thread/list":
				if params["archived"] == true {
					return codex.SessionPage{}, nil
				}
				return codex.SessionPage{Data: []codex.Session{record}}, nil
			case "thread/read":
				return map[string]any{"thread": record}, nil
			case "thread/items/list":
				if duringRead != nil {
					duringRead()
				}
				return map[string]any{"data": []any{map[string]any{"turnId": "t", "item": map[string]any{"id": "m", "type": "agentMessage", "text": text}}}}, nil
			default:
				return nil, fmt.Errorf("unexpected method %s", method)
			}
		}}, nil
	}
	refresh := func() {
		t.Helper()
		if err := a.refreshSearchIndex(ctx, index); err != nil {
			t.Fatal(err)
		}
	}
	matches := func(query string) int {
		t.Helper()
		found, _, err := cache.Query(ctx, query, []search.Source{{ID: "fixed", Provider: "codex"}})
		if err != nil {
			t.Fatal(err)
		}
		return len(found)
	}
	refresh()
	if matches("original") != 1 {
		t.Fatal("fixture was not indexed")
	}
	text = "replacement searchable message"
	run := &ChatRun{session: "fixed", state: ChatState{Busy: true}, cancel: func() {}, finished: make(chan struct{})}
	if err := a.publishRun(run); err != nil {
		t.Fatal(err)
	}
	index.dirty["fixed"] = true
	refresh()
	if !index.dirty["fixed"] || matches("replacement") != 0 {
		t.Fatal("busy refresh consumed invalidation")
	}
	// Cancel before database inventory/invalidations can be persisted.
	run.mu.Lock()
	run.state.Busy = false
	run.mu.Unlock()
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if err := a.refreshSearchIndex(cancelled, index); err == nil {
		t.Fatal("expected cancelled refresh")
	}
	if !index.dirty["fixed"] {
		t.Fatal("failed refresh consumed invalidation")
	}
	if err := cache.Close(); err != nil {
		t.Fatal(err)
	}
	if err := a.refreshSearchIndex(ctx, index); err == nil {
		t.Fatal("expected unavailable database to fail")
	}
	if !index.dirty["fixed"] {
		t.Fatal("database failure consumed invalidation")
	}
	cache, err = search.Open(directory)
	if err != nil {
		t.Fatal(err)
	}
	index.store = cache
	// A completion arriving after the snapshot must survive the current refresh.
	duringRead = func() { index.mu.Lock(); index.dirty["fixed"] = true; index.mu.Unlock() }
	refresh()
	if !index.dirty["fixed"] || matches("replacement") != 1 || matches("original") != 0 {
		t.Fatal("refresh lost a concurrent completion or failed to replace history")
	}
	duringRead = nil
	text = "subsequent searchable message"
	refresh()
	if index.dirty["fixed"] || matches("subsequent") != 1 {
		t.Fatal("retry did not consume the persisted invalidation")
	}
	a.chatRuntime.finishRun(run)
}
