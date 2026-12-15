package codex

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

type Event struct {
	Sequence uint64          `json:"-"`
	ID       json.RawMessage `json:"id"`
	Method   string          `json:"method"`
	Params   json.RawMessage `json:"params"`
}
type liveResponse struct {
	Sequence uint64
	Result   json.RawMessage
	Err      error
}
type LiveClient interface {
	Call(context.Context, string, any, any) error
	Reply(json.RawMessage, any) error
	Events() <-chan Event
	Close()
}
type liveWire struct {
	cmd      *exec.Cmd
	in       io.WriteCloser
	conn     *websocket.Conn
	cancel   context.CancelFunc
	ctx      context.Context
	mu       sync.Mutex
	writeMu  sync.Mutex
	pending  map[string]chan liveResponse
	sequence int
	received uint64
	updates  chan Event
	once     sync.Once
}

func OpenLive(ctx context.Context) (LiveClient, error) {
	conn, err := DialDaemon(ctx)
	if err != nil {
		return nil, err
	}
	return StartWebSocket(ctx, conn)
}

func verifyDaemonSessions(ctx context.Context, conn *websocket.Conn) error {
	live, err := StartWebSocket(ctx, conn)
	if err != nil {
		return err
	}
	defer live.Close()
	var page SessionPage
	return live.Call(ctx, "thread/list", map[string]any{"limit": 1}, &page)
}

// A terminal bridge forwards the TUI handshake itself; sidebar clients initialize here.
func DialDaemon(ctx context.Context) (*websocket.Conn, error) {
	// CLI sessions and the web client must use the same runtime. An isolated
	// `codex app-server` cannot report whether a terminal owns an active turn.
	socket, err := daemonSocketPath(ctx, Command)
	if err != nil {
		return nil, err
	}
	return dialDaemonSocket(ctx, socket)
}

func daemonSocketPath(ctx context.Context, command func(context.Context, ...string) *exec.Cmd) (string, error) {
	startup, endStartup := context.WithTimeout(ctx, 20*time.Second)
	raw, err := diagnosticOutput(command(startup, "app-server", "daemon", "start"))
	err = errors.Join(startup.Err(), err)
	endStartup()
	if err != nil {
		return "", fmt.Errorf("启动 Codex 共享后台失败（daemon start）：%w", err)
	}
	var daemon struct {
		SocketPath string `json:"socketPath"`
	}
	if json.Unmarshal(raw, &daemon) == nil && filepath.IsAbs(daemon.SocketPath) {
		return daemon.SocketPath, nil
	}
	// Older CLIs do not include the socket in the start response. Give the
	// fallback its own budget so a slow startup cannot exhaust the query.
	versionCtx, endVersion := context.WithTimeout(ctx, 10*time.Second)
	raw, err = diagnosticOutput(command(versionCtx, "app-server", "daemon", "version"))
	err = errors.Join(versionCtx.Err(), err)
	endVersion()
	if err != nil {
		return "", fmt.Errorf("读取 Codex 共享后台地址失败（daemon version）：%w", err)
	}
	daemon.SocketPath = ""
	if err := json.Unmarshal(raw, &daemon); err != nil {
		return "", fmt.Errorf("读取 Codex 共享后台地址失败：无法解析 daemon version 输出：%w", err)
	}
	if !filepath.IsAbs(daemon.SocketPath) {
		return "", fmt.Errorf("读取 Codex 共享后台地址失败：Codex 未返回可用的共享套接字路径")
	}
	return daemon.SocketPath, nil
}

// Also used by diagnostics: inspect an existing daemon without starting one.
func dialDaemonSocket(ctx context.Context, socket string) (*websocket.Conn, error) {
	if !filepath.IsAbs(socket) {
		return nil, fmt.Errorf("连接 Codex 共享套接字失败：Codex 未返回可用的共享套接字路径")
	}
	info, err := os.Stat(socket)
	if err != nil {
		return nil, fmt.Errorf("连接 Codex 共享套接字失败：%w", err)
	}
	if info.Mode()&os.ModeSocket == 0 {
		return nil, fmt.Errorf("连接 Codex 共享套接字失败：路径不是套接字")
	}
	dialer := websocket.Dialer{HandshakeTimeout: 5 * time.Second, NetDialContext: func(dialCtx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(dialCtx, "unix", socket)
	}}
	conn, _, err := dialer.DialContext(ctx, "ws://localhost/", nil)
	if err != nil {
		return nil, fmt.Errorf("连接 Codex 共享套接字失败：%w", err)
	}
	return conn, nil
}

func StartWebSocket(parent context.Context, conn *websocket.Conn) (LiveClient, error) {
	return StartWebSocketWithCapabilities(parent, conn, map[string]bool{"mcpServerOpenaiFormElicitation": true, "experimentalApi": true})
}

func StartWebSocketWithCapabilities(parent context.Context, conn *websocket.Conn, capabilities any) (LiveClient, error) {
	ctx, cancel := context.WithCancel(parent)
	w := &liveWire{conn: conn, ctx: ctx, cancel: cancel, pending: map[string]chan liveResponse{}, updates: make(chan Event, 256)}
	conn.SetReadLimit(16 << 20)
	go func() { <-ctx.Done(); _ = conn.Close() }()
	go func() {
		defer close(w.updates)
		defer w.failPending()
		defer w.cancel()
		for {
			_, raw, err := conn.ReadMessage()
			if err != nil {
				return
			}
			if !w.dispatch(raw) {
				return
			}
		}
	}()
	initCtx, end := context.WithTimeout(ctx, 10*time.Second)
	defer end()
	params := map[string]any{"clientInfo": map[string]string{"name": "nitra", "version": "0.1.0"}}
	if capabilities != nil {
		params["capabilities"] = capabilities
	}
	if err := w.Call(initCtx, "initialize", params, nil); err != nil {
		w.Close()
		return nil, err
	}
	if err := w.write(map[string]any{"method": "initialized"}); err != nil {
		w.Close()
		return nil, err
	}
	return w, nil
}

func StartWire(parent context.Context, cmd *exec.Cmd) (LiveClient, error) {
	ctx, cancel := context.WithCancel(parent)
	in, err := cmd.StdinPipe()
	if err != nil {
		cancel()
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		in.Close()
		cancel()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		in.Close()
		cancel()
		return nil, err
	}
	w := &liveWire{cmd: cmd, in: in, ctx: ctx, cancel: cancel, pending: map[string]chan liveResponse{}, updates: make(chan Event, 256)}
	go func() { <-ctx.Done(); _ = cmd.Process.Kill() }()
	go w.read(out)
	callCtx, end := context.WithTimeout(ctx, 10*time.Second)
	defer end()
	if err := w.Call(callCtx, "initialize", map[string]any{"clientInfo": map[string]string{"name": "nitra", "version": "0.1.0"}, "capabilities": map[string]bool{"mcpServerOpenaiFormElicitation": true, "experimentalApi": true}}, nil); err != nil {
		w.Close()
		return nil, err
	}
	if err := w.write(map[string]any{"method": "initialized"}); err != nil {
		w.Close()
		return nil, err
	}
	return w, nil
}
func (w *liveWire) Events() <-chan Event { return w.updates }
func (w *liveWire) Close() {
	w.once.Do(func() {
		w.cancel()
		if w.conn != nil {
			_ = w.conn.Close()
		} else {
			_ = w.in.Close()
			_ = w.cmd.Wait()
		}
	})
}
func (w *liveWire) write(value any) error {
	w.writeMu.Lock()
	defer w.writeMu.Unlock()
	if w.conn != nil {
		_ = w.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
		return w.conn.WriteJSON(value)
	}
	return json.NewEncoder(w.in).Encode(value)
}
func (w *liveWire) Reply(id json.RawMessage, result any) error {
	return w.write(map[string]any{"id": id, "result": result})
}
func (w *liveWire) Call(ctx context.Context, method string, params any, result any) error {
	_, err := w.CallOrdered(ctx, method, params, result)
	return err
}
func (w *liveWire) CallOrdered(ctx context.Context, method string, params any, result any) (uint64, error) {
	w.mu.Lock()
	w.sequence++
	id := w.sequence
	key := strconv.Itoa(id)
	response := make(chan liveResponse, 1)
	w.pending[key] = response
	w.mu.Unlock()
	defer func() { w.mu.Lock(); delete(w.pending, key); w.mu.Unlock() }()
	if err := w.write(map[string]any{"id": id, "method": method, "params": params}); err != nil {
		return 0, err
	}
	select {
	case reply := <-response:
		if reply.Err != nil {
			return reply.Sequence, reply.Err
		}
		if result == nil {
			return reply.Sequence, nil
		}
		return reply.Sequence, json.Unmarshal(reply.Result, result)
	case <-ctx.Done():
		return 0, ctx.Err()
	case <-w.ctx.Done():
		return 0, fmt.Errorf("Codex 实时连接已断开")
	}
}
func (w *liveWire) read(out io.Reader) {
	defer close(w.updates)
	defer w.failPending()
	defer w.cancel()
	scanner := bufio.NewScanner(out)
	scanner.Buffer(make([]byte, 4096), 16<<20)
	for scanner.Scan() {
		if !w.dispatch(scanner.Bytes()) {
			return
		}
	}
}
func (w *liveWire) dispatch(raw []byte) bool {
	var message struct {
		Event
		Result json.RawMessage `json:"result"`
		Error  *struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(raw, &message); err != nil {
		return false
	}
	w.received++
	message.Sequence = w.received
	if message.Method != "" {
		select {
		case w.updates <- message.Event:
		case <-w.ctx.Done():
			return false
		}
		return true
	}
	w.mu.Lock()
	waiting := w.pending[string(message.ID)]
	w.mu.Unlock()
	if waiting != nil {
		reply := liveResponse{Result: message.Result, Sequence: w.received}
		if message.Error != nil {
			reply.Err = fmt.Errorf("Codex：%s", message.Error.Message)
		}
		select {
		case waiting <- reply:
		default:
		}
	}
	return true
}
func (w *liveWire) failPending() {
	w.mu.Lock()
	for _, waiting := range w.pending {
		select {
		case waiting <- liveResponse{Err: fmt.Errorf("Codex 实时连接已断开，请重新打开对话检查已保存的进展")}:
		default:
		}
	}
	w.mu.Unlock()
}
