package session

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/agy"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
)

func (a *Service) AgyDiagnosticsHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if a.Execution.Remote != nil {
		var report agy.Diagnostics
		if err := a.Execution.Remote.Call(ctx, execution.Request{Op: "agy-diagnostics"}, &report); err != nil {
			httpx.WriteError(w, 503, "无法在远端环境执行 Antigravity 检测："+err.Error())
			return
		}
		httpx.WriteJSON(w, 200, report)
		return
	}
	httpx.WriteJSON(w, 200, a.diagnoseAgy(ctx))
}

type agyOptionsJob struct {
	done    chan struct{}
	catalog agy.OptionCatalog
	err     error
	until   time.Time
}

func (a *Service) acpOptionsCatalog(ctx context.Context, provider string, refresh bool) (agy.OptionCatalog, error) {
	if provider == model.ProviderCursor {
		return a.cursorOptionsCatalog(ctx, refresh)
	}
	if provider == model.ProviderOpenCode {
		return a.openCodeOptionsCatalog(ctx, refresh)
	}
	fallback := agy.OptionCatalog{Models: []model.ChatModel{}, Modes: agy.DefaultModes}
	if a.Execution.Remote != nil {
		return fallback, fmt.Errorf("暂不支持在远端 WSL 环境运行 Antigravity 对话")
	}
	a.agyCatalogMu.Lock()
	cached := a.agyCatalog
	if job := a.agyOptionsJob; job != nil {
		select {
		case <-job.done:
			if !refresh && time.Now().Before(job.until) {
				a.agyCatalogMu.Unlock()
				return job.catalog, job.err
			}
		default:
			a.agyCatalogMu.Unlock()
			select {
			case <-ctx.Done():
				return fallback, ctx.Err()
			case <-job.done:
				return job.catalog, job.err
			}
		}
	}
	if cached != nil && !refresh {
		a.agyCatalogMu.Unlock()
		return *cached, nil
	}
	job := &agyOptionsJob{done: make(chan struct{})}
	a.agyOptionsJob = job
	a.agyCatalogMu.Unlock()
	catalog, err := agy.DiscoverCatalog(ctx, func(ctx context.Context, flags ...string) (acp.Client, acp.InitializeResult, error) {
		return a.openACP(ctx, model.ProviderAgy, flags...)
	})
	complete := err == nil && len(catalog.Models) > 0
	if !complete {
		if cached != nil {
			catalog = *cached
		} else {
			if models := agy.ListCLIModels(ctx); len(models) > 0 {
				fallback.Models = models
				err = nil
			}
			catalog = fallback
		}
	}
	a.agyCatalogMu.Lock()
	if complete {
		a.agyCatalog = &catalog
	}
	job.catalog, job.err = catalog, err
	if ctx.Err() == nil {
		job.until = time.Now().Add(30 * time.Second)
	}
	close(job.done)
	a.agyCatalogMu.Unlock()
	return catalog, err
}
