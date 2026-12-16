package app

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/web"
)

const uiColorThemeKey = "ui_color_theme:v1"

// Appearance belongs to this application database, independently of the
// selected execution environment or the sidecar's current HTTP port.
func (a *App) uiColorTheme() string {
	if value, err := a.Execution.Store.Setting(context.Background(), uiColorThemeKey); err == nil && web.ValidColorTheme(value) {
		return value
	}
	return "mint"
}

const composerActivityKey = "ui_composer_activity:v1"

func (a *App) composerActivity() string {
	value, _ := a.Execution.Store.Setting(context.Background(), composerActivityKey)
	return value
}

func (a *App) appearanceHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPut {
		var input struct {
			ComposerActivity *struct {
				Enabled    bool    `json:"enabled"`
				Effect     string  `json:"effect"`
				Speed      float64 `json:"speed"`
				Brightness float64 `json:"brightness"`
			} `json:"composer_activity"`
			ColorTheme string `json:"color_theme"`
		}
		if !httpx.Decode(w, r, &input) {
			return
		}
		if v := input.ComposerActivity; v != nil {
			if input.ColorTheme != "" || (v.Effect != "flow" && v.Effect != "breathe" && v.Effect != "wave") || v.Speed < .5 || v.Speed > 2 || v.Brightness < .1 || v.Brightness > 1 {
				httpx.WriteError(w, http.StatusBadRequest, "Invalid composer activity settings")
				return
			}
			raw, _ := json.Marshal(v)
			if err := a.Execution.Store.SaveSetting(r.Context(), composerActivityKey, string(raw)); err != nil {
				httpx.DbError(w, err)
				return
			}
			httpx.WriteJSON(w, http.StatusOK, v)
			return
		}
		if !web.ValidColorTheme(input.ColorTheme) {
			httpx.WriteError(w, http.StatusBadRequest, "Unsupported color theme")
			return
		}
		if err := a.Execution.Store.SaveSetting(r.Context(), uiColorThemeKey, input.ColorTheme); err != nil {
			httpx.DbError(w, err)
			return
		}
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"color_theme": a.uiColorTheme()})
}
