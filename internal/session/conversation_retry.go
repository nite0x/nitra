package session

import (
	"context"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/apitypes"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
)

// Keep only ordinary user text, for the lifetime of the existing chat cache.
// Never reconstruct a prompt from a title, tool output, or a suggested command.
type retryPrompt struct {
	text, permission string
	managed          bool
	grants           map[string]retryGrant
	additional       []string
}

type retryGrant struct {
	project, branch, role, access string
}

func retryGrants(plan model.LaunchPlan) map[string]retryGrant {
	grants := make(map[string]retryGrant, len(plan.Bindings))
	for _, b := range plan.Bindings {
		grants[b.Directory] = retryGrant{b.ProjectID, b.Branch, b.Role, b.Access}
	}
	return grants
}

func (run *ChatRun) rememberPrompt(plan model.LaunchPlan, text string, images []string) {
	if len(images) != 0 || strings.TrimSpace(text) == "" || len(text) > 64000 ||
		strings.HasPrefix(run.state.ID, "task-") || strings.HasPrefix(run.state.ID, "bot-") || plan.NitraAssistant {
		return
	}
	run.retryInput = &retryPrompt{
		text: text, permission: plan.Permission, managed: plan.ManagedBindings,
		grants: retryGrants(plan), additional: slices.Clone(plan.AdditionalDirectories),
	}
}

func (run *ChatRun) canRetryLocked() bool {
	return run.retryInput != nil && !run.state.Busy && !run.stopRequested && run.state.Status == "failed"
}

// Initial provider starts may use generated binding IDs or a different binding
// order. Compare the effective grants, not their incidental storage metadata.
func (run *ChatRun) matchesRetryPlan(ctx context.Context, plan model.LaunchPlan) bool {
	if branch := run.monitor.branch; branch != "" {
		ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		current, err := execution.Git(ctx, plan.Cwd, "symbolic-ref", "--short", "HEAD")
		if err != nil || strings.TrimSpace(current) != branch {
			return false
		}
	}
	p := run.retryInput
	return !plan.NitraAssistant && run.cwd == plan.Cwd && p.managed == plan.ManagedBindings &&
		(plan.Permission == p.permission || run.settings.Permission != "" && plan.Permission == run.settings.Permission) &&
		maps.Equal(p.grants, retryGrants(plan)) &&
		(p.managed || slices.Equal(p.additional, plan.AdditionalDirectories))
}

func (a *Service) ChatRetryHandler(w http.ResponseWriter, r *http.Request) {
	var input apitypes.RunCommandRequest
	if !httpx.Decode(w, r, &input) {
		return
	}
	state, status, err := a.retryTurn(r.Context(), r.PathValue("session"), input.RunID)
	if err != nil {
		writeConversationError(w, err)
		return
	}
	httpx.WriteJSON(w, status, state)
}

func (a *Service) retryTurn(ctx context.Context, session, id string) (ChatState, int, error) {
	// Keep the same control lease from the identity check through admission.
	// Once admitted, a second click names the replaced run and is rejected.
	release := a.lockSessionControl(session)
	defer release()
	previous, err := a.controllableRun(ctx, session, id)
	if err != nil {
		return ChatState{}, 0, err
	}
	previous.mu.Lock()
	allowed := previous.canRetryLocked()
	previous.mu.Unlock()
	if !allowed {
		return ChatState{}, 0, conversationFailure(409, "retry_unavailable", "此轮不可重试，请打开原对话查看")
	}
	input := StartTurnInput{RequestID: model.NewID(), Text: previous.retryInput.text, Settings: previous.settings}
	return a.startTurnLocked(ctx, session, input, previous)
}
