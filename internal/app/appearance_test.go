package app

import (
	"bytes"
	"context"
	"encoding/json"
	"github.com/nite0x/nitra/web"
	"html"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAppearancePersistsAcrossPortsEnvironmentsAndPageKinds(t *testing.T) {
	a := testApp(t)
	if a.uiAppearance() != web.DefaultAppearance() {
		t.Fatal("installations without a saved choice should use the light graphite palette")
	}
	for _, mode := range []string{"light", "dark", "system"} {
		for _, accent := range []string{"graphite", "blue", "violet", "mint"} {
			for _, tint := range []bool{false, true} {
				theme := web.Appearance{Mode: mode, Accent: accent, BackgroundTint: tint}
				rawTheme, _ := json.Marshal(theme)
				if code, raw := call(t, a, "PUT", "/api/settings/appearance", map[string]any{"appearance": theme}); code != http.StatusOK {
					t.Fatalf("save appearance: %d %s", code, raw)
				}
				r := httptest.NewRequest("GET", "http://localhost:58923/api/settings/appearance", nil)
				r.Header.Set("X-CSRF-Token", a.token)
				r.Header.Set("X-Environment-ID", "wsl-offline")
				w := httptest.NewRecorder()
				a.handler().ServeHTTP(w, r)
				var got map[string]web.Appearance
				if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &got) != nil || got["appearance"] != theme {
					t.Fatalf("restore global appearance: %d %s", w.Code, w.Body.String())
				}
				for _, url := range []string{"/", "/?app-page=app", "/?app-page=terminal&app-terminal=1"} {
					page := httptest.NewRecorder()
					a.assetsHandler().ServeHTTP(page, httptest.NewRequest("GET", "http://localhost"+url, nil))
					body := page.Body.String()
					if !strings.Contains(body, `name="ui-appearance" content="`+html.EscapeString(string(rawTheme))+`"`) || !strings.Contains(body, `/core/appearance.js`) || !strings.Contains(body, `/core/appearance.css`) {
						t.Fatalf("missing saved appearance bootstrap for %s", url)
					}
				}
			}
		}

	}
}

func TestAppearanceMigration(t *testing.T) {
	for key, expected := range map[string]web.Appearance{
		"mint":    {Mode: "light", Accent: "mint", BackgroundTint: true},
		"classic": {Mode: "light", Accent: "violet", BackgroundTint: true},
		"light":   {Mode: "light", Accent: "blue"},
		"dark":    {Mode: "dark", Accent: "blue"},
		"system":  {Mode: "system", Accent: "blue"},
		"unknown": {Mode: "light", Accent: "graphite"},
	} {
		t.Run(key, func(t *testing.T) {
			a := testApp(t)
			ctx := context.Background()
			save := func(key, value string) {
				t.Helper()
				if err := a.Execution.Store.SaveSetting(ctx, key, value); err != nil {
					t.Fatal(err)
				}
			}
			save(uiColorThemeKey, key)
			save(composerActivityKey, "untouched")
			for range 2 {
				if actual := a.uiAppearance(); actual != expected {
					t.Fatalf("got %+v, want %+v", actual, expected)
				}
			}
			save(uiColorThemeKey, "classic")
			if a.uiAppearance() != expected || a.composerActivity() != "untouched" {
				t.Fatal("legacy setting overrode migration or changed another preference")
			}
			save(appearanceKey, `{"mode":"dark","accent":"mint"}`)
			if a.uiAppearance() != (web.Appearance{Mode: "dark", Accent: "mint"}) {
				t.Fatal("missing tint must be off")
			}
			for _, bad := range []string{"", "null", "{", `{"mode":"dark"}`, `{"mode":"auto","accent":"mint"}`, `{"mode":"light","accent":"default"}`} {
				save(appearanceKey, bad)
				if a.uiAppearance() != web.DefaultAppearance() {
					t.Fatalf("invalid setting %q", bad)
				}
			}
		})
	}
}

func TestAppearanceRejectsInvalidAndUnauthenticatedChanges(t *testing.T) {
	a := testApp(t)
	for _, theme := range []string{"midnight", "", "Dark", `mint"><script>`} {
		if code, _ := call(t, a, "PUT", "/api/settings/appearance", map[string]any{"appearance": web.Appearance{Mode: theme, Accent: "blue"}}); code != http.StatusBadRequest {
			t.Fatalf("accepted unsupported appearance %q: %d", theme, code)
		}
	}
	r := httptest.NewRequest("PUT", "http://localhost/api/settings/appearance", bytes.NewBufferString(`{"appearance":{"mode":"dark","accent":"mint"}}`))
	w := httptest.NewRecorder()
	a.handler().ServeHTTP(w, r)
	if w.Code == http.StatusOK || a.uiAppearance() != web.DefaultAppearance() {
		t.Fatal("unauthenticated request changed the saved appearance")
	}
}

func TestComposerActivityPersistsIndependently(t *testing.T) {
	a := testApp(t)
	const endpoint = "/api/settings/appearance"
	settings := map[string]any{"effect": "wave", "speed": 1.2, "brightness": .45, "enabled": false}
	if code, body := call(t, a, "PUT", endpoint, map[string]any{"composer_activity": settings}); code != http.StatusOK {
		t.Fatalf("save activity: %d %s", code, body)
	}
	saved := a.composerActivity()
	settings["speed"] = 5
	if code, _ := call(t, a, "PUT", endpoint, map[string]any{"composer_activity": settings}); code != http.StatusBadRequest {
		t.Fatalf("invalid speed accepted: %d", code)
	}
	if code, _ := call(t, a, "PUT", endpoint, map[string]any{"appearance": web.Appearance{Mode: "dark", Accent: "mint"}}); code != http.StatusOK || saved == "" || a.composerActivity() != saved {
		t.Fatal("theme write or rejected activity change overwrote saved preferences")
	}
}
