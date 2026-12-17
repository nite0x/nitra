package app

import (
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"slices"
	"strings"

	"github.com/nite0x/nitra/internal/httpx"
)

type resourceIcon struct {
	Icon  string `json:"icon"`
	Logo  string `json:"logoAssetId,omitempty"`
	Color string `json:"color"`
}
type resourceIcons struct {
	Icons map[string]resourceIcon `json:"icons"`
}

// Saved appearances survive the removal of pinned navigation. Read the legacy
// preference only as a fallback; all new writes store resource appearance alone.
func decodeResourceIcons(raw string) (resourceIcons, error) {
	result := resourceIcons{Icons: map[string]resourceIcon{}}
	if raw == "" {
		return result, nil
	}
	if err := json.Unmarshal([]byte(raw), &result); err != nil {
		return result, err
	}
	if result.Icons == nil {
		result.Icons = map[string]resourceIcon{}
	}
	for key := range result.Icons {
		if !strings.HasPrefix(key, "project:") {
			delete(result.Icons, key)
		}
	}
	return result, nil
}

func (a *App) resourceIconsHandler(w http.ResponseWriter, r *http.Request) {
	environment := r.URL.Query().Get("environment")
	if environment == "" {
		environment = "local"
	}
	if len(environment) > 128 || strings.ContainsAny(environment, "\x00\r\n") {
		httpx.WriteError(w, 400, "执行环境标识无效")
		return
	}
	if asset := r.URL.Query().Get("asset"); asset != "" && r.Method == http.MethodGet {
		path, ok := a.projectLogoPath(asset)
		if !ok {
			http.NotFound(w, r)
			return
		}
		data, err := os.ReadFile(path)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		httpx.WriteJSON(w, 200, map[string]string{"png": base64.StdEncoding.EncodeToString(data)})
		return
	}
	if r.Method == http.MethodPut {
		var input struct {
			ID         string                  `json:"id"`
			Appearance resourceIcon            `json:"appearance"`
			Defaults   map[string]resourceIcon `json:"defaults"`
			PNG        string                  `json:"png"`
		}
		if !httpx.DecodeLimit(w, r, &input, 3<<20) {
			return
		}
		valid := func(id string, icon resourceIcon) bool {
			return strings.HasPrefix(id, "project:") && len(id) > 8 && len(id) <= 8192 &&
				slices.Contains(strings.Fields("auto box appwindow layers layoutgrid terminal code server gitbranch gitfork bug cpu cloud globe monitor smartphone braces workflow network database container wrench shield puzzle bot brain sparkles rocket zap atom wandsparkles flask orbit folder file archive bookmark calendar clipboard listchecks mail users book notebook chartcolumn chartpie trendingup wallet creditcard coins briefcase table star heart diamond hexagon triangle circle compass flag leaf flame music camera palette image coffee gamepad2 sun moon"), icon.Icon) &&
				(icon.Color == "" || slices.Contains(strings.Fields("theme slate brown coral orange amber olive green teal cyan blue indigo violet orchid magenta rose graphite"), icon.Color))
		}
		if input.Defaults != nil {
			for id, v := range input.Defaults {
				if !valid(id, v) || v.Logo != "" {
					httpx.WriteError(w, 400, "资源图标无效")
					return
				}
			}
		} else if !valid(input.ID, input.Appearance) {
			httpx.WriteError(w, 400, "资源图标无效")
			return
		} else if input.PNG != "" {
			asset, err := a.saveProjectLogo(input.PNG)
			if err != nil {
				httpx.WriteError(w, 400, "图片保存失败")
				return
			}
			input.Appearance.Logo = asset
		} else if input.Appearance.Logo != "" {
			path, ok := a.projectLogoPath(input.Appearance.Logo)
			if _, err := os.Stat(path); !ok || err != nil {
				httpx.WriteError(w, 400, "图片无效")
				return
			}
		}
		var result resourceIcons
		err := a.Execution.Store.UpdateSetting(r.Context(), "resource_icons:"+environment, "shortcut_pins:"+environment, func(raw string) (string, error) {
			var err error
			result, err = decodeResourceIcons(raw)
			if err != nil {
				return "", err
			}
			if input.Defaults == nil {
				result.Icons[input.ID] = input.Appearance
			} else {
				for id, v := range input.Defaults {
					old := result.Icons[id]
					if old.Icon == "" || old.Icon == "auto" {
						old.Icon = v.Icon
					}
					if old.Color == "" || old.Color == "theme" {
						old.Color = v.Color
					}
					result.Icons[id] = old
				}
			}
			encoded, err := json.Marshal(result)
			return string(encoded), err
		})
		if err != nil {
			httpx.DbError(w, err)
			return
		}

		httpx.WriteJSON(w, 200, result)
		return
	}
	raw, err := a.Execution.Store.Setting(r.Context(), "resource_icons:"+environment)
	if errors.Is(err, sql.ErrNoRows) {
		raw, err = a.Execution.Store.Setting(r.Context(), "shortcut_pins:"+environment)
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		httpx.DbError(w, err)
		return
	}
	result, err := decodeResourceIcons(raw)

	if err != nil {
		httpx.DbError(w, err)
		return
	}
	httpx.WriteJSON(w, 200, result)
}
