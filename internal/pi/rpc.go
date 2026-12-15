package pi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/nite0x/nitra/internal/platform"
)

const (
	maxFrameBytes       = 64 << 20
	maxEventQueue       = 65536
	stdioExitGrace      = time.Second
	stdioTerminateGrace = 500 * time.Millisecond
	stdioDrainGrace     = 100 * time.Millisecond
)

type RPCError struct {
	Command string
	Message string
}

func (e *RPCError) Error() string {
	if e == nil {
		return ""
	}
	if e.Message != "" {
		return e.Message
	}
	if e.Command != "" {
		return fmt.Sprintf("Pi RPC 命令 %s 失败", e.Command)
	}
	return "Pi RPC 请求失败"
}

type RPCClient interface {
	Call(ctx context.Context, command map[string]any, result any) error
	// Reply sends an extension_ui_response for a pending extension_ui_request ID.
	// This signature matches session.approvalConnection so Nitra's approval handler
	// can answer Pi extension dialogs directly.
	Reply(id json.RawMessage, payload any) error
	Events() <-chan Event
	Alive() bool
	Close()
}

type OpenRPCFunc func(ctx context.Context, cwd string, extraArgs ...string) (RPCClient, error)

type rpcResponse struct {
	Data json.RawMessage
	Err  error
}

type stdioClient struct {
	cmd        *exec.Cmd
	in         io.WriteCloser
	out        io.ReadCloser
	stderr     io.ReadCloser
	shutdown   chan struct{}
	done       chan struct{}
	waitDone   chan struct{}
	readDone   chan struct{}
	stderrDone chan struct{}
	cancel     context.CancelFunc
	ctx        context.Context

	mu          sync.Mutex
	writeGate   chan struct{}
	seq         int
	pending     map[string]chan rpcResponse
	stderrTail  bytes.Buffer
	terminalErr error

	eventMu     sync.Mutex
	eventQueue  []Event
	eventWake   chan struct{}
	eventClosed bool
	events      chan Event
	once        sync.Once
}

func OpenRPC(ctx context.Context, cwd string, extraArgs ...string) (RPCClient, error) {
	bin, _ := ResolveBinary()
	if bin == "" {
		return nil, ErrNotInstalled
	}
	args := append([]string{"--mode", "rpc"}, extraArgs...)
	cmd := exec.CommandContext(ctx, bin, args...)
	if strings.TrimSpace(cwd) != "" {
		cmd.Dir = cwd
	}
	platform.HideCommand(cmd)
	return StartRPC(ctx, cmd)
}

func StartRPC(parent context.Context, cmd *exec.Cmd) (RPCClient, error) {
	if err := parent.Err(); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(parent)
	cmd.Cancel = nil
	cmd.WaitDelay = 0

	in, err := cmd.StdinPipe()
	if err != nil {
		cancel()
		return nil, err
	}
	out, outWriter, err := os.Pipe()
	if err != nil {
		_ = in.Close()
		cancel()
		return nil, err
	}
	stderr, stderrWriter, err := os.Pipe()
	if err != nil {
		_ = in.Close()
		_ = out.Close()
		_ = outWriter.Close()
		cancel()
		return nil, err
	}
	c := &stdioClient{
		cmd:        cmd,
		in:         in,
		out:        out,
		stderr:     stderr,
		shutdown:   make(chan struct{}),
		done:       make(chan struct{}),
		waitDone:   make(chan struct{}),
		readDone:   make(chan struct{}),
		stderrDone: make(chan struct{}),
		cancel:     cancel,
		ctx:        ctx,
		pending:    map[string]chan rpcResponse{},
		writeGate:  make(chan struct{}, 1),
		eventWake:  make(chan struct{}, 1),
		events:     make(chan Event, 256),
	}
	stderrTarget := cmd.Stderr
	if stderrTarget == nil {
		stderrTarget = &cappedBuffer{buf: &c.stderrTail, mu: &c.mu, limit: 8192}
	}
	cmd.Stdout, cmd.Stderr = outWriter, stderrWriter
	err = cmd.Start()
	_ = outWriter.Close()
	_ = stderrWriter.Close()
	if err != nil {
		_ = in.Close()
		_ = out.Close()
		_ = stderr.Close()
		cancel()
		return nil, fmt.Errorf("启动 Pi RPC 失败：%w", err)
	}
	go func() {
		defer close(c.stderrDone)
		_, _ = io.Copy(stderrTarget, stderr)
	}()
	go func() {
		_ = cmd.Wait()
		close(c.waitDone)
	}()
	go c.pumpEvents()
	go c.readLoop(out)
	go c.manageProcess()
	return c, nil
}

func (c *stdioClient) Events() <-chan Event { return c.events }
func (c *stdioClient) Alive() bool          { return c.ctx.Err() == nil }

func (c *stdioClient) Close() {
	c.requestClose()
	<-c.done
}

func (c *stdioClient) requestClose() {
	c.once.Do(func() { close(c.shutdown) })
}

func (c *stdioClient) manageProcess() {
	defer close(c.done)
	select {
	case <-c.shutdown:
	case <-c.ctx.Done():
	case <-c.waitDone:
		waitDrain(c.readDone)
	}
	c.cancel()
	// Pi shuts down cleanly on stdin EOF.
	_ = c.in.Close()
	grace := time.NewTimer(stdioExitGrace)
	select {
	case <-c.waitDone:
	case <-grace.C:
	}
	grace.Stop()
	if c.cmd.Process != nil {
		_ = c.cmd.Process.Kill()
	}
	<-c.waitDone
	waitDrain(c.readDone)
	waitDrain(c.stderrDone)
	_ = c.out.Close()
	_ = c.stderr.Close()
	<-c.readDone
	<-c.stderrDone
}

func waitDrain(done <-chan struct{}) {
	t := time.NewTimer(stdioDrainGrace)
	defer t.Stop()
	select {
	case <-done:
	case <-t.C:
	}
}

func (c *stdioClient) writeContext(ctx context.Context, payload any) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	select {
	case c.writeGate <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	case <-c.ctx.Done():
		return c.closedError()
	}
	defer func() { <-c.writeGate }()
	if err := ctx.Err(); err != nil {
		return err
	}
	if c.ctx.Err() != nil {
		return c.closedError()
	}
	stop := context.AfterFunc(ctx, func() {
		c.cancel()
		c.requestClose()
		_ = c.in.Close()
	})
	defer stop()
	_, err = c.in.Write(append(raw, '\n'))
	if err != nil {
		c.cancel()
		c.requestClose()
		if ctx.Err() != nil {
			return ctx.Err()
		}
	}
	return err
}

func (c *stdioClient) Call(ctx context.Context, command map[string]any, result any) error {
	c.mu.Lock()
	c.seq++
	id := "req-" + strconv.Itoa(c.seq)
	ch := make(chan rpcResponse, 1)
	c.pending[id] = ch
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
	}()

	payload := make(map[string]any, len(command)+1)
	for k, v := range command {
		payload[k] = v
	}
	payload["id"] = id
	if err := c.writeContext(ctx, payload); err != nil {
		return err
	}
	decode := func(resp rpcResponse) error {
		if resp.Err != nil {
			return resp.Err
		}
		if result == nil || len(resp.Data) == 0 || string(resp.Data) == "null" {
			return nil
		}
		return json.Unmarshal(resp.Data, result)
	}
	select {
	case resp := <-ch:
		return decode(resp)
	case <-ctx.Done():
		return ctx.Err()
	case <-c.ctx.Done():
		select {
		case resp := <-ch:
			return decode(resp)
		default:
		}
		return c.closedError()
	}
}

func (c *stdioClient) Reply(id json.RawMessage, payload any) error {
	var idStr string
	if json.Unmarshal(id, &idStr) != nil {
		idStr = strings.TrimSpace(string(id))
	}
	msg := map[string]any{
		"type": "extension_ui_response",
		"id":   idStr,
	}
	if fields, ok := payload.(map[string]any); ok {
		for k, v := range fields {
			msg[k] = v
		}
	}
	return c.writeContext(c.ctx, msg)
}

func (c *stdioClient) closedError() error {
	c.mu.Lock()
	detail := strings.TrimSpace(c.stderrTail.String())
	terminalErr := c.terminalErr
	c.mu.Unlock()
	if terminalErr != nil {
		return terminalErr
	}
	if detail != "" {
		lines := strings.Split(detail, "\n")
		for i := len(lines) - 1; i >= 0; i-- {
			line := strings.TrimSpace(lines[i])
			if line != "" {
				return fmt.Errorf("Pi RPC 连接已断开：%s", line)
			}
		}
	}
	return errors.New("Pi RPC 连接已断开")
}

func (c *stdioClient) enqueueEvent(ev Event) {
	c.eventMu.Lock()
	overflow := !c.eventClosed && len(c.eventQueue) >= maxEventQueue
	if overflow {
		c.eventClosed = true
	} else if !c.eventClosed {
		c.eventQueue = append(c.eventQueue, ev)
	}
	c.eventMu.Unlock()
	if overflow {
		c.mu.Lock()
		c.terminalErr = errors.New("Pi RPC event queue overflow: connection closed")
		c.mu.Unlock()
		c.cancel()
		c.requestClose()
	}
	select {
	case c.eventWake <- struct{}{}:
	default:
	}
}

func (c *stdioClient) closeEvents() {
	c.eventMu.Lock()
	c.eventClosed = true
	c.eventMu.Unlock()
	select {
	case c.eventWake <- struct{}{}:
	default:
	}
}

func (c *stdioClient) pumpEvents() {
	defer close(c.events)
	for {
		c.eventMu.Lock()
		if len(c.eventQueue) == 0 {
			done := c.eventClosed
			c.eventMu.Unlock()
			if done {
				return
			}
			<-c.eventWake
			continue
		}
		batch := c.eventQueue
		c.eventQueue = nil
		c.eventMu.Unlock()
		for _, ev := range batch {
			select {
			case c.events <- ev:
			case <-c.ctx.Done():
				return
			}
		}
	}
}

func (c *stdioClient) readLoop(out io.Reader) {
	defer close(c.readDone)
	defer c.closeEvents()
	defer c.failPending()
	defer c.requestClose()

	// Pi RPC framing splits strictly on LF (\n) with optional preceding CR.
	reader := bufio.NewReaderSize(out, 64*1024)
	for {
		raw, err := readLFLine(reader, maxFrameBytes)
		if err != nil {
			if errors.Is(err, errFrameTooLarge) {
				continue
			}
			return
		}
		raw = bytes.TrimSpace(raw)
		if len(raw) == 0 || raw[0] != '{' {
			continue
		}
		var frame struct {
			Type    string          `json:"type"`
			ID      string          `json:"id"`
			Command string          `json:"command"`
			Success bool            `json:"success"`
			Error   string          `json:"error"`
			Data    json.RawMessage `json:"data"`
		}
		if json.Unmarshal(raw, &frame) != nil {
			continue
		}
		if frame.Type == "response" {
			if frame.ID == "" {
				continue
			}
			c.mu.Lock()
			waiter := c.pending[frame.ID]
			c.mu.Unlock()
			if waiter == nil {
				continue
			}
			resp := rpcResponse{Data: frame.Data}
			if !frame.Success {
				resp.Err = &RPCError{Command: frame.Command, Message: frame.Error}
			}
			select {
			case waiter <- resp:
			default:
			}
			continue
		}
		cp := make([]byte, len(raw))
		copy(cp, raw)
		c.enqueueEvent(Event{Type: frame.Type, Raw: cp})
	}
}

func (c *stdioClient) failPending() {
	err := c.closedError()
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, ch := range c.pending {
		select {
		case ch <- rpcResponse{Err: err}:
		default:
		}
		delete(c.pending, k)
	}
}

var errFrameTooLarge = errors.New("Pi RPC frame exceeds limit")

func readLFLine(reader *bufio.Reader, limit int) ([]byte, error) {
	var line []byte
	oversized := false
	for {
		part, err := reader.ReadSlice('\n')
		if len(line)+len(part) > limit {
			oversized = true
		}
		if !oversized {
			line = append(line, part...)
		}
		if errors.Is(err, bufio.ErrBufferFull) {
			continue
		}
		if oversized {
			return nil, errFrameTooLarge
		}
		if errors.Is(err, io.EOF) && len(line) > 0 {
			return bytes.TrimSuffix(line, []byte("\r")), nil
		}
		line = bytes.TrimSuffix(line, []byte("\n"))
		line = bytes.TrimSuffix(line, []byte("\r"))
		return line, err
	}
}

type cappedBuffer struct {
	buf   *bytes.Buffer
	mu    *sync.Mutex
	limit int
}

func (b *cappedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.buf.Len()+len(p) > b.limit {
		excess := b.buf.Len() + len(p) - b.limit
		if excess >= b.buf.Len() {
			b.buf.Reset()
		} else {
			b.buf.Next(excess)
		}
		if len(p) > b.limit {
			p = p[len(p)-b.limit:]
		}
	}
	_, _ = b.buf.Write(p)
	return len(p), nil
}
