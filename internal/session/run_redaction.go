package session

import (
	"encoding/json"
	"regexp"
	"slices"
	"strings"
)

// These display-only projections never modify the provider state, approval
// arguments or the source used to resolve an authorized file.
var executionSensitive = regexp.MustCompile(
	"(?im)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\\s\\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|\\z)" +
		`|(?:proxy-)?authorization["'\s]*[:=][^\r\n]*` +
		`|(?:bearer|basic)\s+[a-z0-9+/_=~.-]{4,}` +
		`|(?:[a-z][a-z0-9+.-]*://)[^/\s<>"']+@[^\s<>"']*` +
		`|(?:[a-z0-9_.-]*(?:token|secret|password|passwd|api[-_]?key|access[-_]?key|private[-_]?key|credential|cookie|auth[-_]?key)[a-z0-9_.-]*["']?\s*[:=]\s*|--(?:token|password|secret|api[-_]?key)\s+)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,}]+)` +
		`|\b(?:sk-|gh[pousr]_|github_pat_|AKIA|ASIA|xox[baprs]-|eyJ)[a-z0-9_./+=-]{6,}` +
		`|\b[a-z0-9_.-]+_(?:SECRET|TOKEN|PASSWORD|API_KEY)\b` +
		`|(?:~|[a-z]:|/users/[^/\s]+|/home/[^/\s]+|/root)?[\\/](?:\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.config[\\/](?:gh|gcloud))[\\/][^\s"']+`)
var executionControls = regexp.MustCompile(`\x1b\][^\x07]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]`)
var executionTemp = regexp.MustCompile(`(?:/private)?/var/folders/[^/\s]+/[^/\s]+/[TC]\b`)
var executionHome = regexp.MustCompile(`(?i)(?:[a-z]:[\\/]+users[\\/]+|/(?:users|home)/)[^/\\\s"']+|/root\b`)

func redactExecutionText(raw string) string {
	return redactEntryText(raw, false)
}

func redactEntryText(raw string, assistant bool) string {
	if raw == "" {
		return ""
	}
	if strings.IndexFunc(raw, func(r rune) bool { return r < 32 && r != '\n' && r != '\r' && r != '\t' || r == 127 }) != -1 {
		raw = executionControls.ReplaceAllString(raw, "")
	}
	// Avoid a complex unanchored match on every historical output during
	// streaming. Each alternative above has at least one of these markers.
	// Go regexes also fold long s into ASCII s.
	folded := strings.ReplaceAll(strings.ToLower(raw), "\u017f", "s")
	if hasSensitiveMarker(folded) {
		raw = executionSensitive.ReplaceAllString(raw, "[redacted]")
		// A bounded tail can start in the middle of a private key. A
		// remaining terminator means its opening marker was truncated.
		if strings.Contains(folded, "private key-----") && strings.Contains(strings.ToLower(raw), "private key-----") {
			return "[redacted]"
		}
	}
	if !strings.Contains(folded, "/var/folders/") && !strings.Contains(folded, "users") && !strings.Contains(folded, "/home/") && !strings.Contains(folded, "/root") {
		return raw
	}
	if !assistant || !strings.Contains(raw, "](") {
		return redactDisplayPaths(raw)
	}
	// Keep explicit Markdown destinations usable after secret filtering.
	// Prose, link labels and tool output still use abbreviated paths.
	var out strings.Builder
	start := 0
	for _, loc := range assistantFileDestination.FindAllStringIndex(raw, -1) {
		out.WriteString(redactDisplayPaths(raw[start:loc[0]]))
		out.WriteString(raw[loc[0]:loc[1]])
		start = loc[1]
	}
	out.WriteString(redactDisplayPaths(raw[start:]))
	return out.String()
}

var assistantFileDestination = regexp.MustCompile(`(?i)\]\(<?(?:file://)?(?:/|[a-z]:[\\/])[^\r\n)>]*>?\)`)

func redactDisplayPaths(raw string) string {
	raw = executionTemp.ReplaceAllLiteralString(raw, "$TMPDIR")
	return executionHome.ReplaceAllString(raw, "~")
}

func hasSensitiveMarker(folded string) bool {
	for _, marker := range [...]string{
		"token", "secret", "passw", "api-key", "api_key", "apikey", "access", "private", "credential", "cookie",
		"auth", "bearer", "basic", "://", "sk-", "ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_",
		"akia", "asia", "xox", "eyj", ".ssh", ".aws", ".gnupg", ".kube", ".docker", ".config",
	} {
		if strings.Contains(folded, marker) {
			return true
		}
	}
	return false
}

// SafeExecutionLog is used for authorized terminal and process tails too.
// It is not the source of truth for terminal interaction or process ownership.
func SafeExecutionLog(raw string) string { return redactExecutionText(raw) }

func publicQuestions(questions []ChatQuestion) []ChatQuestion {
	return cleanQuestions(questions, redactExecutionText)
}

func cleanQuestions(questions []ChatQuestion, clean func(string) string) []ChatQuestion {
	out := slices.Clone(questions)
	for i := range out {
		q := &out[i]
		q.ID = clean(q.ID)
		q.Header = clean(q.Header)
		q.Question = clean(q.Question)
		q.Options = slices.Clone(q.Options)
		for j := range q.Options {
			q.Options[j].Label = clean(q.Options[j].Label)
			q.Options[j].Description = clean(q.Options[j].Description)
		}
	}
	return out
}

func publicApproval(a ChatApproval) ChatApproval {
	clean := func(raw string) string {
		text := redactExecutionText(raw)
		// Replacing the home prefix with ~ preserves path identity. Hidden
		// arguments and credentials cannot authorize an opaque request.
		if strings.Contains(text, "[redacted]") {
			a.Redacted = true
		}
		return text
	}
	a.Title = clean(a.Title)
	a.Details = clean(a.Details)
	if a.method == "item/commandExecution/requestApproval" && strings.TrimSpace(strings.SplitN(a.Details, "\n", 2)[0]) == "" {
		a.Redacted = true
	}
	a.Questions = cleanQuestions(a.Questions, clean)
	a.Choices = slices.Clone(a.Choices)
	for i := range a.Choices {
		a.Choices[i].ID = clean(a.Choices[i].ID)
		a.Choices[i].Label = clean(a.Choices[i].Label)
		a.Choices[i].Description = clean(a.Choices[i].Description)
	}
	if a.ProjectAccess != nil {
		p := *a.ProjectAccess
		p.Reason = clean(p.Reason)
		p.Directory = clean(p.Directory)
		a.ProjectAccess = &p
	}
	if a.Elicitation != nil {
		raw, err := json.Marshal(a.Elicitation)
		if err != nil || redactExecutionText(string(raw)) != string(raw) {
			a.Redacted = true
			a.Elicitation = nil
		}
	}
	if a.Redacted {
		a.CanAccept = false
	}
	return a
}

func approvalPurpose(a ChatApproval) string {
	if a.Redacted {
		return ""
	}
	if p := a.ProjectAccess; p != nil {
		if note := cardExcerpt(p.Reason); note != "" && !strings.ContainsAny(note, "/\\") {
			return note
		}
	}
	var params struct {
		Reason string `json:"reason"`
	}
	if json.Unmarshal(a.params, &params) == nil && params.Reason != "" {
		if reason := cardExcerpt(redactExecutionText(params.Reason)); reason != "" {
			return reason
		}
	}
	var labels []string
	for _, choice := range a.Choices {
		if label := cardExcerpt(choice.Label); choice.Accepts && label != "" {
			labels = append(labels, label)
		}
	}
	return cardExcerpt(strings.Join(labels, " · "))
}

func safeExecutionEntry(e HistoryEntry) HistoryEntry {
	e.Step = executionStep(e)
	if e.Output != nil {
		output := redactExecutionText(*e.Output)
		e.Output = &output
	}
	if e.Kind != "user" {
		e.Text = redactEntryText(e.Text, e.Kind == "assistant")
	}
	if e.Kind == "tool" {
		// Pi uses this field for arbitrary input JSON. Only typed file
		// references may be displayed in a tool's disclosure.
		e.Command = ""
	} else if e.Kind == "command" {
		e.Command = displayCommand(e.Command)
	}
	e.Cwd = redactExecutionText(e.Cwd)
	e.Tool = redactExecutionText(e.Tool)
	e.Questions = publicQuestions(e.Questions)
	e.CommandActions = slices.Clone(e.CommandActions)
	for i := range e.CommandActions {
		e.CommandActions[i].Path = redactExecutionText(e.CommandActions[i].Path)
	}
	e.FileChanges = slices.Clone(e.FileChanges)
	for i := range e.FileChanges {
		e.FileChanges[i].Path = redactExecutionText(e.FileChanges[i].Path)
	}
	return e
}
