package pi

import (
	"context"
	"os"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/model"
)

type OptionCatalog struct {
	Models        []model.ChatModel
	Commands      []acp.Command
	CurrentModel  string
	CurrentEffort string
}

var defaultReasoningEfforts = []string{"off", "minimal", "low", "medium", "high"}

func buildEffortList(levels []string) []struct {
	Effort string `json:"reasoningEffort"`
} {
	out := make([]struct {
		Effort string `json:"reasoningEffort"`
	}, 0, len(levels))
	for _, lv := range levels {
		lv = strings.TrimSpace(lv)
		if lv == "" {
			continue
		}
		out = append(out, struct {
			Effort string `json:"reasoningEffort"`
		}{Effort: lv})
	}
	return out
}

// DiscoverCatalog launches a short-lived ephemeral `pi --mode rpc --no-session`
// process to query configured models, thinking levels, and slash commands.
func DiscoverCatalog(ctx context.Context, open OpenRPCFunc) (OptionCatalog, error) {
	if open == nil {
		open = OpenRPC
	}
	dir, err := os.MkdirTemp("", "nitra-pi-options-")
	if err != nil {
		return OptionCatalog{}, err
	}
	defer os.RemoveAll(dir)

	probeCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	client, err := open(probeCtx, dir, "--no-session", "--no-approve")
	if err != nil {
		return OptionCatalog{}, err
	}
	defer client.Close()

	var state State
	_ = client.Call(probeCtx, map[string]any{"type": "get_state"}, &state)

	var modelsResp struct {
		Models []Model `json:"models"`
	}
	if err := client.Call(probeCtx, map[string]any{"type": "get_available_models"}, &modelsResp); err != nil {
		return OptionCatalog{}, err
	}

	var levelsResp struct {
		Levels []string `json:"levels"`
	}
	_ = client.Call(probeCtx, map[string]any{"type": "get_available_thinking_levels"}, &levelsResp)

	var cmdsResp struct {
		Commands []CommandInfo `json:"commands"`
	}
	_ = client.Call(probeCtx, map[string]any{"type": "get_commands"}, &cmdsResp)

	currentModel := ""
	if state.Model != nil {
		currentModel = ModelKey(state.Model.Provider, state.Model.ID)
	}
	currentEffort := state.ThinkingLevel

	cat := OptionCatalog{
		Models:        make([]model.ChatModel, 0, len(modelsResp.Models)),
		Commands:      make([]acp.Command, 0, len(cmdsResp.Commands)),
		CurrentModel:  currentModel,
		CurrentEffort: currentEffort,
	}
	for _, m := range modelsResp.Models {
		key := ModelKey(m.Provider, m.ID)
		if key == "" {
			continue
		}
		display := strings.TrimSpace(m.Name)
		if display == "" {
			display = m.ID
		}
		if m.Provider != "" && !strings.Contains(strings.ToLower(display), strings.ToLower(m.Provider)) {
			display = m.Provider + " / " + display
		}
		isDefault := currentModel != "" && key == currentModel
		var efforts []string
		defaultEff := ""
		if m.Reasoning {
			if isDefault && len(levelsResp.Levels) > 0 {
				efforts = levelsResp.Levels
			} else {
				efforts = defaultReasoningEfforts
			}
			if isDefault && currentEffort != "" {
				defaultEff = currentEffort
			} else {
				defaultEff = "medium"
			}
		}
		cat.Models = append(cat.Models, model.ChatModel{
			ID:            key,
			Model:         key,
			Name:          display,
			Default:       isDefault,
			DefaultEffort: defaultEff,
			Efforts:       buildEffortList(efforts),
		})
	}
	if len(cat.Models) > 0 {
		hasDefault := false
		for _, m := range cat.Models {
			if m.Default {
				hasDefault = true
				break
			}
		}
		if !hasDefault {
			cat.Models[0].Default = true
		}
	}
	for _, cmd := range cmdsResp.Commands {
		if strings.TrimSpace(cmd.Name) == "" {
			continue
		}
		cat.Commands = append(cat.Commands, acp.Command{
			Name:        cmd.Name,
			Description: cmd.Description,
		})
	}
	return cat, nil
}
