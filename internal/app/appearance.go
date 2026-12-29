package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/web"
)

const uiColorThemeKey = "ui_color_theme:v1"

const appearanceKey = "ui_appearance:v2"

func legacyAppearance(value string) web.Appearance {
	switch value {
	case "mint":
		return web.Appearance{Mode: "light", Accent: "mint", BackgroundTint: true}
	case "classic":
		return web.Appearance{Mode: "light", Accent: "violet", BackgroundTint: true}
	case "light", "dark", "system":
		return web.Appearance{Mode: value, Accent: "blue"}
	}
	return web.DefaultAppearance()
}

func readAppearance(raw string) web.Appearance {
	var a web.Appearance
	if json.Unmarshal([]byte(raw), &a) == nil && a.Valid() {
		return a
	}
	return web.DefaultAppearance()
}

func (a *App) uiAppearance() web.Appearance {
	ctx := context.Background()
	store := a.Execution.Store
	raw, err := store.Setting(ctx, appearanceKey)
	if err == nil {
		return readAppearance(raw)
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return web.DefaultAppearance()
	}
	legacy, err := store.Setting(ctx, uiColorThemeKey)
	if err != nil {
		return web.DefaultAppearance()
	}
	choice := legacyAppearance(legacy)
	// Recheck v2 inside the transaction so a simultaneous save always wins.
	// On a read-only database the migrated preference still works for this page.
	_ = store.UpdateSetting(ctx, appearanceKey, "", func(current string) (string, error) {
		if current != "" {
			choice = readAppearance(current)
			return current, nil
		}
		data, err := json.Marshal(choice)
		return string(data), err
	})
	return choice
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
			Appearance *web.Appearance `json:"appearance"`
		}
		if !httpx.Decode(w, r, &input) {
			return
		}
		if v := input.ComposerActivity; v != nil {
			if input.Appearance != nil || (v.Effect != "flow" && v.Effect != "breathe" && v.Effect != "wave") || v.Speed < .5 || v.Speed > 2 || v.Brightness < .1 || v.Brightness > 1 {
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
		if input.Appearance == nil || !input.Appearance.Valid() {
			httpx.WriteError(w, http.StatusBadRequest, "Unsupported color theme")
			return
		}
		raw, _ := json.Marshal(input.Appearance)
		if err := a.Execution.Store.SaveSetting(r.Context(), appearanceKey, string(raw)); err != nil {
			httpx.DbError(w, err)
			return
		}
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]web.Appearance{"appearance": a.uiAppearance()})
}
