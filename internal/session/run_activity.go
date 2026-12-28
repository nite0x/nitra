package session

import (
	"path"
	"regexp"
	"slices"
	"strings"
)

// Activity labels cross the list API boundary. Project only simple public
// identifiers and file basenames, never a command line, expansion or tool args.
var activityIdentifier = regexp.MustCompile(`^[\pL_][\pL\pN_.-]{0,79}$`)
var activitySecret = regexp.MustCompile(`(?i)token|secret|private|pass(word|wd)?|credential|bearer|api[-_]?key|auth|^sk-|^gh[pousr]_|^github_pat_|^AKIA|^eyJ|^xox.|[a-z0-9]{28}`)

func publicIdentifier(value string) string {
	if activityIdentifier.MatchString(value) && !activitySecret.MatchString(value) {
		return value
	}
	return ""
}

func activityBase(value string) string {
	return path.Base(strings.ReplaceAll(value, "\\", "/"))
}

func changeAction(e HistoryEntry) (string, string) {
	if len(e.FileChanges) == 1 {
		return "edit", publicIdentifier(activityBase(e.FileChanges[0].Path))
	}
	return "edit", ""
}

func toolAction(e HistoryEntry) (string, string) {
	if e.ActivityType == "collabAgentToolCall" && (e.Tool == "spawnAgent" || e.Tool == "spawn_agent") {
		return "spawn-agent", ""
	}
	switch e.ActivityType {
	case "read", "list", "search", "edit":
		return e.ActivityType, ""
	}
	switch strings.ToLower(e.Tool) {
	case "apply_patch", "edit", "write":
		return "edit", ""
	case "read", "read_file":
		return "read", ""
	case "bash", "sh", "zsh", "powershell", "cmd.exe", "exec_command":
		return "command", ""
	}
	// ACP titles can contain user-provided arguments, unlike a tool ID.
	for _, part := range strings.Split(e.Tool, " · ") {
		if publicIdentifier(part) == "" {
			return "tool", ""
		}
	}
	return "", e.Tool
}

// A command with several recognizable operations is still a single call.
// Prefer the provider's typed operations, including ordered compound reads.
func executionAction(e HistoryEntry) (string, string, int) {
	if len(e.CommandActions) > 0 {
		action := e.CommandActions[0]
		count := len(e.CommandActions)
		if count < 2 {
			count = 0
		}
		switch action.Type {
		case "read":
			return "read", publicIdentifier(activityBase(action.Path)), count
		case "listFiles", "list_files":
			return "list", publicIdentifier(activityBase(action.Path)), count
		case "search":
			if e.Kind == "command" {
				if op, target, n := commandAction(e.Command, e.argv); op == "search" {
					return op, target, max(count, n)
				}
			} else if e.ActivityType == "search" {
				return "search", publicIdentifier(e.Command), count
			}
			return "search", "", count
		}
	}
	if e.Kind == "command" {
		return commandAction(e.Command, e.argv)
	}
	op, label := toolAction(e)
	return op, label, 0
}

// This is a bounded display grammar. Reject expansion, redirection, pipelines,
// ambiguous quoting and unsupported scripts. Never run a shell or read a file.
func commandGroups(raw string) [][]string {
	if len(raw) > 16<<10 || strings.ContainsAny(raw, "$%\x60\r\n\x00") {
		return nil
	}
	var commands [][]string
	var words []string
	for i := 0; i < len(raw); {
		switch raw[i] {
		case ' ', '\t':
			i++
		case ';', '&', '|':
			if len(words) == 0 || len(commands) >= 31 {
				return nil
			}
			if raw[i] != ';' {
				if i+1 >= len(raw) || raw[i+1] != raw[i] {
					return nil
				}
				i++
			}
			commands = append(commands, words)
			words = nil
			i++
		case '\'', '"':
			end := strings.IndexByte(raw[i+1:], raw[i])
			if end < 0 {
				return nil
			}
			end += i + 1
			if end+1 < len(raw) && !strings.ContainsRune(" \t;&|", rune(raw[end+1])) {
				return nil
			}
			words = append(words, raw[i+1:end])
			i = end + 1
		default:
			start := i
			for i < len(raw) && !strings.ContainsRune(" \t;&|", rune(raw[i])) {
				if strings.ContainsRune("'\"<>(){}#", rune(raw[i])) {
					return nil
				}
				i++
			}
			word := raw[start:i]
			if strings.HasSuffix(word, "\\") {
				return nil
			}
			words = append(words, word)
		}
	}
	if len(words) == 0 {
		return nil
	}
	return append(commands, words)
}

func parsedCommands(raw string, argv []string) [][]string {
	var groups [][]string
	if len(argv) > 0 {
		size := 0
		for _, arg := range argv {
			size += len(arg) + 1
			if size > 16<<10 || strings.ContainsAny(arg, "$%\x60\r\n\x00") {
				return nil
			}
		}
		groups = [][]string{argv}
	} else {
		groups = commandGroups(raw)
	}
	var out [][]string
	var visit func([][]string, int) bool
	visit = func(commands [][]string, depth int) bool {
		if depth >= 4 || len(commands) == 0 {
			return false
		}
		for _, words := range commands {
			if len(words) == 0 || len(out) >= 32 {
				return false
			}
			exe := strings.TrimSuffix(strings.ToLower(activityBase(words[0])), ".exe")
			args := words[1:]
			switch exe {
			case "bash", "sh", "zsh":
				if len(args) != 2 || args[0] != "-c" && args[0] != "-lc" || !visit(commandGroups(args[1]), depth+1) {
					return false
				}
			case "powershell", "pwsh", "cmd":
				for len(args) > 0 && slices.Contains([]string{"-noprofile", "-noninteractive", "-nologo", "/d", "/s"}, strings.ToLower(args[0])) {
					args = args[1:]
				}
				if len(args) < 2 {
					return false
				}
				flag := strings.ToLower(args[0])
				if exe == "cmd" && flag != "/c" || exe != "cmd" && flag != "-c" && flag != "-command" {
					return false
				}
				nested := [][]string{args[1:]}
				if len(args) == 2 {
					nested = commandGroups(args[1])
				}
				if !visit(nested, depth+1) {
					return false
				}
			default:
				out = append(out, words)
			}
		}
		return true
	}
	if !visit(groups, 0) {
		return nil
	}
	return out
}

func commandAction(raw string, argv []string) (string, string, int) {
	groups := parsedCommands(raw, argv)
	if len(groups) == 0 {
		return "command", "", 0
	}
	action, label := wordAction(groups[0])
	if len(groups) == 1 {
		return action, label, 0
	}
	for _, words := range groups {
		if op, _ := wordAction(words); op == "command" {
			return "command", "", 0
		}
	}
	return action, label, len(groups)
}

// When the full command cannot be displayed, describe only a known operation.
// This deliberately returns no arguments, filenames or test result evidence.
// Keep displayCommand on the stricter grammar even for recognizable prefixes.
func commandSummary(raw string, argv []string) (action, program string) {
	groups := parsedCommands(raw, argv)
	if len(groups) == 0 {
		groups = commandPrefix(raw, argv)
	}
	if len(groups) == 2 && groups[0][0] == "cd" && len(groups[0]) == 2 {
		groups = groups[1:]
	}
	if len(groups) != 1 {
		return "command", ""
	}
	if action := operationHint(groups[0]); action != "command" {
		return action, ""
	}
	return "command", cardProgram(groups[0])
}

// Only the leading operation of a pipeline or redirect is a title hint.
func commandPrefix(raw string, argv []string) [][]string {
	if len(argv) > 0 {
		if len(argv) != 3 || (argv[1] != "-c" && argv[1] != "-lc") || !slices.Contains([]string{"sh", "bash", "zsh"}, activityBase(argv[0])) {
			return nil
		}
		raw = argv[2]
	}
	if len(raw) > 16<<10 {
		return nil
	}
	raw = shellPrefix.ReplaceAllString(raw, "")
	i := strings.IndexAny(raw, "|<>")
	if i < 0 || strings.HasPrefix(raw[i:], "||") {
		return nil
	}
	return commandGroups(raw[:i])
}

func operationHint(words []string) string {
	if len(words) == 0 {
		return "command"
	}
	exe := strings.TrimSuffix(strings.ToLower(activityBase(words[0])), ".exe")
	args := words[1:]
	if exe == "git" && len(args) >= 2 && args[0] == "-C" {
		args = args[2:]
	}
	if slices.Contains([]string{"npm", "pnpm", "yarn", "bun"}, exe) && len(args) > 0 && args[0] == "run" {
		args = args[1:]
	}
	var sub string
	if len(args) > 0 {
		sub = args[0]
	}
	switch exe {
	case "npm", "pnpm", "yarn", "bun":
		switch sub {
		case "desktop:prepare":
			return "desktop-prepare"
		case "desktop:build":
			return "desktop-build"
		case "desktop:package":
			return "desktop-package"
		case "web:build", "ui:build":
			return "web-build"
		case "chat:build":
			return "chat-build"
		case "install", "i", "ci", "add":
			return "install"
		case "check", "lint", "web:check", "chat:check", "ui:check", "typecheck", "type-check":
			return "check"
		case "test", "web:test", "chat:test", "app:test", "browser:test", "ui:test":
			return "test-command"
		case "build":
			return "build"
		}
	case "git":
		switch sub {
		case "log":
			return "git-log"
		case "diff":
			return "git-diff"
		case "status":
			return "git-status"
		}
	case "cargo", "go", "make":
		switch sub {
		case "test":
			return "test-command"
		case "build":
			return "build"
		case "check", "vet", "clippy":
			return "check"
		}
	case "pytest":
		return "test-command"
	case "ls", "find":
		return "list"
	case "head", "tail", "cat":
		return "read"
	case "rg", "grep":
		return "search"
	case "node":
		if sub == "--test" {
			return "test-command"
		}
	}
	return "command"
}

// Generic commands may identify a familiar program on the board. Never
// forward arbitrary executable names, arguments or paths, even on parse errors.
func cardProgram(words []string) string {
	for _, arg := range words[1:] {
		if activitySecret.MatchString(arg) {
			return ""
		}
	}
	name := strings.TrimSuffix(strings.ToLower(activityBase(words[0])), ".exe")
	switch name {
	case "git", "go", "npm", "pnpm", "yarn", "bun", "make", "cargo", "rustc",
		"node", "npx", "python", "python3", "pip", "uv", "ruby", "java",
		"curl", "wget", "docker", "kubectl", "ls", "find", "pwd", "cat",
		"head", "tail", "sed", "awk", "rg", "grep", "wc", "sort", "jq", "echo":
		return name
	}
	return ""
}

// The selected record may show recognized programs and familiar subcommands.
// Never surface arguments of arbitrary executables or private paths.
func displayCommand(raw string) string {
	groups := parsedCommands(raw, nil)
	if len(groups) != 1 {
		return ""
	}
	words := groups[0]
	name := publicIdentifier(activityBase(words[0]))
	action, target := wordAction(words)
	if name == "" || action == "command" && !slices.Contains([]string{"curl", "make", "echo"}, name) {
		return ""
	}
	// Preserve a short, non-sensitive literal in the authorized command
	// disclosure. Unknown arguments never appear in the board projection.
	if name == "echo" && len(words) == 2 {
		target = publicIdentifier(words[1])
	}
	output := []string{name}
	for _, arg := range words[1:] {
		switch {
		case target != "" && target == arg:
			output = append(output, target)
		case slices.Contains([]string{"test", "run", "build", "status", "diff", "fetch", "remote", "--stat", "--short", "./...", "-n", "--files"}, arg):
			output = append(output, arg)
		default:
			if output[len(output)-1] != "…" {
				output = append(output, "…")
			}
		}
	}
	return strings.Join(output, " ")
}

func wordAction(words []string) (string, string) {
	if len(words) == 0 {
		return "command", ""
	}
	exe := strings.TrimSuffix(strings.ToLower(activityBase(words[0])), ".exe")
	args := words[1:]
	switch exe {
	case "git":
		if len(args) > 2 && args[0] == "-C" {
			args = args[2:]
		}
		if len(args) > 0 && args[0] == "status" {
			return "git-status", ""
		}
		if len(args) > 0 {
			switch args[0] {
			case "diff":
				if slices.Contains(args, "--stat") {
					return "git-stat", ""
				}
				return "git-diff", ""
			case "fetch":
				return "git-fetch", ""
			case "remote":
				if len(args) == 1 || len(args) == 2 && args[1] == "-v" {
					return "git-remote", ""
				}
			}
		}
	case "cat", "get-content", "type":
		if len(args) == 1 && !strings.HasPrefix(args[0], "-") {
			return "read", publicIdentifier(activityBase(args[0]))
		}
	case "rg", "grep":
		if len(args) > 0 && args[0] == "--files" {
			return "list", ""
		}
		for len(args) > 0 && slices.Contains([]string{"-n", "-i", "-F", "-l", "-e", "--"}, args[0]) {
			args = args[1:]
		}
		if len(args) > 0 {
			return "search", publicIdentifier(args[0])
		}
	case "go":
		if len(args) > 0 && args[0] == "test" {
			return "go-test", ""
		}
		if len(args) > 0 && args[0] == "build" {
			return "build", ""
		}
	case "npm", "pnpm", "yarn", "bun":
		if len(args) > 0 && args[0] == "run" {
			args = args[1:]
		}
		if len(args) > 0 && args[0] == "build" {
			return "build", ""
		}
		if len(args) > 0 && args[0] == "test" {
			if len(args) > 1 {
				return "test", publicIdentifier(args[1])
			}
			return "test", ""
		}
	case "apply_patch":
		return "edit", ""
	}
	return "command", ""
}

// Show only a short prose line on the board. Commands, credentials and
// multi-line diagnostics remain in their original, explicitly opened context.
func cardExcerpt(text string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(text), "\n")
	line = strings.TrimSpace(line)
	if strings.ContainsAny(line, "`$=<>{}|") || strings.Contains(line, "://") || strings.Contains(line, " --") || activitySecret.MatchString(line) {
		return ""
	}
	runes := []rune(line)
	if len(runes) > 120 {
		return string(runes[:119]) + "…"
	}
	return line
}
