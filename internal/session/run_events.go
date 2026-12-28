package session

import (
	"fmt"
	"net/http"
	"sync"
	"time"

	"github.com/nite0x/nitra/internal/httpx"
)

// A shared generation wakes all viewers on mutations. An invalidation has
// no private data and no ordering semantics: readers fetch the latest state.
type runChanges struct {
	mu      sync.Mutex
	changed chan struct{}
}

func (c *runChanges) listen() <-chan struct{} {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.changed == nil {
		c.changed = make(chan struct{})
	}
	return c.changed
}
func (c *runChanges) notify() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.changed != nil {
		close(c.changed)
		c.changed = nil
	}
}

func (a *Service) RunEventsHandler(w http.ResponseWriter, r *http.Request) {
	if _, ok := w.(http.Flusher); !ok {
		httpx.WriteError(w, 500, "浏览器连接不支持实时输出")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("X-Accel-Buffering", "no")
	controller := http.NewResponseController(w)
	defer func() { _ = controller.SetWriteDeadline(time.Time{}) }()
	heartbeat := time.NewTicker(chatStreamHeartbeat)
	defer heartbeat.Stop()
	message := "data: 1\n\n"
	for {
		changed := a.runEvents.listen()
		_ = controller.SetWriteDeadline(time.Now().Add(chatWriteTimeout))
		if _, err := fmt.Fprint(w, message); err != nil || controller.Flush() != nil {
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-a.streamShutdown:
			return
		case <-heartbeat.C:
			message = ": keepalive\n\n"
		case <-changed:
			// Coalesce concurrent agent deltas, including changes during the delay.
			select {
			case <-r.Context().Done():
				return
			case <-a.streamShutdown:
				return
			case <-time.After(350 * time.Millisecond):
			}
			message = "data: 1\n\n"
		}
	}
}

// NotifyRunChange refreshes the same run feed when host-owned metadata
// changes independently of a provider event.
func (a *Service) NotifyRunChange() { a.runEvents.notify() }
