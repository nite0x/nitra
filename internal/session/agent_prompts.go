package session

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/nite0x/nitra/internal/agentprompt"
	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
)

const agentInstructionsKey = "agent_instructions:v1"

var errInstructionsConflict = errors.New("提示词已在其他窗口更新，请重新读取后保存；当前编辑内容已保留。")

func (a *Service) userInstructions(ctx context.Context) (agentprompt.User, error) {
	var user agentprompt.User
	raw, err := a.InstructionStore.Setting(ctx, agentInstructionsKey)
	if errors.Is(err, sql.ErrNoRows) {
		return user, nil
	}
	if err != nil {
		return user, err
	}
	err = json.Unmarshal([]byte(raw), &user)
	return user, err
}

func (a *Service) AgentInstructionsHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		user, err := a.userInstructions(r.Context())
		if err != nil {
			httpx.DbError(w, err)
			return
		}
		httpx.WriteJSON(w, http.StatusOK, user)
		return
	}
	var next agentprompt.User
	if !httpx.DecodeLimit(w, r, &next, 256<<10) {
		return
	}
	if !utf8.ValidString(next.Text) || len(next.Text) > 32768 || strings.ContainsRune(next.Text, '\x00') {
		httpx.WriteError(w, 400, "提示词必须是有效文本，且不能超过 32 KiB")
		return
	}
	next.Text = strings.ReplaceAll(next.Text, "\r\n", "\n")
	err := a.InstructionStore.UpdateSetting(r.Context(), agentInstructionsKey, "", func(raw string) (string, error) {
		var previous agentprompt.User
		if raw != "" {
			if err := json.Unmarshal([]byte(raw), &previous); err != nil {
				return "", err
			}
		}
		if previous.Revision != next.Revision {
			return "", errInstructionsConflict
		}
		next.Revision++
		encoded, err := json.Marshal(next)
		return string(encoded), err
	})
	if errors.Is(err, errInstructionsConflict) {
		httpx.WriteError(w, 409, err.Error())
		return
	}
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	httpx.WriteJSON(w, 200, next)
}

func (a *Service) AgentPromptsHandler(w http.ResponseWriter, r *http.Request) {
	session := r.URL.Query().Get("session")
	if session != "" {
		if _, err := a.Execution.Store.SessionContext(r.Context(), session); err != nil {
			httpx.WriteError(w, 404, "对话不存在")
			return
		}
	}
	httpx.WriteJSON(w, 200, map[string]any{"catalog": agentprompt.Catalog(), "calls": a.PromptInspector.List(session)})
}

func (a *Service) AgentPromptPreviewHandler(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Session    string                        `json:"session"`
		Provider   string                        `json:"provider"`
		Assistant  bool                          `json:"yolu_assistant"`
		Cwd        string                        `json:"cwd"`
		ProjectID  string                        `json:"project_id"`
		Access     string                        `json:"access"`
		Permission string                        `json:"permission"`
		Bindings   []model.SessionProjectBinding `json:"bindings"`
	}
	if !httpx.Decode(w, r, &input) {
		return
	}
	user, err := a.userInstructions(r.Context())
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	managed := true
	if input.Session != "" {
		record, err := a.Execution.Store.SessionContext(r.Context(), input.Session)
		if err != nil {
			httpx.WriteError(w, 404, "对话不存在")
			return
		}
		input.Provider = record.Provider
		input.Assistant = record.NitraAssistant
		input.Cwd = record.Cwd
		if input.Permission == "" {
			input.Permission = record.Permission
		}
		input.Bindings, err = a.Execution.Store.SessionBindingsContext(r.Context(), input.Session)
		if err == nil {
			managed, err = a.Execution.Store.SessionBindingsManaged(input.Session)
		}
		if err != nil {
			httpx.DbError(w, err)
			return
		}
	}
	provider := model.NormalizeProvider(input.Provider)
	supported := provider == model.ProviderCodex && managed
	plan := agentprompt.Plan{UserRevision: user.Revision, Fragments: []agentprompt.Fragment{}}
	if supported {
		plan = agentprompt.Conversation(user, input.Assistant)
		if a.TrackBackground != nil && a.Execution.Remote == nil && !a.Execution.ReadOnlySessions {
			plan.Fragments = append(plan.Fragments, agentprompt.Fragment{Owner: "nitra", Feature: "background", Version: 1, Text: agentprompt.Background, Destination: "additionalContext.nitra-background"})
		}
		bindings := input.Bindings
		if input.Session == "" && input.Cwd != "" {
			access := input.Access
			if access == "" {
				access = "write"
			}
			bindings = append([]model.SessionProjectBinding{{Directory: input.Cwd, ProjectID: input.ProjectID, Role: "primary", Access: access}}, bindings...)
		}
		if len(bindings) > 0 {
			plan.Fragments = append(plan.Fragments, agentprompt.Fragment{Owner: "nitra", Feature: "directories", Version: 1, Text: directoryPrompt(bindings, input.Permission), Destination: "additionalContext.nitra-directories"})
		}
		if a.Memory != nil && a.Memory.Available() && len(a.AssistantMCP) > 0 && a.Execution.Remote == nil && !a.Execution.ReadOnlySessions && input.Permission != "full" {
			for _, binding := range bindings {
				if binding.Role == "primary" && binding.ProjectID != "" {
					plan.Fragments = append(plan.Fragments, agentprompt.Fragment{Owner: "nitra", Feature: "memory", Version: 1, Text: agentprompt.Memory, Destination: "additionalContext.nitra-memory"})
					break
				}
			}
		}
	}
	httpx.WriteJSON(w, 200, map[string]any{"plan": plan, "supported": supported, "provider": provider, "status": "preview", "user_enabled": user.Enabled && strings.TrimSpace(user.Text) != ""})
}

func (a *Service) inspectPromptClient(c codex.LiveClient, purpose, session string) codex.LiveClient {
	return codex.InspectPrompts(c, &a.PromptInspector, purpose, session)
}

func (a *Service) unsupportedInstructionsNotice(ctx context.Context) string {
	user, err := a.userInstructions(ctx)
	if err != nil {
		return "无法读取用户提示词，此入口未应用用户提示词。"
	}
	if user.Enabled && strings.TrimSpace(user.Text) != "" {
		return "此入口未应用用户提示词。目前仅受管 Codex 对话支持应用和更新。"
	}
	return ""
}
