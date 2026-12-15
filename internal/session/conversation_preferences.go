package session

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
)

// Empty fields inherit provider configuration. Preferences belong to this execution
// environment and are applied only when creating a conversation.
type conversationPreferences struct {
	Model       string `json:"model,omitempty"`
	Effort      string `json:"effort,omitempty"`
	Permission  string `json:"permission,omitempty"`
	ServiceTier string `json:"serviceTier,omitempty"`
}

func (p conversationPreferences) turnSettings() TurnSettings {
	return TurnSettings{Model: p.Model, Effort: p.Effort, Permission: p.Permission, ServiceTier: p.ServiceTier}
}

func conversationPreferencesKey(provider string) string {
	if model.IsACPProvider(provider) || model.IsPiProvider(provider) {
		return "conversation_defaults:v1:" + provider
	}
	return "conversation_defaults:v1"
}

func (a *Service) conversationPreferences(ctx context.Context) (conversationPreferences, error) {
	return a.conversationPreferencesForProvider(ctx, model.ProviderCodex)
}

func (a *Service) conversationPreferencesForProvider(ctx context.Context, provider string) (conversationPreferences, error) {
	var settings conversationPreferences
	raw, err := a.Execution.Store.Setting(ctx, conversationPreferencesKey(provider))
	if errors.Is(err, sql.ErrNoRows) {
		return settings, nil
	}
	if err != nil {
		return settings, err
	}
	if err := json.Unmarshal([]byte(raw), &settings); err != nil {
		return settings, err
	}
	return settings, settings.turnSettings().Validate()
}

func (a *Service) conversationModels(ctx context.Context) ([]chatModel, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	// Model choices must come from the daemon that will execute the turn. The
	// metadata CLI can be a different installation with a different catalog.
	c, err := a.openLive(ctx)
	if err != nil {
		return nil, err
	}
	defer c.Close()
	return codex.ListModels(func(method string, params, out any) error {
		return c.Call(ctx, method, params, out)
	})
}

func findConversationModel(models []chatModel, model string) *chatModel {
	for i := range models {
		if model == "" && models[i].Default || model != "" && models[i].Model == model {
			return &models[i]
		}
	}
	return nil
}

func (a *Service) ConversationPreferencesHandler(w http.ResponseWriter, r *http.Request) {
	provider := r.URL.Query().Get("provider")
	if !model.SupportedProvider(provider) {
		httpx.WriteError(w, http.StatusBadRequest, "不支持的对话引擎")
		return
	}
	provider = model.NormalizeProvider(provider)
	key := conversationPreferencesKey(provider)
	if r.Method == http.MethodGet {
		settings, err := a.conversationPreferencesForProvider(r.Context(), provider)
		if err != nil {
			httpx.DbError(w, err)
			return
		}
		if model.IsACPProvider(provider) {
			catalog, err := a.acpOptionsCatalog(r.Context(), provider, r.URL.Query().Get("refresh") == "1")
			result := map[string]any{"provider": provider, "settings": settings, "models": catalog.Models, "available": a.Execution.Remote == nil}
			if err != nil {
				result["models_error"] = err.Error()
			}
			httpx.WriteJSON(w, http.StatusOK, result)
			return
		}
		if model.IsPiProvider(provider) {
			catalog, err := a.piOptionsCatalog(r.Context(), r.URL.Query().Get("refresh") == "1")
			result := map[string]any{"provider": provider, "settings": settings, "models": catalog.Models, "available": a.Execution.Remote == nil}
			if err != nil {
				result["models_error"] = err.Error()
			}
			httpx.WriteJSON(w, http.StatusOK, result)
			return
		}
		models, err := a.conversationModels(r.Context())
		result := map[string]any{"provider": provider, "settings": settings, "models": models}
		if err != nil {
			// Keep saved preferences editable so an offline CLI cannot prevent
			// restoring native defaults or changing the permission preference.
			result["models"] = []chatModel{}
			result["models_error"] = fmt.Sprintf("无法读取可用模型：%v", err)
		}
		httpx.WriteJSON(w, http.StatusOK, result)
		return
	}
	var settings conversationPreferences
	if !httpx.Decode(w, r, &settings) {
		return
	}
	settings.Model = strings.TrimSpace(settings.Model)
	turn := settings.turnSettings()
	if err := turn.Validate(); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, err.Error())
		return
	}
	if model.IsACPProvider(provider) || model.IsPiProvider(provider) {
		if turn.ServiceTier != "" {
			httpx.WriteError(w, http.StatusBadRequest, "所选对话引擎不支持设置响应速度")
			return
		}
		if turn.Effort != "" {
			var models []chatModel
			var err error
			if model.IsPiProvider(provider) {
				catalog, catErr := a.piOptionsCatalog(r.Context(), false)
				models, err = catalog.Models, catErr
			} else {
				catalog, catErr := a.acpOptionsCatalog(r.Context(), provider, false)
				models, err = catalog.Models, catErr
			}
			if err != nil {
				httpx.WriteError(w, http.StatusServiceUnavailable, "暂时无法读取可用模型。")
				return
			}
			selected := findConversationModel(models, turn.Model)
			if selected == nil {
				httpx.WriteError(w, http.StatusBadRequest, "当前模型不可用，请重新选择模型")
				return
			}
			if err := validateSettingsForModel(turn, selected); err != nil {
				httpx.WriteError(w, http.StatusBadRequest, err.Error())
				return
			}
		}
	}
	if provider == model.ProviderCodex && (turn.Model != "" || turn.Effort != "" || turn.ServiceTier != "") {
		models, err := a.conversationModels(r.Context())
		if err != nil {
			httpx.WriteError(w, http.StatusServiceUnavailable, "无法核对默认模型："+err.Error())
			return
		}
		selected := findConversationModel(models, turn.Model)
		if selected == nil {
			httpx.WriteError(w, http.StatusBadRequest, "请选择当前 Codex 可用的模型，或沿用 Codex 默认模型")
			return
		}
		if err := validateSettingsForModel(turn, selected); err != nil {
			httpx.WriteError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	raw, _ := json.Marshal(settings)
	if err := a.Execution.Store.SaveSetting(r.Context(), key, string(raw)); err != nil {
		httpx.DbError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"provider": provider, "settings": settings})
}
