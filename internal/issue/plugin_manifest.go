package issue

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

const PluginTrustNotice = "Third-party providers run with your operating-system account permissions. Manifest permissions are declarations, not a sandbox. Only register providers you trust."

type PluginEntrypoint struct {
	Command string   `json:"command"`
	Args    []string `json:"args,omitempty"`
}

type PluginManifest struct {
	ID              string `json:"id"`
	Name            string `json:"name"`
	Version         string `json:"version"`
	Type            string `json:"type"`
	ProtocolVersion int    `json:"protocolVersion"`
	Runtime         struct {
		Transport   string                      `json:"transport"`
		Entrypoints map[string]PluginEntrypoint `json:"entrypoints"`
	} `json:"runtime"`
	Capabilities  []string       `json:"capabilities"`
	Configuration map[string]any `json:"configuration,omitempty"`
}

var pluginIDPattern = regexp.MustCompile(`^[a-z][a-z0-9_-]*(\.[a-z0-9][a-z0-9_-]*)+$`)

func loadPluginManifest(path string) (PluginManifest, string, error) {
	var manifest PluginManifest
	if !filepath.IsAbs(path) {
		return manifest, "", fmt.Errorf("manifest_path must be absolute")
	}
	file, err := os.Open(path)
	if err != nil {
		return manifest, "", fmt.Errorf("read provider manifest: %w", err)
	}
	defer file.Close()
	raw, err := io.ReadAll(io.LimitReader(file, (1<<20)+1))
	if err != nil || len(raw) > 1<<20 {
		return manifest, "", fmt.Errorf("provider manifest exceeds the 1 MiB limit or cannot be read")
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err := d.Decode(&manifest); err != nil {
		return manifest, "", fmt.Errorf("invalid provider manifest: %w", err)
	}
	if err := d.Decode(new(any)); err != io.EOF {
		return manifest, "", fmt.Errorf("provider manifest must contain one JSON object")
	}
	if err := manifest.validate(); err != nil {
		return manifest, "", err
	}
	hash := sha256.Sum256(raw)
	return manifest, hex.EncodeToString(hash[:]), nil
}

func (m PluginManifest) validate() error {
	if !pluginIDPattern.MatchString(m.ID) || len(m.ID) > 160 || strings.TrimSpace(m.Name) == "" || len(m.Name) > 200 || m.Version == "" || len(m.Version) > 100 {
		return fmt.Errorf("manifest requires a namespaced id, name and version")
	}
	if m.Type != "issue-source" || m.ProtocolVersion != ProtocolVersion || m.Runtime.Transport != "stdio" {
		return fmt.Errorf("provider requires issue-source type, stdio transport and protocol version %d", ProtocolVersion)
	}
	if len(m.Capabilities) > 32 || !HasCapability(Descriptor{Capabilities: m.Capabilities}, Read) {
		return fmt.Errorf("provider must declare issue.read capability")
	}
	seen := map[string]bool{}
	for _, capability := range m.Capabilities {
		if capability == "" || len(capability) > 100 || seen[capability] {
			return fmt.Errorf("invalid or duplicate provider capability")
		}
		seen[capability] = true
	}
	if len(m.Runtime.Entrypoints) == 0 || len(m.Runtime.Entrypoints) > 24 {
		return fmt.Errorf("provider requires runtime entrypoints")
	}
	for _, entry := range m.Runtime.Entrypoints {
		if strings.TrimSpace(entry.Command) == "" || strings.ContainsAny(entry.Command, "\r\n\x00") || len(entry.Command) > 4096 || len(entry.Args) > 64 {
			return fmt.Errorf("invalid provider entrypoint")
		}
		for _, arg := range entry.Args {
			if len(arg) > 8192 || strings.ContainsRune(arg, '\x00') {
				return fmt.Errorf("invalid provider entrypoint argument")
			}
		}
	}
	_, err := compilePluginConfiguration(m.Configuration)
	return err
}

func (m PluginManifest) entrypoint(directory string) (PluginEntrypoint, error) {
	var entry PluginEntrypoint
	for _, key := range []string{runtime.GOOS + "-" + runtime.GOARCH, runtime.GOOS, "default"} {
		if found, ok := m.Runtime.Entrypoints[key]; ok {
			entry = found
			break
		}
	}
	if entry.Command == "" {
		return entry, fmt.Errorf("provider has no entrypoint for %s-%s", runtime.GOOS, runtime.GOARCH)
	}
	if !filepath.IsAbs(entry.Command) && strings.ContainsAny(entry.Command, `/\`) {
		entry.Command = filepath.Join(directory, entry.Command)
	}
	return entry, nil
}

type pluginSchemaLoader struct{}

func (pluginSchemaLoader) Load(url string) (any, error) {
	return nil, fmt.Errorf("external schema references are not allowed: %s", url)
}

func compilePluginConfiguration(definition map[string]any) (*jsonschema.Schema, error) {
	if len(definition) == 0 {
		return nil, nil
	}
	compiler := jsonschema.NewCompiler()
	compiler.UseLoader(pluginSchemaLoader{})
	const location = "https://nitra.invalid/provider-configuration.json"
	if err := compiler.AddResource(location, definition); err != nil {
		return nil, fmt.Errorf("invalid provider configuration schema: %w", err)
	}
	schema, err := compiler.Compile(location)
	if err != nil {
		return nil, fmt.Errorf("invalid provider configuration schema: %w", err)
	}
	return schema, nil
}
