package pi

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type SessionSummary struct {
	ID            string
	Path          string
	Cwd           string
	Name          string
	Model         string
	ThinkingLevel string
	CreatedAt     int64
	UpdatedAt     int64
}

type SessionEntry struct {
	Type          string          `json:"type"`
	Version       int             `json:"version,omitempty"`
	ID            string          `json:"id,omitempty"`
	ParentID      *string         `json:"parentId,omitempty"`
	Timestamp     string          `json:"timestamp,omitempty"`
	Cwd           string          `json:"cwd,omitempty"`
	Name          string          `json:"name,omitempty"`
	Provider      string          `json:"provider,omitempty"`
	ModelID       string          `json:"modelId,omitempty"`
	ThinkingLevel string          `json:"thinkingLevel,omitempty"`
	Summary       string          `json:"summary,omitempty"`
	CustomType    string          `json:"customType,omitempty"`
	Content       json.RawMessage `json:"content,omitempty"`
	Display       bool            `json:"display,omitempty"`
	Message       *AgentMessage   `json:"message,omitempty"`
}

type ParsedSession struct {
	Summary SessionSummary
	Entries []SessionEntry // active branch in chronological order
}

func parseISOTimestamp(raw string) int64 {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0
	}
	if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		return t.Unix()
	}
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return t.Unix()
	}
	return 0
}

// ListSessions scans Pi's persisted JSONL session directory without launching a subprocess.
func ListSessions(sessionsDir string) ([]SessionSummary, error) {
	if strings.TrimSpace(sessionsDir) == "" {
		return nil, nil
	}
	if _, err := os.Stat(sessionsDir); errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	var out []SessionSummary
	err := filepath.WalkDir(sessionsDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() || !strings.HasSuffix(d.Name(), ".jsonl") {
			return nil
		}
		info, statErr := d.Info()
		summary, ok := readSessionSummary(path, info, statErr)
		if ok && summary.ID != "" {
			out = append(out, summary)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].UpdatedAt != out[j].UpdatedAt {
			return out[i].UpdatedAt > out[j].UpdatedAt
		}
		return out[i].ID < out[j].ID
	})
	return out, nil
}

// FindSessionFile locates the JSONL file for a Pi session ID.
func FindSessionFile(sessionsDir, sessionID string) (string, error) {
	sessionID = strings.TrimSpace(sessionID)
	if sessionID == "" || strings.TrimSpace(sessionsDir) == "" {
		return "", os.ErrNotExist
	}
	suffix := "_" + sessionID + ".jsonl"
	exact := sessionID + ".jsonl"
	var matched string
	_ = filepath.WalkDir(sessionsDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(d.Name(), ".jsonl") {
			return nil
		}
		if strings.HasSuffix(d.Name(), suffix) || d.Name() == exact {
			matched = path
			return filepath.SkipAll
		}
		return nil
	})
	if matched != "" {
		return matched, nil
	}
	// Fallback: inspect session headers in case filename doesn't match ID convention.
	_ = filepath.WalkDir(sessionsDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(d.Name(), ".jsonl") {
			return nil
		}
		if header, ok := readHeaderOnly(path); ok && header.ID == sessionID {
			matched = path
			return filepath.SkipAll
		}
		return nil
	})
	if matched == "" {
		return "", os.ErrNotExist
	}
	return matched, nil
}

func readHeaderOnly(path string) (SessionEntry, bool) {
	f, err := os.Open(path)
	if err != nil {
		return SessionEntry{}, false
	}
	defer f.Close()
	r := bufio.NewReaderSize(f, 8192)
	line, err := readLFLine(r, 1<<20)
	if err != nil && !errors.Is(err, io.EOF) {
		return SessionEntry{}, false
	}
	var entry SessionEntry
	if json.Unmarshal(bytes.TrimSpace(line), &entry) != nil || entry.Type != "session" {
		return SessionEntry{}, false
	}
	return entry, true
}

func readSessionSummary(path string, info fs.FileInfo, statErr error) (SessionSummary, bool) {
	f, err := os.Open(path)
	if err != nil {
		return SessionSummary{}, false
	}
	defer f.Close()

	var summary SessionSummary
	summary.Path = path
	firstUserText := ""
	r := bufio.NewReaderSize(f, 32*1024)
	for {
		line, err := readLFLine(r, maxFrameBytes)
		if len(bytes.TrimSpace(line)) > 0 {
			var entry SessionEntry
			if json.Unmarshal(bytes.TrimSpace(line), &entry) == nil {
				ts := parseISOTimestamp(entry.Timestamp)
				if ts > summary.UpdatedAt {
					summary.UpdatedAt = ts
				}
				switch entry.Type {
				case "session":
					if summary.ID == "" {
						summary.ID = entry.ID
						summary.Cwd = entry.Cwd
						summary.CreatedAt = ts
					}
				case "session_info":
					if strings.TrimSpace(entry.Name) != "" {
						summary.Name = strings.TrimSpace(entry.Name)
					}
				case "model_change":
					if key := ModelKey(entry.Provider, entry.ModelID); key != "" {
						summary.Model = key
					}
				case "thinking_level_change":
					if entry.ThinkingLevel != "" {
						summary.ThinkingLevel = entry.ThinkingLevel
					}
				case "message":
					if entry.Message != nil {
						if entry.Message.Role == "user" && firstUserText == "" {
							text, _ := ExtractContentText(entry.Message.Content)
							firstUserText = strings.TrimSpace(text)
						}
						if entry.Message.Role == "assistant" {
							if key := ModelKey(entry.Message.Provider, entry.Message.Model); key != "" {
								summary.Model = key
							}
						}
					}
				}
			}
		}
		if err != nil {
			break
		}
	}
	if summary.ID == "" {
		return SessionSummary{}, false
	}
	if summary.Name == "" {
		summary.Name = truncateTitle(firstUserText)
	}
	if statErr == nil && info != nil {
		mtime := info.ModTime().Unix()
		if mtime > summary.UpdatedAt {
			summary.UpdatedAt = mtime
		}
		if summary.CreatedAt == 0 {
			summary.CreatedAt = mtime
		}
	}
	if summary.UpdatedAt == 0 {
		summary.UpdatedAt = summary.CreatedAt
	}
	return summary, true
}

// ReadSessionFile parses a Pi session JSONL file and extracts the active branch
// from the latest appended leaf back to its root.
func ReadSessionFile(path string) (*ParsedSession, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	var summary SessionSummary
	summary.Path = path
	var all []SessionEntry
	byID := map[string]SessionEntry{}
	var lastTreeID string
	firstUserText := ""

	r := bufio.NewReaderSize(f, 64*1024)
	for {
		line, err := readLFLine(r, maxFrameBytes)
		trimmed := bytes.TrimSpace(line)
		if len(trimmed) > 0 {
			var entry SessionEntry
			if json.Unmarshal(trimmed, &entry) == nil {
				ts := parseISOTimestamp(entry.Timestamp)
				if ts > summary.UpdatedAt {
					summary.UpdatedAt = ts
				}
				if entry.Type == "session" {
					summary.ID = entry.ID
					summary.Cwd = entry.Cwd
					summary.CreatedAt = ts
				} else {
					all = append(all, entry)
					if entry.ID != "" {
						byID[entry.ID] = entry
						lastTreeID = entry.ID
					}
					if entry.Type == "session_info" && strings.TrimSpace(entry.Name) != "" {
						summary.Name = strings.TrimSpace(entry.Name)
					}
				}
			}
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			if errors.Is(err, errFrameTooLarge) {
				continue
			}
			return nil, err
		}
	}
	if summary.ID == "" {
		return nil, errors.New("Pi 会话文件缺少会话头")
	}

	// Walk active branch from current leaf back to root if tree IDs are present.
	var active []SessionEntry
	if lastTreeID != "" {
		seen := map[string]bool{}
		cur := lastTreeID
		for cur != "" && !seen[cur] {
			seen[cur] = true
			entry, ok := byID[cur]
			if !ok {
				break
			}
			active = append(active, entry)
			if entry.ParentID == nil {
				break
			}
			cur = *entry.ParentID
		}
		for i, j := 0, len(active)-1; i < j; i, j = i+1, j-1 {
			active[i], active[j] = active[j], active[i]
		}
	} else {
		active = all
	}

	for _, entry := range active {
		switch entry.Type {
		case "session_info":
			if strings.TrimSpace(entry.Name) != "" {
				summary.Name = strings.TrimSpace(entry.Name)
			}
		case "model_change":
			if key := ModelKey(entry.Provider, entry.ModelID); key != "" {
				summary.Model = key
			}
		case "thinking_level_change":
			if entry.ThinkingLevel != "" {
				summary.ThinkingLevel = entry.ThinkingLevel
			}
		case "message":
			if entry.Message != nil {
				if entry.Message.Role == "user" && firstUserText == "" {
					text, _ := ExtractContentText(entry.Message.Content)
					firstUserText = strings.TrimSpace(text)
				}
				if entry.Message.Role == "assistant" {
					if key := ModelKey(entry.Message.Provider, entry.Message.Model); key != "" {
						summary.Model = key
					}
				}
			}
		}
	}
	if summary.Name == "" {
		summary.Name = truncateTitle(firstUserText)
	}
	if info, err := os.Stat(path); err == nil {
		if mtime := info.ModTime().Unix(); mtime > summary.UpdatedAt {
			summary.UpdatedAt = mtime
		}
		if summary.CreatedAt == 0 {
			summary.CreatedAt = info.ModTime().Unix()
		}
	}
	return &ParsedSession{Summary: summary, Entries: active}, nil
}

func truncateTitle(text string) string {
	text = strings.TrimSpace(text)
	if idx := strings.IndexAny(text, "\r\n"); idx >= 0 {
		text = strings.TrimSpace(text[:idx])
	}
	runes := []rune(text)
	if len(runes) > 160 {
		return string(runes[:160])
	}
	return text
}
