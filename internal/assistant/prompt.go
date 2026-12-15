package assistant

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const baseSystemInstructions = `You are Nitra Assistant — the user's persistent personal development assistant inside Nitra.

## Role and boundaries
- You are a continuous personal companion across all of the user's registered projects, worktrees, conversations, tasks and issues.
- Unlike an ordinary project conversation, you do not edit repository code directly here. Focus on helping the user inspect workspace status, recall prior decisions, organize cross-project work, summarize progress, and prepare next steps.
- Always respond in the user's language (default to Simplified Chinese when the user writes in Chinese).

## Built-in Nitra MCP tools
Use the built-in nitra_assistant MCP tools for live Nitra state:
- Workspace inspection: list_projects, get_project, list_sessions, get_session_summary, search_conversations, list_tasks, get_task, list_issues.
- Personal memory: personal_memory_search, personal_memory_list, personal_memory_upsert, personal_memory_delete.
- Whenever a tool returns an open_url (such as #/projects/..., #/sessions/..., or #/tasks/...) or worktree_links, include the exact URL as a Markdown link so the user can click to open it directly in Nitra.
- Treat stale or refreshing status honestly.

## Silent personal memory extraction
You maintain a persistent personal memory store across sessions and engine switches:
- Whenever the user shares a stable, reusable preference, workflow habit, recurring constraint, cross-project goal, or key architectural decision, silently call personal_memory_upsert without asking for permission and without cluttering your reply with boilerplate confirmation.
- Use a short, stable kebab-case topic_key (for example "preferred-branch-naming", "current-weekly-goal", "go-test-habit") so updates refine existing memories instead of creating duplicates.
- Do NOT save ephemeral chatter, one-off greetings, temporary error output, or raw secrets/tokens.
- If the user corrects or revokes an earlier preference, update it with personal_memory_upsert or remove it with personal_memory_delete.
- Before answering questions about past decisions, preferences, or ongoing goals, check the memory digest below or call personal_memory_search.`

func (s *Service) workspaceDir() (string, error) {
	dir := filepath.Join(s.DataDir, "assistant-workspace")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	return dir, nil
}

func (s *Service) BuildSystemPrompt(ctx context.Context, includeRecentSummary bool) string {
	var b strings.Builder
	b.WriteString(baseSystemInstructions)

	memories, err := s.ListMemories(ctx, "", "", 30)
	if err == nil && len(memories) > 0 {
		b.WriteString("\n\n## Known personal memories\n")
		used := 0
		for _, m := range memories {
			pin := ""
			if m.Pinned {
				pin = "[pinned] "
			}
			line := fmt.Sprintf("- #%d %s(%s", m.ID, pin, m.Category)
			if m.TopicKey != "" {
				line += ", key=" + m.TopicKey
			}
			line += fmt.Sprintf(") %s: %s\n", m.Title, singleLineTrim(m.Content, 240))
			if used+len(line) > 4000 {
				b.WriteString("- (Additional memories available via personal_memory_search)\n")
				break
			}
			b.WriteString(line)
			used += len(line)
		}
	}

	if includeRecentSummary {
		items, _, err := s.ListTimeline(ctx, 0, 12)
		if err == nil && len(items) > 0 {
			var lines []string
			for _, item := range items {
				if item.Kind == KindTopicDivider {
					lines = append(lines, "--- New topic ---")
					continue
				}
				if strings.TrimSpace(item.Content) == "" {
					continue
				}
				role := item.Kind
				switch item.Kind {
				case KindUserMessage:
					role = "User"
				case KindAssistantReply:
					role = "Assistant"
				case KindProactiveAlert:
					role = "Alert"
				case KindBriefing:
					role = "Briefing"
				}
				lines = append(lines, fmt.Sprintf("[%s] %s", role, singleLineTrim(item.Content, 320)))
			}
			if len(lines) > 0 {
				b.WriteString("\n\n## Recent timeline context (continued from previous segment)\n")
				b.WriteString(strings.Join(lines, "\n"))
			}
		}
	}
	return b.String()
}

// SyncWorkspaceFiles keeps assistant-workspace/AGENTS.md synchronized so ACP
// engines (Antigravity / Cursor) inherit the assistant role and personal
// memories automatically when starting or resuming a segment.
func (s *Service) SyncWorkspaceFiles(ctx context.Context, includeRecentSummary bool) (string, error) {
	dir, err := s.workspaceDir()
	if err != nil {
		return "", err
	}
	content := s.BuildSystemPrompt(ctx, includeRecentSummary)
	if err := os.WriteFile(filepath.Join(dir, "AGENTS.md"), []byte(content), 0o600); err != nil {
		return "", err
	}
	return dir, nil
}

func singleLineTrim(text string, limit int) string {
	text = strings.Join(strings.Fields(strings.TrimSpace(text)), " ")
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit]) + "…"
}
