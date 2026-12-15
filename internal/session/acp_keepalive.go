package session

import (
	"context"
	"strings"
	"sync"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/model"
)

const (
	defaultACPIdleTTL      = 10 * time.Minute
	defaultACPIdleLimit    = 4
	maxACPIdleHistoryBytes = finishedChatBudget / defaultACPIdleLimit
)

type idleACPSession struct {
	provider  string
	sessionID string
	cwd       string
	flagsKey  string
	client    acp.Client
	cancel    context.CancelFunc
	catalog   acp.OptionCatalog
	turnSeq   int
	history   []HistoryEntry // replayed public history through the last completed turn
	timer     *time.Timer
	lastUsed  time.Time
}

// acpSessionPool keeps per-conversation ACP subprocesses warm across turns so
// follow-up turns skip cold backend boot and session/load replay. Parked
// connections are evicted on idle timeout, LRU overflow, flag/cwd changes,
// archival, or service shutdown.
type acpSessionPool struct {
	mu     sync.Mutex
	idle   map[string]*idleACPSession
	reads  map[string]*byte // latest interactive replay allowed to supply a warm connection
	closed bool
	ttl    time.Duration
	limit  int
}

func acpFlagsKey(flags []string) string {
	return strings.Join(flags, "\x00")
}

func (p *acpSessionPool) idleTTL() time.Duration {
	if p.ttl > 0 {
		return p.ttl
	}
	return defaultACPIdleTTL
}

func (p *acpSessionPool) idleLimit() int {
	if p.limit > 0 {
		return p.limit
	}
	return defaultACPIdleLimit
}

// A reader may finish after another reader, turn, archive or terminal launch.
func (p *acpSessionPool) beginRead(id string) *byte {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.reads == nil {
		p.reads = make(map[string]*byte)
	}
	ticket := new(byte)
	p.reads[id] = ticket
	return ticket
}

func (p *acpSessionPool) endRead(id string, ticket *byte) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.reads[id] == ticket {
		delete(p.reads, id)
	}
}

func (p *acpSessionPool) snapshot(id, provider, cwd string) ([]HistoryEntry, acp.OptionCatalog, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	e := p.idle[id]
	if e == nil || e.provider != provider || e.cwd != cwd || !acp.ClientAlive(e.client) {
		return nil, acp.OptionCatalog{}, false
	}
	return append([]HistoryEntry{}, e.history...), e.catalog, true
}

func (p *acpSessionPool) take(sessionID, provider, cwd, flagsKey string) (*idleACPSession, bool) {
	p.mu.Lock()
	delete(p.reads, sessionID)
	entry := p.idle[sessionID]
	if entry != nil {
		delete(p.idle, sessionID)
		if entry.timer != nil {
			entry.timer.Stop()
			entry.timer = nil
		}
	}
	p.mu.Unlock()
	if entry == nil {
		return nil, false
	}
	if entry.provider != provider || entry.cwd != cwd || entry.flagsKey != flagsKey || !acp.ClientAlive(entry.client) {
		closeIdleACPSession(entry)
		return nil, false
	}
	return entry, true
}

func (p *acpSessionPool) park(entry *idleACPSession) { p.parkRead(entry, nil) }

func (p *acpSessionPool) parkRead(entry *idleACPSession, ticket *byte) {
	for _, old := range p.install(entry, ticket) {
		closeIdleACPSession(old)
	}
}

// Transfer ownership under the pool lock. Slow provider cleanup belongs to the
// caller and must run outside both the pool and ChatRun state locks.
func (p *acpSessionPool) install(entry *idleACPSession, ticket *byte) []*idleACPSession {
	if entry == nil || entry.client == nil {
		return nil
	}
	// Oversized histories stay available from native replay on the next turn.
	// Never retain a partial history or close a currently running connection.
	oversized := historyEntriesBytes(entry.history) > maxACPIdleHistoryBytes
	var toClose []*idleACPSession

	p.mu.Lock()
	if p.closed || (ticket != nil && p.reads[entry.sessionID] != ticket) || !acp.ClientAlive(entry.client) {
		p.mu.Unlock()
		return []*idleACPSession{entry}
	}
	delete(p.reads, entry.sessionID)
	if p.idle == nil {
		p.idle = make(map[string]*idleACPSession)
	}
	if prev := p.idle[entry.sessionID]; prev != nil {
		delete(p.idle, entry.sessionID)
		if prev.timer != nil {
			prev.timer.Stop()
			prev.timer = nil
		}
		toClose = append(toClose, prev)
	}
	if oversized {
		p.mu.Unlock()
		return append(toClose, entry)
	}
	limit := p.idleLimit()
	for len(p.idle) >= limit {
		var oldest *idleACPSession
		for _, candidate := range p.idle {
			if oldest == nil || candidate.lastUsed.Before(oldest.lastUsed) {
				oldest = candidate
			}
		}
		if oldest == nil {
			break
		}
		delete(p.idle, oldest.sessionID)
		if oldest.timer != nil {
			oldest.timer.Stop()
			oldest.timer = nil
		}
		toClose = append(toClose, oldest)
	}
	entry.lastUsed = time.Now()
	entry.timer = time.AfterFunc(p.idleTTL(), func() { p.expire(entry) })
	p.idle[entry.sessionID] = entry
	p.mu.Unlock()

	return toClose
}

func (p *acpSessionPool) expire(target *idleACPSession) {
	p.mu.Lock()
	if p.idle[target.sessionID] != target {
		p.mu.Unlock()
		return
	}
	delete(p.idle, target.sessionID)
	target.timer = nil
	p.mu.Unlock()

	closeIdleACPSession(target)
}

func (p *acpSessionPool) evict(sessionID string) {
	p.mu.Lock()
	delete(p.reads, sessionID)
	entry := p.idle[sessionID]
	if entry != nil {
		delete(p.idle, sessionID)
		if entry.timer != nil {
			entry.timer.Stop()
			entry.timer = nil
		}
	}
	p.mu.Unlock()
	if entry != nil {
		closeIdleACPSession(entry)
	}
}

func (p *acpSessionPool) closeAll(ctx context.Context) {
	p.mu.Lock()
	p.closed = true
	entries := make([]*idleACPSession, 0, len(p.idle))
	for id, entry := range p.idle {
		delete(p.idle, id)
		if entry.timer != nil {
			entry.timer.Stop()
			entry.timer = nil
		}
		entries = append(entries, entry)
	}
	p.mu.Unlock()
	if len(entries) == 0 {
		return
	}
	done := make(chan struct{})
	go func() {
		var wg sync.WaitGroup
		for _, entry := range entries {
			wg.Add(1)
			go func(e *idleACPSession) {
				defer wg.Done()
				closeIdleACPSession(e)
			}(entry)
		}
		wg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-ctx.Done():
	}
}

func closeIdleACPSession(entry *idleACPSession) {
	if entry == nil {
		return
	}
	if entry.client != nil {
		acp.CloseSession(entry.client, entry.sessionID, entry.provider != model.ProviderCursor && acp.ClientAlive(entry.client))
	}
	if entry.cancel != nil {
		entry.cancel()
	}
}
