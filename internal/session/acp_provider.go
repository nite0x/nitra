package session

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/agy"
	"github.com/nite0x/nitra/internal/cursor"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/opencode"
)

func (a *Service) openACP(ctx context.Context, provider string, flags ...string) (acp.Client, acp.InitializeResult, error) {
	switch provider {
	case model.ProviderCursor:
		if a.openCursor == nil {
			return nil, acp.InitializeResult{}, fmt.Errorf("Cursor Agent 不可用")
		}
		return a.openCursor(ctx, flags...)
	case model.ProviderOpenCode:
		if a.openOpenCode == nil {
			return nil, acp.InitializeResult{}, fmt.Errorf("OpenCode 不可用")
		}
		c, init, err := a.openOpenCode(ctx, flags...)
		if err == nil {
			supported := int32(1)
			if init.AgentCapabilities.SessionCapabilities.SupportsFork() {
				supported = 2
			}
			a.openCodeFork.Store(supported)
		}
		return c, init, err
	default:
		c, init, err := a.openAgy(ctx, flags...)
		if err == nil {
			supported := int32(1)
			if init.AgentCapabilities.SessionCapabilities.SupportsFork() {
				supported = 2
			}
			a.agyFork.Store(supported)
		}
		return c, init, err
	}
}
func (a *Service) providerCapabilities(provider string) model.ProviderCapabilities {
	caps := model.CapabilitiesForProvider(provider)
	switch model.NormalizeProvider(provider) {
	case model.ProviderAgy:
		caps.Steer = a.Execution.Remote == nil
		caps.Fork = a.Execution.Remote == nil && a.agyFork.Load() == 2
	case model.ProviderOpenCode:
		caps.Steer = a.Execution.Remote == nil
		caps.Fork = a.Execution.Remote == nil && a.openCodeFork.Load() == 2
	case model.ProviderPi:
		caps.Steer = a.Execution.Remote == nil
		caps.Fork = a.Execution.Remote == nil
	}
	return caps
}

func (a *Service) acpFlags(provider, permission string, directories []string) []string {
	switch provider {
	case model.ProviderCursor:
		return cursor.ACPFlagsForPermission(permission, directories)
	case model.ProviderOpenCode:
		return opencode.ACPFlagsForPermission(permission, directories)
	default:
		return agy.ACPFlagsForPermission(permission, directories)
	}
}
func acpLoginAdvice(provider string) string {
	switch provider {
	case model.ProviderCursor:
		return "Cursor 尚未登录，请先在终端运行 cursor-agent login 完成登录"
	case model.ProviderOpenCode:
		return "OpenCode 尚未登录，请先在终端运行 opencode auth login 完成认证"
	default:
		return "Antigravity 尚未登录，请先在终端运行 agy 或 agy acp --login 完成登录"
	}
}
func (a *Service) acpCatalogFromSetup(provider string, setup acp.SessionSetupResult) acp.OptionCatalog {
	switch provider {
	case model.ProviderCursor, model.ProviderOpenCode:
		return acp.CatalogFromSetup(setup)
	default:
		return agy.CatalogFromSetup(setup)
	}
}
func (a *Service) openCodeOptionsCatalog(ctx context.Context, refresh bool) (acp.OptionCatalog, error) {
	fallback := acp.OptionCatalog{Models: []model.ChatModel{}, Modes: append([]string(nil), opencode.DefaultModes...)}
	if a.Execution.Remote != nil {
		return fallback, fmt.Errorf("暂不支持在远端 WSL 环境运行 OpenCode 对话")
	}
	a.openCodeCatalogMu.Lock()
	defer a.openCodeCatalogMu.Unlock()
	cached := a.openCodeCatalog
	if cached != nil && !refresh {
		return *cached, nil
	}
	catalog, err := opencode.DiscoverCatalog(ctx, func(ctx context.Context, flags ...string) (acp.Client, acp.InitializeResult, error) {
		return a.openACP(ctx, model.ProviderOpenCode, flags...)
	})
	if err != nil {
		if cached != nil {
			return *cached, err
		}
		return fallback, err
	}
	fallback = catalog
	a.openCodeCatalog = &fallback
	return fallback, nil
}
func (a *Service) OpenCodeDiagnosticsHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if a.Execution.Remote != nil {
		var report opencode.Diagnostics
		if err := a.Execution.Remote.Call(ctx, execution.Request{Op: "opencode-diagnostics"}, &report); err != nil {
			httpx.WriteError(w, 503, "无法在远端环境执行 OpenCode 检测："+err.Error())
			return
		}
		httpx.WriteJSON(w, 200, report)
		return
	}
	httpx.WriteJSON(w, 200, opencode.Diagnose(ctx, a.openOpenCode))
}
func (a *Service) cursorOptionsCatalog(ctx context.Context, refresh bool) (acp.OptionCatalog, error) {
	fallback := acp.OptionCatalog{Models: []model.ChatModel{}, Modes: []string{"agent", "plan", "ask"}}
	if a.Execution.Remote != nil {
		return fallback, fmt.Errorf("暂不支持在远端 WSL 环境运行 Cursor 对话")
	}
	a.cursorCatalogMu.Lock()
	defer a.cursorCatalogMu.Unlock()
	cached := a.cursorCatalog
	if cached != nil && !refresh {
		return *cached, nil
	}
	catalog, err := cursor.DiscoverCatalog(ctx, a.openCursor)
	if err != nil {
		if cached != nil {
			return *cached, err
		}
		return fallback, err
	}
	fallback = catalog
	a.cursorCatalog = &fallback
	return fallback, nil
}
func (a *Service) CursorDiagnosticsHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if a.Execution.Remote != nil {
		var report cursor.Diagnostics
		if err := a.Execution.Remote.Call(ctx, execution.Request{Op: "cursor-diagnostics"}, &report); err != nil {
			httpx.WriteError(w, 503, "无法在远端环境执行 Cursor 检测："+err.Error())
			return
		}
		httpx.WriteJSON(w, 200, report)
		return
	}
	httpx.WriteJSON(w, 200, cursor.Diagnose(ctx, a.openCursor))
}
