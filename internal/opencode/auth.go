package opencode

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

type credential struct {
	ID          string `json:"id"`
	Integration string `json:"integrationID"`
	Label       string `json:"label"`
	Active      bool   `json:"active"`
	Value       struct {
		Type string `json:"type"`
		Key  string `json:"key"`
	} `json:"value"`
}

// SaveOpenAIKey uses OpenCode 2's credential store. Never put secrets in
// arguments or forward CLI output (including validation errors) to the client.
func SaveOpenAIKey(ctx context.Context, key string) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	run := func(input []byte, args ...string) ([]byte, error) {
		cmd := Command(ctx, append(append([]string{"auth"}, args...), "--standalone")...)
		cmd.Stdin = bytes.NewReader(input)
		return cmd.Output()
	}
	data, err := run(nil, "export", "openai")
	var accounts []credential
	if err != nil || json.Unmarshal(data, &accounts) != nil || accounts == nil {
		return errors.New("无法读取 OpenCode 账号，请检查 CLI 是否支持 auth export/import")
	}
	// Import skips duplicate IDs. Activate the replacement before retiring
	// previous Nitra keys, leaving manually added accounts untouched.
	const prefix = "nitra-openai-"
	next := credential{ID: prefix + rand.Text(), Integration: "openai", Label: "Nitra", Active: true}
	next.Value.Type = "key"
	next.Value.Key = key
	payload, _ := json.Marshal([]credential{next})
	if _, err := run(payload, "import"); err != nil {
		return errors.New("OpenCode 导入密钥失败")
	}
	if _, err := run(nil, "switch", "openai", next.ID); err != nil {
		return errors.New("无法启用 OpenCode 中的新密钥，请检查 OpenCode 账号")
	}
	for _, old := range accounts {
		if old.Integration == "openai" && old.Label == "Nitra" && old.Value.Type == "key" && strings.HasPrefix(old.ID, prefix) {
			if _, err := run(nil, "logout", "openai", old.ID); err != nil {
				return errors.New("OpenCode 已启用新密钥，但未能移除旧的 Nitra 密钥")
			}
		}
	}
	return nil
}
