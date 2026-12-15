package session

import (
	"context"
	"errors"
	"time"

	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
)

var errAgyListPending = errors.New("Antigravity 正在后台读取会话列表，当前显示已保存的对话")

type agyListJob struct {
	done   chan struct{}
	cancel context.CancelFunc
	found  map[string]model.Session
	err    error
	until  time.Time
}

// A cold agy list can spend 90 seconds refreshing cloud metadata. All scopes
// share one environment-wide discovery. A disconnected pane only stops waiting.
func (a *Service) listAgy(ctx context.Context, scope sessionScope, force, interactive bool) (map[string]model.Session, error) {
	if a.Execution.Remote != nil {
		return nil, nil
	}
	a.catalogMu.Lock()
	if a.agyListClosed {
		a.catalogMu.Unlock()
		return nil, errChatClosing
	}
	j := a.agyList
	if j != nil {
		select {
		case <-j.done:
			if force || time.Now().After(j.until) {
				j = nil
			}
		default:
		}
	}
	if j == nil {
		worker, cancel := context.WithCancel(context.WithoutCancel(ctx))
		j = &agyListJob{done: make(chan struct{}), cancel: cancel}
		a.agyList = j
		go func(job *agyListJob) {
			defer cancel()
			t := time.Now()
			job.found, job.err = a.discoverACP(worker, model.ProviderAgy, sessionScope{}, 2*time.Minute)
			job.until = time.Now().Add(max(30*time.Second, 2*time.Since(t)))
			httpx.RequestLogger(worker).Debug("Antigravity list finished", "duration_ms", time.Since(t).Milliseconds(), "sessions", len(job.found), "ok", job.err == nil)
			close(job.done)
		}(j)
	}
	a.catalogMu.Unlock()
	var timeout <-chan time.Time
	if interactive {
		t := time.NewTimer(300 * time.Millisecond)
		defer t.Stop()
		timeout = t.C
	}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-timeout:
		return nil, errAgyListPending
	case <-j.done:
		filtered := make(map[string]model.Session)
		for id, r := range j.found {
			if scope.includes(id, r.Cwd) {
				filtered[id] = r
			}
		}
		return filtered, j.err
	}
}

func (a *Service) closeAgyList() {
	a.catalogMu.Lock()
	a.agyListClosed = true
	j := a.agyList
	a.catalogMu.Unlock()
	if j != nil {
		j.cancel()
		<-j.done
	}
}
