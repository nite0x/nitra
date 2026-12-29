package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strconv"

	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/platform"
)

const backgroundKey = "keep_running:v1"

func (a *App) keepRunning(ctx context.Context) (bool, error) {
	value, err := a.Execution.Store.Setting(ctx, backgroundKey)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return value == "true", err
}

func (a *App) backgroundSettingsHandler(w http.ResponseWriter, r *http.Request) {
	if isBrowserRequest(r) || a.Execution.Remote != nil {
		httpx.WriteError(w, 403, "请在主机上的 Nitra 中执行此操作")
		return
	}
	if r.Method == http.MethodPut {
		var input struct {
			Enabled *bool `json:"enabled"`
		}
		if !httpx.Decode(w, r, &input) {
			return
		}
		if input.Enabled == nil {
			httpx.WriteError(w, 400, "缺少后台运行设置")
			return
		}
		a.Execution.Mu.Lock()
		defer a.Execution.Mu.Unlock()
		if a.Execution.Closing.Load() {
			httpx.WriteError(w, 503, "后台正在退出")
			return
		}
		if err := a.Execution.Store.SaveSetting(r.Context(), backgroundKey, strconv.FormatBool(*input.Enabled)); err != nil {
			httpx.DbError(w, err)
			return
		}
	}
	enabled, err := a.keepRunning(r.Context())
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	httpx.WriteJSON(w, 200, map[string]any{"enabled": enabled, "headless": a.headless, "version": BuildVersion, "running": !a.Execution.Closing.Load()})
}

// Open only the active listener's configured address. Never accept a URL
// (or a path to a program) supplied by the renderer.
func (a *App) openBrowserHandler(w http.ResponseWriter, r *http.Request) {
	b := a.browser
	if isBrowserRequest(r) || b == nil || a.Execution.Remote != nil {
		httpx.WriteError(w, 403, "请在主机上的 Nitra 中执行此操作")
		return
	}
	b.mu.Lock()
	running := b.server != nil
	address := b.publicOrigin
	if address == "" {
		address = fmt.Sprintf("http://127.0.0.1:%d", b.config.Port)
	}
	b.mu.Unlock()
	if !running {
		httpx.WriteError(w, 409, "浏览器访问已关闭")
		return
	}
	if err := platform.OpenExternal(address); err != nil {
		httpx.WriteError(w, 500, err.Error())
		return
	}
	httpx.WriteJSON(w, 200, map[string]bool{"ok": true})
}
