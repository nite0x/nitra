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

func runAction(e HistoryEntry) (string, string) {
	if len(e.CommandActions) == 1 {
		action := e.CommandActions[0]
		switch action.Type {
		case "read":
			return "read", publicIdentifier(activityBase(action.Path))
		case "listFiles", "list_files":
			return "list", publicIdentifier(activityBase(action.Path))
		case "search":
			if e.Kind == "command" {
				if op, target := commandAction(e.Command); op == "search" {
					return op, target
				}
			}
			return "search", ""
		}
	}
	if e.Kind == "command" {
		return commandAction(e.Command)
	}
	return toolAction(e)
}

// This is a display parser, not a shell. Reject compound statements,
// unbalanced quotes and expansions rather than evaluating any input.
func commandWords(raw string) []string {
	if len(raw) > 16<<10 || strings.ContainsAny(raw, ";&|<>$%\x60\r\n\x00") {
		return nil
	}
	var words []string
	for raw = strings.TrimSpace(raw); raw != ""; raw = strings.TrimSpace(raw) {
		if raw[0] == '\'' || raw[0] == '"' {
			end := strings.IndexByte(raw[1:], raw[0]) + 1
			if end == 0 || end+1 < len(raw) && raw[end+1] != ' ' && raw[end+1] != '\t' {
				return nil
			}
			words = append(words, raw[1:end])
			raw = raw[end+1:]
		} else {
			end := strings.IndexAny(raw, " \t")
			if end < 0 {
				end = len(raw)
			}
			if strings.ContainsAny(raw[:end], "'\"") {
				return nil
			}
			words = append(words, raw[:end])
			raw = raw[end:]
		}
	}
	return words
}

func unwrappedCommand(raw string) []string {
	words := commandWords(raw)
	for depth := 0; depth < 4 && len(words) > 0; depth++ {
		exe := strings.TrimSuffix(strings.ToLower(activityBase(words[0])), ".exe")
		args := words[1:]
		switch exe {
		case "bash", "sh", "zsh", "powershell", "pwsh", "cmd":
			if exe == "powershell" || exe == "pwsh" || exe == "cmd" {
				for len(args) > 0 && slices.Contains([]string{"-noprofile", "-noninteractive", "-nologo", "/d", "/s"}, strings.ToLower(args[0])) {
					args = args[1:]
				}
			}
			if len(args) < 2 {
				return nil
			}
			flag := strings.ToLower(args[0])
			switch exe {
			case "cmd":
				if flag != "/c" {
					return nil
				}
			case "powershell", "pwsh":
				if flag != "-command" && flag != "-c" {
					return nil
				}
			default:
				if flag != "-c" && flag != "-lc" {
					return nil
				}
				words = commandWords(args[1])
				continue
			}
			words = args[1:]
			if len(words) == 1 {
				words = commandWords(words[0])
			}
			continue
		default:
			return words
		}
	}
	return nil
}

// The selected record can show the program and familiar subcommands. Mask
// everything else, including arguments to commands we do not recognize.
func displayCommand(raw string) string {
	words := unwrappedCommand(raw)
	if len(words) == 0 {
		return ""
	}
	name := publicIdentifier(activityBase(words[0]))
	if name == "" {
		return ""
	}
	var output []string
	output = append(output, name)
	_, target := wordAction(words)
	for _, arg := range words[1:] {
		switch {
		case target != "" && target == arg:
			output = append(output, target)
		case slices.Contains([]string{"test", "run", "build", "status", "diff", "--stat", "--short", "./...", "-n", "--files"}, arg):
			output = append(output, arg)
		default:
			if output[len(output)-1] != "…" {
				output = append(output, "…")
			}
		}
	}
	return strings.Join(output, " ")
}

func commandAction(raw string) (string, string) {
	return wordAction(unwrappedCommand(raw))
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
		if len(args) > 0 && args[0] == "diff" && slices.Contains(args, "--stat") {
			return "git-stat", ""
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
