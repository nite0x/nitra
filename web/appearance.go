package web

// Appearance stores the requested mode. Only a webview knows its effective scheme.
type Appearance struct {
	Mode           string `json:"mode"`
	Accent         string `json:"accent"`
	BackgroundTint bool   `json:"backgroundTint"`
}

func DefaultAppearance() Appearance {
	return Appearance{Mode: "light", Accent: "graphite"}
}

func (a Appearance) Valid() bool {
	switch a.Mode {
	case "light", "dark", "system":
	default:
		return false
	}
	switch a.Accent {
	case "graphite", "blue", "violet", "mint":
		return true
	}
	return false
}
