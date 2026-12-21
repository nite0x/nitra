package session

import (
	"context"
	"errors"

	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/platform"
)

// DelegationScope is supplied by the host only. It is never decoded from a
// conversation request. Native resume must use the exact original checkout.
type DelegationScope struct {
	Provider, ProjectID, Directory, Branch string
	Access, PreviousAccess                 string
}

type delegationKey struct{}

func WithDelegation(ctx context.Context, scope DelegationScope) context.Context {
	return context.WithValue(ctx, delegationKey{}, scope)
}

func investigation(ctx context.Context) bool {
	scope, ok := ctx.Value(delegationKey{}).(DelegationScope)
	return ok && scope.Access == model.SessionBindingRead
}

func (scope DelegationScope) checkBindings(bindings []model.SessionProjectBinding) error {
	if len(bindings) != 1 || bindings[0].Role != model.SessionBindingPrimary ||
		bindings[0].ProjectID != scope.ProjectID || !platform.SameWorkspacePath(bindings[0].Directory, scope.Directory) {
		return errors.New("PERMISSION_DENIED: 原对话的目录授权已变化，请打开对话核对")
	}
	return nil
}

// Run under the same session control lease as StartTurn so a concurrent UI
// binding change cannot slip between the grant check and provider admission.
func (a *Service) applyDelegationScope(ctx context.Context, record model.Session, plan *model.LaunchPlan, scope DelegationScope) error {
	if record.NitraAssistant || model.NormalizeProvider(record.Provider) != scope.Provider ||
		!plan.ManagedBindings || len(record.AdditionalDirectories) != 0 || a.Execution.ReadOnlySessions {
		return errors.New("PERMISSION_DENIED: 原对话已变化或不可用")
	}
	if err := scope.checkBindings(plan.Bindings); err != nil {
		return err
	}
	b := plan.Bindings[0]
	current, err := a.validateStoredBinding(ctx, b, false)
	if err != nil {
		return err
	}
	if current.Branch != scope.Branch {
		return errors.New("TARGET_CHANGED: 工作树分支已变化")
	}
	if b.Access == scope.Access {
		return nil
	}
	if b.Access != scope.PreviousAccess || !model.CapabilitiesForProvider(scope.Provider).DynamicDirectoryAccess {
		return errors.New("PERMISSION_DENIED: 目录授权已变化或此引擎无法切换权限，请打开原对话核对")
	}
	if err := a.checkBindingMutation(ctx, record); err != nil {
		return err
	}
	// savedSessionPlan has already revalidated the registered repository, each
	// canonical path and checkout membership under this lease.
	b.Access = scope.Access
	if _, err := a.Execution.Store.BindSessionDirectory(b); err != nil {
		return err
	}
	plan.Bindings[0] = b
	return nil
}
