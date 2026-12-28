package session

import (
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
)

// Only user-visible messages and command records cross the HTTP boundary.
// Do not forward raw thread items (which can contain internal reasoning).
type HistoryEntry struct {
	TurnVerification         string   `json:"turn_verification,omitempty"`
	TurnVerificationFailures []string `json:"turn_verification_failures,omitempty"`

	Revision        uint64 `json:"revision,omitempty"`
	argv            []string
	Step            *RunStep               `json:"step,omitempty"`
	Children        []RunChild             `json:"children,omitempty"`
	RunID           string                 `json:"run_id,omitempty"`
	TurnStatus      string                 `json:"turn_status,omitempty"`
	TurnDurationMs  int64                  `json:"turn_duration_ms,omitempty"`
	TurnWaitMs      int64                  `json:"turn_wait_ms,omitempty"`
	TurnTokens      int64                  `json:"turn_tokens,omitempty"`
	TurnStepCount   int                    `json:"turn_step_count,omitempty"`
	TurnFiles       []HistoryFileChange    `json:"turn_files,omitempty"`
	CommandActions  []HistoryCommandAction `json:"command_actions,omitempty"`
	ActivityType    string                 `json:"activity_type,omitempty"`
	FileChanges     []HistoryFileChange    `json:"file_changes,omitempty"`
	LocalImages     map[string]string      `json:"local_images,omitempty"`
	Visualizations  map[string]string      `json:"visualizations,omitempty"`
	LocalImagePaths []string               `json:"-"`
	ID              string                 `json:"id"`
	TurnID          string                 `json:"turn_id"`
	Kind            string                 `json:"kind"`
	Text            string                 `json:"text,omitempty"`
	Command         string                 `json:"command,omitempty"`
	Cwd             string                 `json:"cwd,omitempty"`
	Status          string                 `json:"status,omitempty"`
	Output          *string                `json:"output"`
	ExitCode        *int                   `json:"exit_code"`
	DurationMs      *int64                 `json:"duration_ms"`
	StartedAtMs     *int64                 `json:"started_at_ms"`
	CompletedAtMs   *int64                 `json:"completed_at_ms"`
	Tool            string                 `json:"tool,omitempty"`
	Images          []string               `json:"images,omitempty"`
	Delivery        string                 `json:"delivery,omitempty"`
	Questions       []ChatQuestion         `json:"questions,omitempty"`
	QuestionStatus  string                 `json:"question_status,omitempty"`
}

// Command descriptions contain only the public action category and file path.
type HistoryCommandAction struct {
	Type string `json:"type"`
	Path string `json:"path,omitempty"`
}

// Keep file identities and counts separate from the bounded text preview.
// A large patch must not hide the remaining files in the same operation.
type HistoryFileChange struct {
	TurnDiff      bool   `json:"turn_diff,omitempty"`
	Patch         string `json:"patch,omitempty"`
	delta         bool
	BindingID     string `json:"binding_id,omitempty"`
	CountsUnknown bool   `json:"counts_unknown,omitempty"`
	Path          string `json:"path"`
	Additions     int    `json:"additions"`
	Deletions     int    `json:"deletions"`
}

func historyFileChange(path, diff string) HistoryFileChange {
	file := HistoryFileChange{Path: path}
	inHunk := false
	for _, line := range strings.Split(diff, "\n") {
		if strings.HasPrefix(line, "@@ ") {
			inHunk = true
			continue
		}
		if !inHunk && (strings.HasPrefix(line, "+++ ") || strings.HasPrefix(line, "--- ")) {
			continue
		}
		if strings.HasPrefix(line, "+") {
			file.Additions++
		}
		if strings.HasPrefix(line, "-") {
			file.Deletions++
		}
	}
	return file
}

type codexHistoryItem struct {
	ParentID      string   `json:"parentThreadId"`
	SenderID      string   `json:"senderThreadId"`
	Argv          []string `json:"argv"`
	AgentThreadID string   `json:"agentThreadId"`
	AgentPath     string   `json:"agentPath"`
	AgentKind     string   `json:"kind"`
	AgentModel    string   `json:"model"`
	ReceiverIDs   []string `json:"receiverThreadIds"`
	AgentStates   map[string]struct {
		Message string `json:"message"`
		Status  string `json:"status"`
	} `json:"agentsStates"`
	ID               string                   `json:"id"`
	Type             string                   `json:"type"`
	Content          json.RawMessage          `json:"content"`
	Text             string                   `json:"text"`
	Delivery         string                   `json:"delivery"`
	Questions        []asyncUserInputQuestion `json:"questions"`
	Command          string                   `json:"command"`
	CommandActions   []HistoryCommandAction   `json:"commandActions"`
	Cwd              string                   `json:"cwd"`
	Status           string                   `json:"status"`
	AggregatedOutput *string                  `json:"aggregatedOutput"`
	ExitCode         *int                     `json:"exitCode"`
	DurationMs       *int64                   `json:"durationMs"`
	StartedAtMs      *int64                   `json:"startedAtMs"`
	CompletedAtMs    *int64                   `json:"completedAtMs"`
	Server           string                   `json:"server"`
	Tool             string                   `json:"tool"`
	Query            string                   `json:"query"`
	Path             string                   `json:"path"`
	Review           string                   `json:"review"`
	Result           json.RawMessage          `json:"result"`
	Changes          []struct {
		Path string `json:"path"`
		Diff string `json:"diff"`
	} `json:"changes"`
}

type codexHistoryEntry struct {
	TurnID        string           `json:"turnId"`
	Item          codexHistoryItem `json:"item"`
	StartedAtMs   *int64           `json:"startedAtMs"`
	CompletedAtMs *int64           `json:"completedAtMs"`
}

type SessionHistory struct {
	Session        codex.Session  `json:"session"`
	Entries        []HistoryEntry `json:"entries"`
	NextCursor     *string        `json:"next_cursor"`
	HasUserMessage bool           `json:"has_user_message"`
}

func providerTimestamp(envelope, item *int64) *int64 {
	if envelope != nil && *envelope > 0 {
		return envelope
	}
	if item != nil && *item > 0 {
		return item
	}
	return nil
}

func visibleHistoryEntry(raw codexHistoryEntry) (HistoryEntry, bool) {
	i := raw.Item
	e := HistoryEntry{ID: i.ID, TurnID: raw.TurnID, StartedAtMs: providerTimestamp(raw.StartedAtMs, i.StartedAtMs), CompletedAtMs: providerTimestamp(raw.CompletedAtMs, i.CompletedAtMs)}
	switch i.Type {
	case "userMessage":
		e.Kind = "user"
		var inputs []struct {
			Type string `json:"type"`
			Text string `json:"text"`
			Path string `json:"path"`
			Name string `json:"name"`
			URL  string `json:"url"`
		}
		if err := json.Unmarshal(i.Content, &inputs); err != nil {
			e.Text = "[无法读取此消息内容]"
			return e, true
		}
		parts := []string{}
		for _, input := range inputs {
			switch input.Type {
			case "text":
				parts = append(parts, input.Text)
			case "image":
				// Only validated inline images cross this boundary. Never fetch an
				// arbitrary URL or expose local files through a history preview.
				if len(e.Images) < 4 && validateChatImages([]string{input.URL}) == nil {
					e.Images = append(e.Images, input.URL)
				} else {
					parts = append(parts, "[图片附件]")
				}
			case "localImage":
				e.LocalImagePaths = append(e.LocalImagePaths, input.Path)
				e.Images = append(e.Images, input.Path)
			case "audio", "localAudio":
				parts = append(parts, "[音频附件]")
			case "skill":
				parts = append(parts, "[技能] "+input.Name)
			case "mention":
				parts = append(parts, "[引用] "+input.Name)
			default:
				parts = append(parts, "[附件]")
			}
		}
		e.Text = strings.Join(parts, "\n\n")
	case "agentMessage":
		e.Kind, e.Text = "assistant", i.Text
		if i.Delivery == "async" && len(i.Questions) > 0 {
			e.Delivery, e.Questions = "async", asyncChatQuestions(i.Questions)
		}
	case "commandExecution":
		e.argv = i.Argv
		e.Kind, e.Command, e.Cwd, e.Status = "command", i.Command, i.Cwd, i.Status
		e.Output, e.ExitCode, e.DurationMs = i.AggregatedOutput, i.ExitCode, i.DurationMs
		for _, action := range i.CommandActions {
			if len(e.CommandActions) >= 100 {
				break
			}
			switch action.Type {
			case "read", "listFiles", "search", "unknown":
				if len(action.Path) > 4096 {
					action.Path = ""
				}
				e.CommandActions = append(e.CommandActions, action)
			}
		}
	case "fileChange":
		e.Kind, e.Status = "change", i.Status
		for _, change := range i.Changes {
			file := historyFileChange(change.Path, change.Diff)
			// A Codex fileChange is the patch applied by one call. Other
			// providers can send cumulative snapshots of an entire checkout.
			file.delta = change.Diff != ""
			e.FileChanges = append(e.FileChanges, file)
			e.Text += change.Path + "\n" + change.Diff + "\n"
		}
	case "plan":
		e.Kind, e.Text, e.Tool = "activity", i.Text, "计划"
	case "mcpToolCall", "dynamicToolCall", "collabAgentToolCall":
		if i.Type == "collabAgentToolCall" {
			run := ChatRun{session: i.SenderID, state: ChatState{TurnID: raw.TurnID}}
			run.observeChildren(i)
			e.Children = run.turnMetadataLocked().Children
		}
		// Tool names/status are useful progress. Raw arguments/results may
		// contain credentials or internal payloads and stay with Codex.
		e.Kind, e.Tool, e.Status, e.DurationMs = "activity", i.Tool, i.Status, i.DurationMs
		if i.Server != "" {
			e.Tool = i.Server + " · " + i.Tool
		}
	case "webSearch":
		e.Kind, e.Tool, e.Text = "activity", "网页搜索", i.Query
	case "imageView":
		e.Kind, e.Tool, e.Text = "activity", "查看图片", i.Path
		e.LocalImagePaths, e.Images = []string{i.Path}, []string{i.Path}
	case "imageGeneration":
		e.Kind, e.Tool, e.Status = "assistant", "生成图片", i.Status
		var result string
		_ = json.Unmarshal(i.Result, &result)
		if result == "" && i.Status != "completed" && i.Status != "failed" {
			e.Kind, e.Text = "activity", "正在生成图片…"
		} else if image, err := historyImageURL(result); err == nil {
			e.Images = []string{image}
		} else {
			e.Text = "生成的图片暂不可预览。"
		}
	case "contextCompaction":
		e.Kind, e.Tool, e.Text = "activity", "上下文整理", "Codex 已整理对话上下文"
	case "enteredReviewMode", "exitedReviewMode":
		e.Kind, e.Tool, e.Text = "activity", "代码审查", i.Review
	default:
		return e, false
	}
	if e.Kind == "activity" {
		e.ActivityType = i.Type
		if e.Status == "" {
			e.Status = i.Status
		}
	}
	e.Text = boundedChatText(e.Text)
	if e.Output != nil {
		out := boundedChatText(*e.Output)
		e.Output = &out
	}
	return e, true
}

func readSessionHistory(c codex.SessionClient, s codex.Session, cursor string) (SessionHistory, error) {
	history := SessionHistory{Session: s, Entries: []HistoryEntry{}}
	// The list endpoint only needs the title. Keep previews out of the history
	// response as well; the actual messages are represented by entries below.
	history.Session.Name = sessionName(s)
	history.Session.Preview = ""
	history.Session.Path = ""
	params := map[string]any{"threadId": s.ID, "sortDirection": "desc"}
	if cursor != "" {
		params["cursor"] = cursor
	}
	if s.HistoryMode == "paginated" {
		params["limit"] = 200
		var page struct {
			Data       []codexHistoryEntry `json:"data"`
			NextCursor *string             `json:"nextCursor"`
		}
		if err := callHistoryPage(c, "thread/items/list", params, &page); err != nil {
			return history, err
		}
		slices.Reverse(page.Data)
		for _, raw := range page.Data {
			if e, ok := visibleHistoryEntry(raw); ok {
				history.Entries = append(history.Entries, e)
			}
		}
		history.NextCursor = page.NextCursor
	} else {
		// Legacy threads do not support item pagination. Page bounded batches of
		// complete turns instead; items inside each turn are already chronological.
		params["limit"], params["itemsView"] = 20, "full"
		var page struct {
			Data []struct {
				ID         string             `json:"id"`
				Status     string             `json:"status"`
				DurationMs int64              `json:"durationMs"`
				Items      []codexHistoryItem `json:"items"`
			} `json:"data"`
			NextCursor *string `json:"nextCursor"`
		}
		if err := callHistoryPage(c, "thread/turns/list", params, &page); err != nil {
			return history, err
		}
		slices.Reverse(page.Data)
		for _, turn := range page.Data {
			for _, item := range turn.Items {
				if e, ok := visibleHistoryEntry(codexHistoryEntry{TurnID: turn.ID, Item: item}); ok {
					e.TurnStatus = turn.Status
					e.TurnDurationMs = max(0, turn.DurationMs)
					history.Entries = append(history.Entries, e)
				}
			}
		}
		history.NextCursor = page.NextCursor
	}
	for _, entry := range history.Entries {
		if entry.Kind == "user" {
			history.HasUserMessage = true
			break
		}
	}
	return history, nil
}

func callHistoryPage(c codex.SessionClient, method string, params map[string]any, result any) error {
	for {
		err := c.Call(method, params, result)
		limit := params["limit"].(int)
		if !errors.Is(err, codex.ErrSessionMessageTooLarge) || limit <= 1 {
			return err
		}
		params["limit"] = max(1, limit/2)
	}
}

func (a *Service) HistorySessionAllowed(w http.ResponseWriter, r *http.Request) bool {
	_, ok := a.requestSession(w, r)
	return ok
}
func (a *Service) SessionHistoryHandler(w http.ResponseWriter, r *http.Request) {
	record, ok := a.requestSession(w, r)
	if !ok {
		return
	}
	if record.Provider == model.ProviderCodexCloud {
		a.cloudHistory(w, r, record)
		return
	}
	if model.IsACPProvider(model.NormalizeProvider(record.Provider)) {
		history, err := a.readACPHistory(r.Context(), record, false, r.URL.Query().Get("cached") == "1")
		if err != nil {
			code := acpHistoryErrorCode(err)
			httpx.RequestLogger(r.Context()).Warn("ACP session history load failed", "session_id", record.ID, "provider", record.Provider, "code", code, "error", err)
			httpx.WriteErrorCode(w, 503, code, "无法读取 "+model.ProviderName(record.Provider)+" 对话历史："+err.Error())
			return
		}
		a.prepareHistoryMedia(record.ID, history.Entries)
		a.writeSessionHistory(w, r, history)
		return
	}
	if model.IsPiProvider(record.Provider) {
		history, err := a.readPiSessionHistory(r.Context(), record, false)
		if err != nil {
			httpx.WriteError(w, 503, "无法读取 Pi 对话历史："+err.Error())
			return
		}
		a.prepareHistoryMedia(record.ID, history.Entries)
		a.writeSessionHistory(w, r, history)
		return
	}
	c, err := a.openSessions(r.Context())
	if err != nil {
		httpx.WriteError(w, 503, err.Error())
		return
	}
	defer c.Close()
	titleObservedAt := time.Now().UnixNano()
	s, err := codex.ReadSession(c, r.PathValue("session"))
	if err != nil {
		httpx.WriteError(w, 503, "无法读取对话详情："+err.Error())
		return
	}
	if err := a.SaveSession(s, "codex", titleObservedAt); err != nil {
		httpx.DbError(w, err)
		return
	}
	if cached, err := a.Execution.Store.Session(s.ID); err == nil {
		s.Name = cached.Name
	}
	s.NitraAssistant = record.NitraAssistant
	history, err := readSessionHistory(c, s, r.URL.Query().Get("cursor"))
	if err != nil {
		httpx.WriteError(w, 503, "无法读取对话历史："+err.Error())
		return
	}
	a.prepareHistoryMedia(s.ID, history.Entries)
	if err := a.decorateAsyncQuestions(r.Context(), s.ID, history.Entries); err != nil {
		httpx.DbError(w, err)
		return
	}
	a.writeSessionHistory(w, r, history)
}
