package codex

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"time"

	"github.com/nite0x/nitra/internal/platform"
)

// SessionPool shares one metadata app-server across HTTP requests. Leases have
// independent deadlines; closing a lease never stops another request or turn.
// CLI replacements take effect on the next Open, draining the old leases.
// Interactive turns still use their separate shared-daemon connections.
type SessionPool struct {
	mu       sync.Mutex
	wire     *liveWire
	identity []runtimeFile
	leases   map[*liveWire]int
	closed   bool
	retryAt  time.Time
	delay    time.Duration
	lastErr  error
}

func NewSessionPool() *SessionPool { return &SessionPool{leases: map[*liveWire]int{}} }

// Inspect files rather than executing --version on every metadata request.
// Stat follows installer symlinks and also detects atomic/in-place replacements.
type runtimeFile struct {
	path string
	info os.FileInfo
}

func runtimeFiles(cmd *exec.Cmd) []runtimeFile {
	paths := []string{cmd.Path}
	if entry := commandLocation(cmd); entry != cmd.Path {
		paths = append(paths, entry)
	}
	// npm may replace its native payload without changing the JS launcher.
	entry := commandLocation(cmd)
	if resolved, err := filepath.EvalSymlinks(entry); err == nil {
		entry = resolved
	}
	if filepath.Base(entry) == "codex.js" {
		paths = append(paths, filepath.Join(filepath.Dir(entry), "..", "package.json"))
	}
	files := make([]runtimeFile, 0, len(paths))
	for _, path := range paths {
		info, _ := os.Stat(path)
		files = append(files, runtimeFile{path, info})
	}
	return files
}

func sameRuntime(left, right []runtimeFile) bool {
	if len(left) != len(right) {
		return false
	}
	for i, a := range left {
		b := right[i]
		if a.path != b.path {
			return false
		}
		if a.info == nil || b.info == nil {
			if a.info != nil || b.info != nil {
				return false
			}
			continue
		}
		if !os.SameFile(a.info, b.info) || a.info.Size() != b.info.Size() || !a.info.ModTime().Equal(b.info.ModTime()) || a.info.Mode() != b.info.Mode() {
			return false
		}
	}
	return true
}

func (p *SessionPool) Open(ctx context.Context) (SessionClient, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return nil, fmt.Errorf("Codex 对话查询已关闭")
	}
	processCtx, processCancel := context.WithCancel(context.Background())
	retained := false
	defer func() {
		if !retained {
			processCancel()
		}
	}()
	cmd := Command(processCtx, "app-server")
	identity := runtimeFiles(cmd)
	if p.wire != nil && !sameRuntime(p.identity, identity) {
		old := p.wire
		p.wire = nil
		// Existing requests finish on their original runtime. Active turns
		// use the independent shared daemon and are never restarted here.
		if p.leases[old] == 0 {
			old.Close()
			delete(p.leases, old)
		}
		p.retryAt, p.delay = time.Time{}, 0
	}
	if p.wire != nil && p.wire.ctx.Err() != nil {
		p.wire.Close()
		delete(p.leases, p.wire)
		p.wire = nil
		p.failed(fmt.Errorf("Codex 对话连接已断开"))
	}
	if p.wire == nil {
		if time.Now().Before(p.retryAt) {
			return nil, p.lastErr
		}
		// A request deadline bounds initialization without tying the retained
		// child to that request after initialization succeeds.
		stop := context.AfterFunc(ctx, processCancel)
		platform.HideCommand(cmd)
		client, err := StartWire(processCtx, cmd)
		stop()
		if err != nil || ctx.Err() != nil {
			processCancel()
			if client != nil {
				client.Close()
			}
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			p.failed(err)
			return nil, err
		}
		p.wire = client.(*liveWire)
		retained = true
		p.identity = identity
		p.leases[p.wire] = 0
		p.delay = 0
		// Metadata callers do not subscribe to events. Drain unsolicited
		// notifications so a retained process never blocks its response reader.
		go func() {
			defer processCancel()
			for range client.Events() {
			}
		}()
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	wire := p.wire
	p.leases[wire]++
	context.AfterFunc(ctx, func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		if count, ok := p.leases[wire]; ok {
			p.leases[wire] = count - 1
			if count == 1 && wire != p.wire {
				wire.Close()
				delete(p.leases, wire)
			}
		}
	})
	return &sessionLease{wire: p.wire, ctx: ctx, cancel: cancel}, nil
}

func (p *SessionPool) failed(err error) {
	if p.delay == 0 {
		p.delay = 5 * time.Second
	} else {
		p.delay = min(p.delay*2, time.Minute)
	}
	p.lastErr, p.retryAt = err, time.Now().Add(p.delay)
}

func (p *SessionPool) Close() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.closed = true
	for wire := range p.leases {
		wire.Close()
	}
	p.leases = nil
	p.wire = nil
}

type sessionLease struct {
	wire   *liveWire
	ctx    context.Context
	cancel context.CancelFunc
}

func (c *sessionLease) Call(method string, params any, result any) error {
	if err := c.ctx.Err(); err != nil {
		return err
	}
	return c.wire.Call(c.ctx, method, params, result)
}

func (c *sessionLease) Close() { c.cancel() }
