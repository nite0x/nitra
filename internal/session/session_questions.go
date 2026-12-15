package session

// Limit this override to threads started or resumed by Nitra; do not edit
// the user's global Codex config or change collaboration/approval modes.
func chatQuestionConfig() map[string]any {
	return map[string]any{"features.default_mode_request_user_input": true}
}
