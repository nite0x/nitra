package pi

import (
	"encoding/json"
	"strings"
)

type Event struct {
	Type string
	Raw  json.RawMessage
}

type Model struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	API           string   `json:"api"`
	Provider      string   `json:"provider"`
	BaseURL       string   `json:"baseUrl"`
	Reasoning     bool     `json:"reasoning"`
	Input         []string `json:"input"`
	ContextWindow int      `json:"contextWindow"`
	MaxTokens     int      `json:"maxTokens"`
}

func ModelKey(provider, id string) string {
	provider = strings.TrimSpace(provider)
	id = strings.TrimSpace(id)
	if id == "" || id == "unknown" {
		return ""
	}
	if provider == "" || provider == "unknown" {
		return id
	}
	return provider + "/" + id
}

func SplitModelKey(key string) (provider, id string) {
	key = strings.TrimSpace(key)
	if key == "" {
		return "", ""
	}
	if idx := strings.Index(key, "/"); idx > 0 {
		return key[:idx], key[idx+1:]
	}
	return "", key
}

type State struct {
	Model                 *Model `json:"model,omitempty"`
	ThinkingLevel         string `json:"thinkingLevel,omitempty"`
	IsStreaming           bool   `json:"isStreaming"`
	IsCompacting          bool   `json:"isCompacting"`
	SteeringMode          string `json:"steeringMode,omitempty"`
	FollowUpMode          string `json:"followUpMode,omitempty"`
	SessionFile           string `json:"sessionFile,omitempty"`
	SessionID             string `json:"sessionId,omitempty"`
	SessionName           string `json:"sessionName,omitempty"`
	AutoCompactionEnabled bool   `json:"autoCompactionEnabled"`
	MessageCount          int    `json:"messageCount"`
	PendingMessageCount   int    `json:"pendingMessageCount"`
}

type CommandInfo struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Source      string `json:"source,omitempty"`
}

type PromptResponse struct {
	Disposition string `json:"disposition"`
}

type ImageContent struct {
	Type     string `json:"type"`
	Data     string `json:"data"`
	MimeType string `json:"mimeType"`
}

type ContentBlock struct {
	Type      string          `json:"type"`
	Text      string          `json:"text,omitempty"`
	Thinking  string          `json:"thinking,omitempty"`
	ID        string          `json:"id,omitempty"`
	Name      string          `json:"name,omitempty"`
	Arguments json.RawMessage `json:"arguments,omitempty"`
	Data      string          `json:"data,omitempty"`
	MimeType  string          `json:"mimeType,omitempty"`
}

type AgentMessage struct {
	Role         string          `json:"role"`
	Content      json.RawMessage `json:"content,omitempty"`
	ToolCallID   string          `json:"toolCallId,omitempty"`
	ToolName     string          `json:"toolName,omitempty"`
	IsError      bool            `json:"isError,omitempty"`
	Provider     string          `json:"provider,omitempty"`
	Model        string          `json:"model,omitempty"`
	StopReason   string          `json:"stopReason,omitempty"`
	ErrorMessage string          `json:"errorMessage,omitempty"`
	Command      string          `json:"command,omitempty"`
	Output       string          `json:"output,omitempty"`
	ExitCode     *int            `json:"exitCode,omitempty"`
	Cancelled    bool            `json:"cancelled,omitempty"`
	Timestamp    int64           `json:"timestamp,omitempty"`
}

type AssistantMessageEvent struct {
	Type         string       `json:"type"`
	ContentIndex int          `json:"contentIndex"`
	Delta        string       `json:"delta,omitempty"`
	Content      string       `json:"content,omitempty"`
	ID           string       `json:"id,omitempty"`
	ToolName     string       `json:"toolName,omitempty"`
	ToolCall     *ToolCallObj `json:"toolCall,omitempty"`
	Reason       string       `json:"reason,omitempty"`
	Error        string       `json:"error,omitempty"`
}

type ToolCallObj struct {
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments,omitempty"`
}

type MessageEvent struct {
	Type    string       `json:"type"`
	Message AgentMessage `json:"message"`
}

type MessageUpdateEvent struct {
	Type                  string                `json:"type"`
	AssistantMessageEvent AssistantMessageEvent `json:"assistantMessageEvent"`
}

type ToolExecutionResult struct {
	Content []ContentBlock  `json:"content,omitempty"`
	Details json.RawMessage `json:"details,omitempty"`
}

type ToolExecutionEvent struct {
	Type          string               `json:"type"`
	ToolCallID    string               `json:"toolCallId"`
	ToolName      string               `json:"toolName"`
	Args          json.RawMessage      `json:"args,omitempty"`
	PartialResult *ToolExecutionResult `json:"partialResult,omitempty"`
	Result        *ToolExecutionResult `json:"result,omitempty"`
	IsError       bool                 `json:"isError,omitempty"`
	DurationMs    *int64               `json:"durationMs,omitempty"`
}

type AgentSettledEvent struct {
	Type    string `json:"type"`
	Aborted bool   `json:"aborted"`
}

type AutoRetryEvent struct {
	Type         string `json:"type"`
	Attempt      int    `json:"attempt"`
	MaxAttempts  int    `json:"maxAttempts"`
	DelayMs      int    `json:"delayMs"`
	ErrorMessage string `json:"errorMessage,omitempty"`
	Success      bool   `json:"success"`
	FinalError   string `json:"finalError,omitempty"`
}

type SessionInfoChangedEvent struct {
	Type string `json:"type"`
	Name string `json:"name,omitempty"`
}

type ExtensionUIRequest struct {
	Type        string   `json:"type"`
	ID          string   `json:"id"`
	Method      string   `json:"method"`
	Title       string   `json:"title,omitempty"`
	Message     string   `json:"message,omitempty"`
	Options     []string `json:"options,omitempty"`
	Placeholder string   `json:"placeholder,omitempty"`
	Prefill     string   `json:"prefill,omitempty"`
	Timeout     int      `json:"timeout,omitempty"`
	NotifyType  string   `json:"notifyType,omitempty"`
}

func ExtractContentText(raw json.RawMessage) (string, []string) {
	if len(raw) == 0 || string(raw) == "null" {
		return "", nil
	}
	var plain string
	if json.Unmarshal(raw, &plain) == nil {
		return plain, nil
	}
	var blocks []ContentBlock
	if json.Unmarshal(raw, &blocks) != nil {
		return "", nil
	}
	var text strings.Builder
	var images []string
	for _, b := range blocks {
		switch b.Type {
		case "text":
			if b.Text != "" {
				text.WriteString(b.Text)
			}
		case "image":
			if b.Data != "" && b.MimeType != "" {
				images = append(images, "data:"+b.MimeType+";base64,"+b.Data)
			}
		}
	}
	return text.String(), images
}

func ExtractToolResultText(res *ToolExecutionResult) string {
	if res == nil {
		return ""
	}
	var parts []string
	for _, b := range res.Content {
		if b.Type == "text" && b.Text != "" {
			parts = append(parts, b.Text)
		}
	}
	return strings.Join(parts, "\n")
}
