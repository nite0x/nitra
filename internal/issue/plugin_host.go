package issue

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"sync"

	"github.com/santhosh-tekuri/jsonschema/v6"
	"github.com/nite0x/nitra/internal/httpx"
)

type PluginInfo struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Version      string   `json:"version"`
	ManifestPath string   `json:"manifest_path"`
	Available    bool     `json:"available"`
	Capabilities []string `json:"capabilities"`
	Error        string   `json:"error,omitempty"`
}

type pluginRegistration struct {
	ManifestPath string `json:"manifest_path"`
	SHA256       string `json:"sha256"`
}

// PluginHost registers adapters in the existing issue registry. It stores only
// trust receipts and manifest paths, never credentials or connection settings.
type PluginHost struct {
	registry  *Registry
	directory string
	mu        sync.Mutex
	plugins   map[string]*externalIssueProvider
	infos     map[string]PluginInfo
	closed    bool
}

func NewPluginHost(registry *Registry, dataDir string) *PluginHost {
	return &PluginHost{registry: registry, directory: filepath.Join(dataDir, "issue-providers"), plugins: map[string]*externalIssueProvider{}, infos: map[string]PluginInfo{}}
}

func (h *PluginHost) Discover() error {
	paths, err := filepath.Glob(filepath.Join(h.directory, "*.json"))
	if err != nil {
		return err
	}
	for _, path := range paths {
		raw, err := os.ReadFile(path)
		var registration pluginRegistration
		if err != nil || len(raw) > 1<<20 || json.Unmarshal(raw, &registration) != nil {
			continue
		}
		id := filepath.Base(path[:len(path)-len(filepath.Ext(path))])
		if !pluginIDPattern.MatchString(id) {
			continue
		}
		manifest, hash, err := loadPluginManifest(registration.ManifestPath)
		if err == nil && (hash != registration.SHA256 || manifest.ID != id) {
			err = fmt.Errorf("provider manifest changed; register it again to review and trust the change")
		}
		if err == nil {
			_, err = h.install(context.Background(), registration.ManifestPath, manifest, false)
		}
		if err != nil {
			h.mu.Lock()
			h.infos[id] = PluginInfo{ID: id, Name: manifest.Name, Version: manifest.Version, ManifestPath: registration.ManifestPath, Capabilities: manifest.Capabilities, Error: err.Error()}
			h.mu.Unlock()
		}
	}
	return nil
}

func (h *PluginHost) Register(ctx context.Context, manifestPath string, trusted bool) (PluginInfo, error) {
	if !trusted {
		return PluginInfo{}, fmt.Errorf("explicit trust acknowledgement is required: %s", PluginTrustNotice)
	}
	manifest, hash, err := loadPluginManifest(manifestPath)
	if err != nil {
		return PluginInfo{}, err
	}
	info, err := h.install(ctx, manifestPath, manifest, true)
	if err != nil {
		return PluginInfo{}, err
	}
	if err := os.MkdirAll(h.directory, 0700); err != nil {
		h.Remove(manifest.ID)
		return PluginInfo{}, err
	}
	raw, _ := json.Marshal(pluginRegistration{ManifestPath: manifestPath, SHA256: hash})
	temporary, err := os.CreateTemp(h.directory, ".provider-*.tmp")
	if err != nil {
		h.Remove(manifest.ID)
		return PluginInfo{}, err
	}
	defer os.Remove(temporary.Name())
	if _, err = temporary.Write(raw); err == nil {
		err = temporary.Sync()
	}
	if closeErr := temporary.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Rename(temporary.Name(), filepath.Join(h.directory, manifest.ID+".json"))
	}
	if err != nil {
		h.Remove(manifest.ID)
		return PluginInfo{}, fmt.Errorf("save provider registration: %w", err)
	}
	return info, nil
}

func (h *PluginHost) install(ctx context.Context, path string, manifest PluginManifest, replace bool) (PluginInfo, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return PluginInfo{}, fmt.Errorf("provider host is closed")
	}
	if existing := h.plugins[manifest.ID]; existing != nil {
		if !replace {
			return h.infos[manifest.ID], nil
		}
		return PluginInfo{}, fmt.Errorf("remove the registered provider before replacing it")
	}
	if _, err := h.registry.Get(manifest.ID); err == nil {
		return PluginInfo{}, fmt.Errorf("provider id is already registered")
	}
	entry, err := manifest.entrypoint(filepath.Dir(path))
	if err != nil {
		return PluginInfo{}, err
	}
	schema, err := compilePluginConfiguration(manifest.Configuration)
	if err != nil {
		return PluginInfo{}, err
	}
	provider := &externalIssueProvider{manifest: manifest, entry: entry, directory: filepath.Dir(path), schema: schema, gate: make(chan struct{}, 1)}
	provider.gate <- struct{}{}
	_, err = provider.start(ctx)
	if err != nil {
		provider.close()
		return PluginInfo{}, err
	}
	if err := h.registry.Register(provider); err != nil {
		provider.close()
		return PluginInfo{}, err
	}
	info := PluginInfo{ID: manifest.ID, Name: manifest.Name, Version: manifest.Version, ManifestPath: path, Available: true, Capabilities: provider.Describe().Capabilities}
	h.plugins[manifest.ID] = provider
	h.infos[manifest.ID] = info
	return info, nil
}

func (h *PluginHost) List() []PluginInfo {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := make([]PluginInfo, 0, len(h.infos))
	for id, info := range h.infos {
		if provider := h.plugins[id]; provider != nil {
			provider.mu.Lock()
			if provider.process != nil {
				select {
				case <-provider.process.done:
					info.Available = false
					info.Error = "Provider process exited; the next request will restart it"
				default:
				}
			}
			provider.mu.Unlock()
		}
		out = append(out, info)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func (h *PluginHost) Remove(id string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if !pluginIDPattern.MatchString(id) {
		return fmt.Errorf("invalid provider id")
	}
	if _, ok := h.infos[id]; !ok {
		return os.ErrNotExist
	}
	if err := os.Remove(filepath.Join(h.directory, id+".json")); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if provider := h.plugins[id]; provider != nil {
		h.registry.mu.Lock()
		if h.registry.providers[id] == provider {
			delete(h.registry.providers, id)
		}
		h.registry.mu.Unlock()
		provider.close()
		delete(h.plugins, id)
	}
	delete(h.infos, id)
	return nil
}

func (h *PluginHost) Close() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.closed = true
	for _, provider := range h.plugins {
		provider.close()
	}
}

func (h *PluginHost) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/issue-plugins", func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteJSON(w, 200, map[string]any{"plugins": h.List(), "trust_notice": PluginTrustNotice})
	})
	mux.HandleFunc("POST /api/issue-plugins", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			ManifestPath string `json:"manifest_path"`
			Trusted      bool   `json:"trusted"`
		}
		if !httpx.Decode(w, r, &input) {
			return
		}
		if !input.Trusted {
			httpx.WriteError(w, http.StatusForbidden, PluginTrustNotice)
			return
		}
		info, err := h.Register(r.Context(), input.ManifestPath, true)
		if err != nil {
			httpx.WriteError(w, 400, err.Error())
			return
		}
		httpx.WriteJSON(w, 201, info)
	})
	mux.HandleFunc("DELETE /api/issue-plugins/{id}", func(w http.ResponseWriter, r *http.Request) {
		err := h.Remove(r.PathValue("id"))
		if err != nil {
			status := 400
			if errors.Is(err, os.ErrNotExist) {
				status = 404
			}
			httpx.WriteError(w, status, err.Error())
			return
		}
		httpx.WriteJSON(w, 200, map[string]bool{"ok": true})
	})
}

type externalIssueProvider struct {
	manifest   PluginManifest
	entry      PluginEntrypoint
	directory  string
	schema     *jsonschema.Schema
	mu         sync.Mutex
	gate       chan struct{}
	process    *pluginProcess
	descriptor Descriptor
	closed     bool
}

func (p *externalIssueProvider) Describe() Descriptor {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.descriptor
}

// start is serialized by gate. State publication is short so Describe and Close
// remain responsive while an external process is blocked.
func (p *externalIssueProvider) start(ctx context.Context) (*pluginProcess, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return nil, fmt.Errorf("provider was removed or shut down")
	}
	previous := p.process
	p.mu.Unlock()
	if previous != nil {
		select {
		case <-previous.done:
			previous.close()
		default:
			return previous, nil
		}
	}
	process, err := startPluginProcess(p.entry, p.directory)
	if err != nil {
		return nil, err
	}
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		process.close()
		return nil, fmt.Errorf("provider was removed or shut down")
	}
	p.process = process
	p.mu.Unlock()
	var descriptor Descriptor
	err = process.call(ctx, "initialize", map[string]any{"protocol_version": ProtocolVersion, "capabilities": p.manifest.Capabilities}, &descriptor)
	if err == nil {
		if descriptor.ID != p.manifest.ID || descriptor.Name != p.manifest.Name || descriptor.Version != p.manifest.Version || descriptor.ProtocolVersion != ProtocolVersion || !HasCapability(descriptor, Read) {
			err = fmt.Errorf("provider handshake does not match its manifest")
		}
		seen := map[string]bool{}
		for _, capability := range descriptor.Capabilities {
			if seen[capability] || !HasCapability(Descriptor{Capabilities: p.manifest.Capabilities}, capability) {
				err = fmt.Errorf("provider negotiated an undeclared capability")
			}
			seen[capability] = true
		}
	}
	if err != nil {
		process.close()
		p.mu.Lock()
		if p.process == process {
			p.process = nil
		}
		p.mu.Unlock()
		return nil, err
	}
	descriptor.External = true
	descriptor.Configuration = p.manifest.Configuration
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		process.close()
		return nil, fmt.Errorf("provider was removed or shut down")
	}
	p.descriptor = descriptor
	return process, nil
}

func (p *externalIssueProvider) call(ctx context.Context, method string, connection Connection, fields map[string]any, result any) error {
	ctx, cancel := context.WithTimeout(ctx, pluginRequestTimeout)
	defer cancel()
	select {
	case <-p.gate:
		defer func() { p.gate <- struct{}{} }()
	case <-ctx.Done():
		return ctx.Err()
	}
	if p.schema != nil {
		config := connection.Config
		if config == nil {
			config = map[string]any{}
		}
		if err := p.schema.Validate(config); err != nil {
			return fmt.Errorf("connection configuration does not match the provider schema")
		}
	}
	process, err := p.start(ctx)
	if err != nil {
		return err
	}
	process.rememberSecret(connection.Token)
	fields["connection"] = connection
	fields["credential"] = connection.Token
	err = process.call(ctx, method, fields, result)
	if err != nil {
		select {
		case <-process.closed:
			p.mu.Lock()
			if p.process == process {
				p.process = nil
			}
			p.mu.Unlock()
		default:
		}
	}
	return err
}

func (p *externalIssueProvider) ValidateConnection(ctx context.Context, c Connection) (Validation, error) {
	var result Validation
	err := p.call(ctx, "connection.validate", c, map[string]any{}, &result)
	return result, err
}
func (p *externalIssueProvider) ListScopes(ctx context.Context, c Connection) ([]Scope, error) {
	var result struct {
		Scopes []Scope `json:"scopes"`
	}
	err := p.call(ctx, "scope.list", c, map[string]any{}, &result)
	return result.Scopes, err
}
func (p *externalIssueProvider) SyncIssues(ctx context.Context, c Connection, request SyncRequest) (SyncPage, error) {
	var result SyncPage
	err := p.call(ctx, "issue.sync", c, map[string]any{"request": request}, &result)
	return result, err
}
func (p *externalIssueProvider) GetIssue(ctx context.Context, c Connection, id string) (Issue, error) {
	var result Issue
	err := p.call(ctx, "issue.get", c, map[string]any{"external_id": id}, &result)
	return result, err
}
func (p *externalIssueProvider) ListComments(ctx context.Context, c Connection, id string) ([]Comment, error) {
	if !HasCapability(p.Describe(), CommentsRead) {
		return nil, fmt.Errorf("provider does not support comments")
	}
	var result struct {
		Comments []Comment `json:"comments"`
	}
	err := p.call(ctx, "issue.comments", c, map[string]any{"external_id": id}, &result)
	return result.Comments, err
}
func (p *externalIssueProvider) CreateComment(ctx context.Context, c Connection, id, body string) (Comment, error) {
	if !HasCapability(p.Describe(), CommentsWrite) {
		return Comment{}, fmt.Errorf("provider does not support writing comments")
	}
	var result Comment
	err := p.call(ctx, "issue.comment.create", c, map[string]any{"external_id": id, "body": body}, &result)
	return result, err
}
func (p *externalIssueProvider) TransitionIssue(ctx context.Context, c Connection, id, state string) (Issue, error) {
	if !HasCapability(p.Describe(), Transition) {
		return Issue{}, fmt.Errorf("provider does not support issue transitions")
	}
	var result Issue
	err := p.call(ctx, "issue.transition", c, map[string]any{"external_id": id, "state": state}, &result)
	return result, err
}
func (p *externalIssueProvider) close() {
	p.mu.Lock()
	p.closed = true
	process := p.process
	p.process = nil
	p.mu.Unlock()
	if process != nil {
		process.close()
	}
}
