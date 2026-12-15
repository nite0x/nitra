package model

const (
	ProviderCodex      = "codex"
	ProviderAgy        = "agy"
	ProviderCursor     = "cursor"
	ProviderOpenCode   = "opencode"
	ProviderPi         = "pi"
	ProviderCodexCloud = "codex-cloud"
)

func NormalizeProvider(provider string) string {
	switch provider {
	case "", ProviderCodex:
		return ProviderCodex
	case ProviderAgy, ProviderCursor, ProviderOpenCode, ProviderPi:
		return provider
	default:
		return provider
	}
}

func SupportedProvider(provider string) bool {
	return provider == "" || provider == ProviderCodex || provider == ProviderPi || IsACPProvider(provider)
}

func IsACPProvider(provider string) bool {
	return provider == ProviderAgy || provider == ProviderCursor || provider == ProviderOpenCode
}

func IsPiProvider(provider string) bool {
	return NormalizeProvider(provider) == ProviderPi
}

func ProviderName(provider string) string {
	switch provider {
	case ProviderAgy:
		return "Antigravity"
	case ProviderCursor:
		return "Cursor"
	case ProviderOpenCode:
		return "OpenCode"
	case ProviderPi:
		return "Pi"
	default:
		return "Codex"
	}
}

type ProviderCapabilities struct {
	Steer                      bool `json:"steer"`
	Fork                       bool `json:"fork"`
	Handoff                    bool `json:"handoff"`
	RateLimits                 bool `json:"rate_limits"`
	Voice                      bool `json:"voice"`
	MultipleDirectories        bool `json:"multiple_directories"`
	DynamicDirectoryAccess     bool `json:"dynamic_directory_access"`
	NativePermissionRequests   bool `json:"native_permission_requests"`
	ActivityEvents             bool `json:"activity_events"`
	EnforceReadOnlyDirectories bool `json:"enforce_read_only_directories"`
}

func CapabilitiesForProvider(provider string) ProviderCapabilities {
	switch NormalizeProvider(provider) {
	case ProviderCodex:
		return ProviderCapabilities{Steer: true, Fork: true, Handoff: true, RateLimits: true, Voice: true, MultipleDirectories: true, DynamicDirectoryAccess: true, NativePermissionRequests: true, ActivityEvents: true, EnforceReadOnlyDirectories: true}
	case ProviderPi:
		return ProviderCapabilities{Steer: true, Fork: true, ActivityEvents: true}
	case ProviderAgy, ProviderOpenCode:
		return ProviderCapabilities{Steer: true, ActivityEvents: true}
	default:
		return ProviderCapabilities{ActivityEvents: true}
	}
}

// Session is an environment-local index of a coding agent conversation.
// Each runtime environment already has its own Store, so IDs and paths never
// cross environments.
type Session struct {
	YoluAssistant         bool     `json:"yolu_assistant,omitempty"`
	Pinned                bool     `json:"pinned"`
	Archived              bool     `json:"archived"`
	ID                    string   `json:"id"`
	Provider              string   `json:"provider,omitempty"`
	CloudEnvironment      string   `json:"cloud_environment,omitempty"`
	Permission            string   `json:"permission,omitempty"`
	Name                  string   `json:"name"`
	TitleSource           string   `json:"title_source,omitempty"`
	TitleChangedAt        int64    `json:"-"`
	Cwd                   string   `json:"cwd"`
	CreatedAt             int64    `json:"created_at"`
	UpdatedAt             int64    `json:"updated_at"`
	Source                string   `json:"source"`
	LastSyncedAt          int64    `json:"last_synced_at"`
	AdditionalDirectories []string `json:"additional_directories,omitempty"`
	ProjectDirectories    []string `json:"project_directories,omitempty"`
	Available             bool     `json:"available"`
	Error                 string   `json:"error,omitempty"`
	ChatStatus            string   `json:"chat_status,omitempty"`
	CompletedRun          string   `json:"completed_run,omitempty"`
}
