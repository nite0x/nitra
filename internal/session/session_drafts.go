package session

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
)

// Drafts belong to the execution environment and target/session, not the random
// HTTP port used by the desktop sidecar. This survives both page and app restarts.
func (a *Service) DraftHandler(w http.ResponseWriter, r *http.Request) {
	key := r.URL.Query().Get("key")
	if len(key) == 0 || len(key) > 2000 {
		httpx.WriteError(w, 400, "草稿标识无效")
		return
	}
	// Remote queued input must never be picked up by a trusted desktop composer.
	if httpx.IsBrowser(r) {
		key = "remote:" + key
	}
	if r.Method == "GET" {
		payload, err := a.Execution.Store.Draft(r.Context(), key)
		if errors.Is(err, sql.ErrNoRows) {
			httpx.WriteJSON(w, 200, nil)
			return
		}
		if err != nil {
			httpx.DbError(w, err)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(payload))
		return
	}
	var draft struct {
		Queued []string `json:"queued,omitempty"`
		Quote  *struct {
			Text      string `json:"text"`
			MessageID string `json:"messageId"`
		} `json:"quote,omitempty"`
		Text             string `json:"text"`
		AssistantRequest *struct {
			ID       string                   `json:"request_id"`
			Text     string                   `json:"text"`
			Settings *model.AssistantSettings `json:"settings,omitempty"`
			Context  *struct {
				EnvironmentID string `json:"environment_id"`
				ProjectID     string `json:"project_id,omitempty"`
			} `json:"context,omitempty"`
		} `json:"assistant_request,omitempty"`
		AssistantSettings *model.AssistantSettings `json:"assistant_settings,omitempty"`
		Images            []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
			Type string `json:"contentType"`
			URL  string `json:"url"`
		} `json:"images"`
		Files []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
			Type string `json:"contentType"`
			Text string `json:"text"`
		} `json:"files,omitempty"`
		CloudEnvironment *string      `json:"cloudEnvironment,omitempty"`
		Provider         string       `json:"provider,omitempty"`
		Settings         TurnSettings `json:"settings"`
		Reading          struct {
			Top    float64 `json:"top"`
			Bottom bool    `json:"bottom"`
			Anchor string  `json:"anchor"`
			Offset float64 `json:"offset"`
			Latest string  `json:"latest,omitempty"`
		} `json:"reading"`
		Project   string `json:"project"`
		Updated   int64  `json:"updated"`
		Questions map[string]map[string]struct {
			Choice string `json:"choice,omitempty"`
			Text   string `json:"text"`
		} `json:"questions,omitempty"`
	}
	if !httpx.DecodeLimit(w, r, &draft, chatRequestLimit) {
		return
	}
	if !model.SupportedProvider(draft.Provider) {
		httpx.WriteError(w, 400, "草稿中的对话引擎不受支持")
		return
	}
	if draft.CloudEnvironment != nil && len(*draft.CloudEnvironment) > 512 {
		httpx.WriteError(w, 400, "云端环境标识无效")
		return
	}
	if len(draft.Queued) > 12 {
		httpx.WriteError(w, 400, "排队消息过多")
		return
	}
	for _, text := range draft.Queued {
		if len(text) > 128000 {
			httpx.WriteError(w, 400, "排队消息过长")
			return
		}
	}
	if (draft.Quote != nil && (len(draft.Quote.Text) > 128000 || len(draft.Quote.MessageID) > 1000)) || len(draft.Text) > 128000 || len(draft.Project) > 200 || len(draft.Reading.Anchor) > 1000 || len(draft.Reading.Latest) > 2000 || draft.Updated <= 0 {
		httpx.WriteError(w, 400, "草稿内容无效")
		return
	}
	if pending := draft.AssistantRequest; pending != nil && (len(pending.ID) == 0 || len(pending.ID) > 100 || len(pending.Text) > 64000) {
		httpx.WriteError(w, 400, "草稿内容无效")
		return
	}
	if draft.AssistantSettings != nil {
		if err := draft.AssistantSettings.Validate(); err != nil {
			httpx.WriteError(w, 400, err.Error())
			return
		}
	}
	if pending := draft.AssistantRequest; pending != nil && pending.Settings != nil {
		if err := pending.Settings.Validate(); err != nil {
			httpx.WriteError(w, 400, err.Error())
			return
		}
	}
	if pending := draft.AssistantRequest; pending != nil && pending.Context != nil {
		context := pending.Context
		if len(context.EnvironmentID) > 200 || len(context.ProjectID) > 200 {
			httpx.WriteError(w, 400, "草稿内容无效")
			return
		}
	}
	images := []string{}
	for _, image := range draft.Images {
		if len(image.Name) > 1000 || len(image.ID) > 200 {
			httpx.WriteError(w, 400, "图片标识无效")
			return
		}
		images = append(images, image.URL)
	}
	if err := validateChatImages(images); err != nil {
		httpx.WriteError(w, 400, err.Error())
		return
	}
	fileTextSize := 0
	for _, file := range draft.Files {
		fileTextSize += len(file.Text)
		if len(file.ID) > 200 || len(file.Name) > 1000 || len(file.Type) > 200 || file.Text == "" || fileTextSize > 64000 {
			httpx.WriteError(w, 400, "文件附件草稿无效或过长")
			return
		}
	}
	if err := draft.Settings.Validate(); err != nil {
		httpx.WriteError(w, 400, err.Error())
		return
	}
	if len(draft.Questions) > 100 {
		httpx.WriteError(w, 400, "问询草稿过多")
		return
	}
	for key, answers := range draft.Questions {
		if !strings.HasPrefix(key, `["async",`) || len(key) > 1000 || len(answers) > 10 {
			httpx.WriteError(w, 400, "问询草稿标识无效")
			return
		}
		for id, answer := range answers {
			if len(id) > 200 || len(answer.Choice) > 8000 || len(answer.Text) > 8000 {
				httpx.WriteError(w, 400, "问询回答过长")
				return
			}
		}
	}
	raw, _ := json.Marshal(draft)
	if err := a.Execution.Store.SaveDraft(r.Context(), key, string(raw), draft.Updated); err != nil {
		httpx.DbError(w, err)
		return
	}
	httpx.WriteJSON(w, 200, map[string]bool{"saved": true})
}
