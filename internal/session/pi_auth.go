package session

import (
	"encoding/json"
	"io"
	"net/http"

	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/pi"
)

func (a *Service) PiAPIKeyHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if a.Execution.Remote != nil {
		httpx.WriteError(w, 400, "仅支持在本机配置 Pi")
		return
	}
	var req struct {
		Provider string `json:"provider"`
		Key      string `json:"api_key"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF {
		httpx.WriteError(w, 400, "请求格式不正确")
		return
	}
	switch pi.SaveAPIKey(req.Provider, req.Key) {
	case nil:
		a.piCatalogMu.Lock()
		a.piCatalog = nil
		a.piCatalogMu.Unlock()
		httpx.WriteJSON(w, 200, map[string]bool{"saved": true})
	case pi.ErrInvalidKey:
		httpx.WriteError(w, 400, "请检查提供商 ID 和 API Key，仅支持直接输入密钥")
	case pi.ErrExistingLogin:
		httpx.WriteError(w, 409, "该提供商已有其他登录方式，请在 Pi 中管理")
	default:
		httpx.WriteError(w, 500, "无法写入 Pi 的 auth.json，请检查文件权限、格式或稍后重试")
	}
}
