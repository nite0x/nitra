package session

import (
	"context"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/nite0x/nitra/internal/acp"
)

// The original prompt owns the only ACP event reader. Keep it alive until
// every prompt on this turn settles, even if agy replies to the original first.
type agyPromptGroup struct {
	acp.Client
	ctx       context.Context
	run       *ChatRun
	reducer   *acpUpdateReducer
	open      bool // guarded by run.mu
	pending   sync.WaitGroup
	uncertain bool
	delivery  *agySupplement
}

// Native user echoes can precede the RPC reply and the next assistant update.
// Insert the supplement at the echo, or at acknowledgement if agy omits it.
type agySupplement struct {
	input  SteerTurnInput
	shown  bool
	echo   chan struct{}
	text   string
	images []string
}

func (g *agyPromptGroup) observe(update acp.SessionUpdate) {
	d := g.delivery
	if d == nil || d.shown || update.KindName() != "user_message_chunk" {
		return
	}
	text, images := decodeACPContentBlock(update.Content)
	if text != "" {
		if !strings.HasPrefix(d.input.Text, d.text+text) {
			return
		}
		d.text += text
	}
	d.images = append(d.images, images...)
	if d.text == d.input.Text && slices.Equal(d.images, d.input.Images) {
		g.show(d)
		close(d.echo)
	}
}

func (g *agyPromptGroup) show(d *agySupplement) {
	if !d.shown {
		g.reducer.startTurn(d.input.Text, d.input.Images, "")
		d.shown = true
	}
}

func (g *agyPromptGroup) Call(ctx context.Context, method string, params, out any) error {
	ctx = acp.WithRequestWritten(ctx, func() {
		g.run.mu.Lock()
		if g.ctx.Err() == nil {
			g.open = true
			g.run.agyPrompts = g
		}
		g.run.mu.Unlock()
	})
	err := g.Client.Call(ctx, method, params, out)
	g.closeWindow()
	g.pending.Wait()
	return err
}

func (g *agyPromptGroup) closeWindow() {
	g.run.mu.Lock()
	g.open = false
	g.run.agyPrompts = nil
	g.run.mu.Unlock()
}

func (a *Service) submitAgySteer(ctx context.Context, run *ChatRun, input SteerTurnInput, fingerprint string) (<-chan error, error) {
	run.mu.Lock()
	defer run.mu.Unlock()
	g := run.agyPrompts
	if g == nil || !g.open || g.ctx.Err() != nil || run.stopRequested || !run.state.Busy || run.state.Status != "running" || len(run.state.Approvals) != 0 || run.state.ID != input.RunID || run.state.TurnID != input.TurnID {
		return nil, conversationFailure(409, "", "当前无法补充，请先处理待确认请求或刷新本轮状态")
	}
	if g.delivery != nil {
		return nil, conversationFailure(409, "", "上一条补充仍在确认，请稍后再发送")
	}
	if err := a.Execution.Store.ReserveInput(ctx, run.session, input.RequestID, fingerprint); err != nil {
		return nil, conversationStorageFailure(err)
	}
	d := &agySupplement{input: input, echo: make(chan struct{})}
	g.delivery = d
	g.pending.Add(1)
	done := make(chan error, 1)
	go func() {
		defer g.pending.Done()
		// An HTTP disconnect must not cancel the prompt or cause a second send.
		type reply struct {
			result acp.PromptResult
			err    error
		}
		replies := make(chan reply, 1)
		go func() {
			var result acp.PromptResult
			err := g.Client.Call(g.ctx, "session/prompt", map[string]any{"sessionId": run.session, "prompt": acpPromptBlocks(input.Text, input.Images)}, &result)
			replies <- reply{result, err}
		}()
		var response *reply
		select {
		case <-d.echo:
			// A complete native echo confirms delivery before generation finishes.
		case r := <-replies:
			response = &r
			if r.err != nil || r.result.StopReason == "cancelled" {
				select {
				case <-d.echo: // Delivery remains confirmed even if generation fails.
				default:
					run.mu.Lock()
					g.uncertain = true
					g.delivery = nil
					run.mu.Unlock()
					done <- uncertainAgySteer()
					return
				}
			}
		}
		saveCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		err := a.Execution.Store.AcceptInput(saveCtx, run.session, input.RequestID)
		run.change(func(s *ChatState) {
			g.show(d)
			s.Entries = g.reducer.entries()
			s.AcceptedInputs = append(s.AcceptedInputs, input.RequestID)
		})
		if err != nil {
			done <- conversationStorageFailure(err)
		} else {
			done <- nil
		}
		if response == nil {
			<-replies
		}
		run.mu.Lock()
		g.delivery = nil
		run.mu.Unlock()
	}()
	return done, nil
}

func uncertainAgySteer() error {
	return conversationFailure(409, "input_uncertain", "补充消息未确认，请检查历史后再操作；草稿已保留")
}
