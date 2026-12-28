package session

import (
	"regexp"
	"slices"
	"strings"
)

func reportsChecks(status string) bool {
	return status == "completed" || status == "failed" || status == "errored" || status == "succeeded"
}

var verificationCommand = regexp.MustCompile(`^((?:/bin/)?(?:ba)?sh (?:\./)?(?:scripts/)?(?:test|check)\.sh|go (test|build|vet)|cargo (test|build|check)|pytest|python3? -m (pytest|unittest)|node --test|(npm|pnpm|yarn|bun) (run )?(test|typecheck|type-check|build)(:[a-zA-Z0-9_-]+)?|npx (vitest run|jest|tsc)|make (test|check|build)|mvn test|\./gradlew test|dotnet (test|build))( [a-zA-Z0-9_@./:=,+-]+)*$`)
var noChecks = regexp.MustCompile(`(?i)(?:no tests (?:were )?(?:found|collected|ran|to run)|no test files|running 0 tests|collected 0 items)`)
var missingToolchain = regexp.MustCompile(`(?i)command denied by sandbox|xcode-select: error|command not found|sandbox: .*deny|operation not permitted`)
var shellWrapper = regexp.MustCompile(`^(?:/bin/)?(?:zsh|bash|sh) -l?c (?:'([^']+)'|"([^"]+)")$`)

// VerificationOutcome is shared with Bot dispatch evidence. The command is
// for transient target matching and the existing authorized Bot evidence
// only. Never save arguments in conversation_runs or show them on cards.
func VerificationOutcome(e HistoryEntry) (command, status string) {
	if e.Kind != "command" || e.ExitCode == nil && e.Status != "failed" && e.Status != "errored" && e.Status != "error" {
		return "", ""
	}
	cmd := strings.TrimSpace(e.Command)
	if match := shellWrapper.FindStringSubmatch(cmd); match != nil {
		cmd = match[1] + match[2]
	}
	if len(cmd) > 400 || !verificationCommand.MatchString(cmd) || strings.Contains(cmd, "../") {
		return "", ""
	}
	for _, skip := range []string{"--collect-only", "--list", "--no-run", "--passWithNoTests", "--help", "--version", "--dry-run", " -h", " -n", " -list"} {
		if strings.Contains(cmd, skip) {
			return "", ""
		}
	}
	if e.ExitCode != nil {
		code := *e.ExitCode
		if code == 126 || code == 127 || code != 0 && e.Output != nil && missingToolchain.MatchString(*e.Output) {
			return cmd, "unavailable"
		}
		if code == 0 && (e.Status == "" || e.Status == "completed" || e.Status == "succeeded") {
			if e.Output != nil && noChecks.MatchString(*e.Output) && !strings.Contains(*e.Output, "ok  ") {
				return cmd, "not_run"
			}
			return cmd, "passed"
		}
	}
	return cmd, "failed"
}

type verificationCheck struct{ status, id string }
type verificationChecks map[[2]string]verificationCheck

func (checks verificationChecks) observe(e HistoryEntry, step RunStep, cwd string) {
	if step.Status != "failed" && step.Status != "completed" && step.Status != "succeeded" {
		return
	}
	cmd, status := VerificationOutcome(e)
	if status == "" {
		return
	}
	if e.Cwd != "" {
		cwd = e.Cwd
	}
	key := [2]string{executionPath(cwd), cmd}
	// A skipped retry is not a new successful result.
	if previous := checks[key]; previous.status == "failed" && (status == "not_run" || status == "unavailable") {
		return
	}
	checks[key] = verificationCheck{status, step.ID}
}

func (row *RunOverview) finishChecks(checks verificationChecks) {
	row.Verification = "unknown"
	var passed, skipped int
	for _, check := range checks {
		switch check.status {
		case "failed":
			row.VerificationFailures = append(row.VerificationFailures, check.id)
		case "passed":
			passed++
		case "not_run":
			skipped++
		}
	}
	slices.Sort(row.VerificationFailures)
	switch {
	case passed > 0 && passed == len(checks):
		row.Verification = "passed"
	case passed > 0:
		row.Verification = "partial"
	case len(row.VerificationFailures) > 0:
		row.Verification = "failed"
	case skipped > 0:
		row.Verification = "not_run"
	}
}
