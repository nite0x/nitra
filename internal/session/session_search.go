package session

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"time"

	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/search"
)

type conversationIndexer struct {
	store  *search.Store
	cancel context.CancelFunc
	done   chan struct{}
	wake   chan struct{}
	mu     sync.Mutex
	busy   bool
	error  bool
	dirty  map[string]bool
}

func (a *Service) searchIndex() (*conversationIndexer, error) {
	a.searchMu.Lock()
	defer a.searchMu.Unlock()
	if a.searchClosed {
		return nil, errChatClosing
	}
	if a.searchIndexer != nil {
		return a.searchIndexer, nil
	}
	cache, err := search.Open(a.Execution.DataDir)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	index := &conversationIndexer{store: cache, cancel: cancel, done: make(chan struct{}), wake: make(chan struct{}, 1), dirty: map[string]bool{}, busy: true}
	a.searchIndexer = index
	go a.runSearchIndexer(ctx, index)
	return index, nil
}

func (a *Service) closeSearchIndex() {
	a.searchMu.Lock()
	a.searchClosed = true
	index := a.searchIndexer
	a.searchMu.Unlock()
	if index != nil {
		index.cancel()
		<-index.done
		index.store.Close()
	}
}

// Finishing a native turn invalidates its indexed revision even when the
// provider's second-resolution update timestamp has not advanced yet.
func (a *Service) finishRun(run *ChatRun) {
	a.recordRun(run, false)
	a.chatRuntime.finishRun(run)
	a.runEvents.notify()
	a.searchMu.Lock()
	index := a.searchIndexer
	if index != nil && !a.searchClosed {
		index.mu.Lock()
		index.dirty[run.session] = true
		index.mu.Unlock()
		select {
		case index.wake <- struct{}{}:
		default:
		}
	}
	a.searchMu.Unlock()
}

func (a *Service) runSearchIndexer(ctx context.Context, index *conversationIndexer) {
	defer close(index.done)
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		index.mu.Lock()
		index.busy = true
		index.mu.Unlock()
		err := a.refreshSearchIndex(ctx, index)
		index.mu.Lock()
		index.busy, index.error = false, err != nil
		index.mu.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case <-index.wake:
		}
	}
}

func (a *Service) searchSources(ctx context.Context, cloudIdentity string, all bool) ([]model.Session, []search.Source, error) {
	var records []model.Session
	var err error
	if all {
		records, err = a.Execution.Store.Sessions()
	} else {
		records, err = a.Execution.Store.SessionsForCloudIdentity(cloudIdentity)
	}
	sources := make([]search.Source, 0, len(records))
	readable := make([]model.Session, 0, len(records))
	for _, record := range records {
		source := search.Source{ID: record.ID, Provider: model.NormalizeProvider(record.Provider)}
		if source.Provider == model.ProviderCodexCloud {
			cloud, e := a.Execution.Store.CodexCloudSession(record.ID)
			if errors.Is(e, sql.ErrNoRows) {
				continue
			}
			if e != nil {
				return nil, nil, e
			}
			source.Owner = cloud.Identity
		}
		sources = append(sources, source)
		readable = append(readable, record)
	}
	return readable, sources, err
}

func (a *Service) refreshSearchIndex(ctx context.Context, index *conversationIndexer) error {
	index.mu.Lock()
	dirty := index.dirty
	index.dirty = map[string]bool{}
	index.mu.Unlock()
	defer func() {
		// Only durable invalidations consume a marker. Merge skipped/failed work
		// without overwriting turns that finished during this refresh. The next
		// turn completion or periodic tick retries busy sessions without spinning.
		index.mu.Lock()
		for id := range dirty {
			index.dirty[id] = true
		}
		index.mu.Unlock()
	}()
	var discoveryErr error
	for _, archived := range []bool{false, true} {
		if _, err := a.sessionCatalog(ctx, sessionScope{}, archived, false); err != nil {
			discoveryErr = errors.Join(discoveryErr, err)
		}
	}
	if a.Execution.Remote == nil {
		for _, provider := range []string{model.ProviderCursor, model.ProviderAgy, model.ProviderOpenCode} {
			// Optional providers can be absent. Saved sessions still get indexed
			// below, where an unavailable provider is recorded as a retryable job.
			_, _ = a.scanACPCatalog(ctx, provider, sessionScope{}, false)
		}
		_, _ = a.scanPiCatalog(ctx, sessionScope{}, false)
	}
	identity := ""
	if a.openCloudSessions != nil {
		identity, _ = a.cloudCatalog(ctx, false)
	}
	_, inventory, err := a.searchSources(ctx, "", true)
	if err != nil {
		return err
	}
	if err := index.store.RemoveMissing(ctx, inventory); err != nil {
		return err
	}
	present := make(map[string]bool, len(inventory))
	for _, source := range inventory {
		present[source.ID] = true
	}
	for id := range dirty {
		if !present[id] {
			delete(dirty, id)
		}
	}
	records, sources, err := a.searchSources(ctx, identity, false)
	if err != nil {
		return err
	}
	for i, record := range records {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if a.ChatBusy(record.ID) {
			continue
		}
		if dirty[record.ID] {
			if err := index.store.Invalidate(ctx, sources[i]); err != nil {
				return err
			}
			delete(dirty, record.ID)
		}
		job, needed, err := index.store.Begin(ctx, sources[i], record.UpdatedAt)
		if err != nil {
			return err
		}
		if !needed {
			continue
		}
		readCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
		err = a.indexConversation(readCtx, index.store, record, sources[i], job)
		cancel()
		if err != nil && ctx.Err() == nil {
			_ = index.store.Fail(ctx, sources[i])
		}
	}
	return discoveryErr
}

func (a *Service) indexConversation(ctx context.Context, cache *search.Store, record model.Session, source search.Source, job search.Job) error {
	write := func(page SessionHistory) error {
		entries := make([]search.Message, 0, len(page.Entries))
		for _, entry := range page.Entries {
			entries = append(entries, search.Message{ID: entry.ID, TurnID: entry.TurnID, Kind: entry.Kind, Text: entry.Text})
		}
		next := ""
		if page.NextCursor != nil {
			next = *page.NextCursor
		}
		return cache.Page(ctx, source, job, entries, next)
	}
	if model.IsACPProvider(source.Provider) {
		if err := a.AppTerminalConflict(record.ID, record.Cwd); err != nil {
			return err
		}
		history, err := a.readACPSessionHistory(ctx, record, true)
		if err != nil {
			return err
		}
		return write(history)
	}
	if model.IsPiProvider(source.Provider) {
		history, err := a.readPiSessionHistory(ctx, record, true)
		if err != nil {
			return err
		}
		return write(history)
	}
	var read func(string) (SessionHistory, error)
	if source.Provider == model.ProviderCodexCloud {
		client, cloud, err := a.openCloudSession(ctx, record.ID)
		if err != nil {
			return err
		}
		read = func(cursor string) (SessionHistory, error) {
			items, next, err := client.Items(ctx, cloud.ThreadID, "", cursor)
			return SessionHistory{Entries: cloudEntries(items), NextCursor: &next}, err
		}
	} else {
		client, err := a.openSessions(ctx)
		if err != nil {
			return err
		}
		defer client.Close()
		native, err := codex.ReadSession(client, record.ID)
		if err != nil {
			return err
		}
		read = func(cursor string) (SessionHistory, error) { return readSessionHistory(client, native, cursor) }
	}
	seen := map[string]bool{job.Cursor: true}
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		page, err := read(job.Cursor)
		if err != nil {
			return err
		}
		if page.NextCursor != nil && *page.NextCursor != "" && seen[*page.NextCursor] {
			return fmt.Errorf("conversation history cursor did not advance")
		}
		if err := write(page); err != nil {
			return err
		}
		if page.NextCursor == nil || *page.NextCursor == "" {
			return nil
		}
		job.Cursor = *page.NextCursor
		seen[job.Cursor] = true
	}
}

func (a *Service) SearchMessagesHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	query := r.URL.Query().Get("q")
	if len([]rune(query)) > 200 {
		httpx.WriteError(w, 400, "搜索内容不能超过 200 字")
		return
	}
	index, err := a.searchIndex()
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	identity := ""
	if a.openCloudSessions != nil {
		hasCloud, _ := a.Execution.Store.HasCodexCloudSessions()
		if hasCloud {
			ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
			if client, e := a.cloudClient(ctx); e == nil {
				identity = client.Identity()
			}
			cancel()
		}
	}
	records, sources, err := a.searchSources(r.Context(), identity, false)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	if r.URL.Query().Get("retry") == "1" {
		if err := index.store.Retry(r.Context(), sources); err != nil {
			httpx.DbError(w, err)
			return
		}
		select {
		case index.wake <- struct{}{}:
		default:
		}
	}
	matches, progress, err := index.store.Query(r.Context(), query, sources)
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	sessions := map[string]model.Session{}
	for _, record := range records {
		sessions[record.ID] = record
	}
	type result struct {
		Session   model.Session `json:"session"`
		TurnID    string        `json:"turn_id"`
		MessageID string        `json:"message_id"`
		Snippet   string        `json:"snippet"`
	}
	results := make([]result, 0, len(matches))
	for _, match := range matches {
		results = append(results, result{sessions[match.Source.ID], match.TurnID, match.Message.ID, match.Snippet})
	}
	index.mu.Lock()
	indexing, incomplete := index.busy, index.error
	index.mu.Unlock()
	httpx.WriteJSON(w, 200, struct {
		Matches    []result        `json:"matches"`
		Progress   search.Progress `json:"progress"`
		Indexing   bool            `json:"indexing"`
		Incomplete bool            `json:"incomplete"`
	}{results, progress, indexing, incomplete})
}
