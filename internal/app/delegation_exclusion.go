package app

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/httpx"
)

// Only host-generated references can be excluded. Clients cannot submit a
// provider namespace, project, memory body or arbitrary memory ID.
func (a *App) excludeDispatchMemory(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ID    string `json:"delegation_id"`
		Round int    `json:"round"`
		Index *int   `json:"reference_index"`
	}
	if !httpx.DecodeLimit(w, r, &in, 2048) {
		return
	}
	ctx := r.Context()
	d, err := a.Assistant.DispatchMemorySource(ctx, in.ID, in.Round)
	if err != nil || a.delegations.authorizeRead(ctx, d) != nil {
		httpx.WriteError(w, 403, "无法访问此委派")
		return
	}
	lines := strings.Split(d.References, "\n")
	if in.Index == nil || *in.Index < 0 || *in.Index >= len(lines) {
		httpx.WriteError(w, 400, "引用无效")
		return
	}
	line := lines[*in.Index]
	var kind string
	var id int64
	if _, err = fmt.Sscanf(line, "%s #%d · ", &kind, &id); err != nil || id <= 0 {
		httpx.WriteError(w, 400, "记忆引用无效")
		return
	}
	var m assistant.Memory
	switch kind {
	case "项目", "全局":
		m, err = a.Assistant.GetMemory(ctx, id)
		if err != nil || kind == "项目" && !strings.HasPrefix(m.TopicKey, memoryPrefix(d)) || kind == "全局" && strings.HasPrefix(m.TopicKey, "bot-project/") {
			httpx.WriteError(w, 404, "记忆已删除或已变更")
			return
		}
		m, err = a.Assistant.ExcludeMemory(ctx, id)
	case "Engram":
		key := fmt.Sprintf("%sengram/%d", memoryPrefix(d), id)
		exclude := true
		if found, e := a.Assistant.ListMemories(ctx, key, "", 5); e == nil {
			for _, row := range found {
				if row.TopicKey == key {
					m, err = a.Assistant.ExcludeMemory(ctx, row.ID)
					break
				}
			}
		}
		if m.ID == 0 && err == nil {
			m, _, err = a.Assistant.UpsertMemory(ctx, assistant.MemoryUpsertInput{Title: clipContext(d.ProjectName+" · "+line, 220), Content: "[Engram]", Category: assistant.CategoryProjectNote, TopicKey: key, Source: "manual", Excluded: &exclude})
		}
	default:
		httpx.WriteError(w, 400, "引用类型无效")
		return
	}
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, m)
}
