package pi

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"
)

var (
	ErrInvalidKey    = errors.New("invalid Pi provider or API key")
	ErrExistingLogin = errors.New("existing Pi login is not a literal API key")
	providerID       = regexp.MustCompile("^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$")
)

// SaveAPIKey updates one credential under Pi's auth.json.lock directory lock.
// Reject command and template syntax because Pi evaluates it when reading keys.
func SaveAPIKey(provider, key string) error {
	provider, key = strings.TrimSpace(provider), strings.TrimSpace(key)
	if !providerID.MatchString(provider) || provider == "constructor" || provider == "prototype" ||
		key == "" || strings.HasPrefix(key, "!") || strings.Contains(key, "$") || strings.IndexFunc(key, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) >= 0 {
		return ErrInvalidKey
	}
	dir := AgentDir()
	if dir == "" {
		return errors.New("missing Pi directory")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	path := filepath.Join(dir, "auth.json")
	if err := os.Mkdir(path+".lock", 0700); err != nil {
		return err
	}
	defer os.Remove(path + ".lock")
	auth := map[string]json.RawMessage{}
	if info, err := os.Lstat(path); err == nil {
		if !info.Mode().IsRegular() {
			return errors.New("unsupported Pi auth file")
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if json.Unmarshal(data, &auth) != nil || auth == nil {
			return errors.New("invalid Pi auth file")
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	entry := map[string]json.RawMessage{}
	if raw, ok := auth[provider]; ok {
		var existing struct{ Type, Key string }
		if json.Unmarshal(raw, &existing) != nil || existing.Type != "api_key" || strings.HasPrefix(existing.Key, "!") || strings.Contains(existing.Key, "$") {
			return ErrExistingLogin
		}
		if err := json.Unmarshal(raw, &entry); err != nil {
			return err
		}
	}
	entry["type"] = json.RawMessage(`"api_key"`)
	entry["key"], _ = json.Marshal(key)
	raw, err := json.Marshal(entry)
	if err != nil {
		return err
	}
	auth[provider] = raw
	f, err := os.CreateTemp(dir, ".auth-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	enc := json.NewEncoder(f)
	enc.SetIndent("", "  ")
	err = enc.Encode(auth)
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}
