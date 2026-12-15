package issue

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/store"
)

func TestPluginProcessHelper(t *testing.T) {
	if len(os.Args) < 2 || !strings.HasPrefix(os.Args[len(os.Args)-1], "plugin-helper:") {
		return
	}
	mode := strings.TrimPrefix(os.Args[len(os.Args)-1], "plugin-helper:")
	scanner := bufio.NewScanner(os.Stdin)
	for scanner.Scan() {
		var request struct {
			ID     uint64                     `json:"id"`
			Method string                     `json:"method"`
			Params map[string]json.RawMessage `json:"params"`
		}
		if json.Unmarshal(scanner.Bytes(), &request) != nil {
			os.Exit(2)
		}
		var result any
		if request.Method == "initialize" {
			descriptor := Descriptor{ID: "community.test", Name: "Test Provider", Version: "1.0.0", ProtocolVersion: 1, Capabilities: []string{Read, IncrementalSync, CommentsRead}}
			if mode == "version" {
				descriptor.ProtocolVersion = 2
			}
			if mode == "capability" {
				descriptor.Capabilities = append(descriptor.Capabilities, CommentsWrite)
			}
			if mode == "malformed" {
				fmt.Println("debug: this is not JSON")
				continue
			}
			if mode == "oversized" {
				fmt.Println(strings.Repeat("x", pluginMessageLimit+10))
				continue
			}
			if mode == "oneshot" {
				descriptor.Configuration = map[string]any{"payload": strings.Repeat("x", 256<<10)}
			}
			result = descriptor
		} else {
			switch mode {
			case "orphan":
				var connection Connection
				_ = json.Unmarshal(request.Params["connection"], &connection)
				child := exec.Command("sleep", "30")
				child.Stdout = os.Stdout
				child.Stderr = os.Stderr
				if err := child.Start(); err != nil {
					os.Exit(4)
				}
				_ = os.WriteFile(connection.Config["pid_path"].(string), []byte(fmt.Sprint(child.Process.Pid)), 0600)
				os.Exit(3)
			case "timeout":
				time.Sleep(30 * time.Second)
			case "crash":
				os.Exit(3)
			case "wrong-id":
				request.ID += 100
			case "secret":
				var token string
				_ = json.Unmarshal(request.Params["credential"], &token)
				fmt.Fprint(os.Stderr, strings.Repeat("x", pluginLogLimit*2)+token)
				_ = json.NewEncoder(os.Stdout).Encode(map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": -32000, "message": "cannot use " + token}})
				continue
			}
			switch request.Method {
			case "connection.validate":
				result = Validation{Account: UserRef{ID: "tester", Name: "Tester"}, Capabilities: []string{Read}}
			case "scope.list":
				result = map[string]any{"scopes": []Scope{{ExternalID: "all", Name: "All", Kind: "file", Enabled: true}}}
			case "issue.sync":
				result = SyncPage{Issues: []Issue{{ExternalID: "A-1", Title: "Alpha", UpdatedAt: "2026-01-01T00:00:00Z", Status: "open", RemoteStatus: "New", Available: true}}}
			case "issue.get":
				result = Issue{ExternalID: "A-1", Title: "Alpha"}
			case "issue.comments":
				result = map[string]any{"comments": []Comment{}}
			default:
				result = map[string]any{}
			}
		}
		_ = json.NewEncoder(os.Stdout).Encode(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": result})
		if mode == "oneshot" {
			os.Exit(0)
		}
	}
	os.Exit(0)
}

func pluginTestManifest(t *testing.T, mode string) string {
	t.Helper()
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	m := PluginManifest{ID: "community.test", Name: "Test Provider", Version: "1.0.0", Type: "issue-source", ProtocolVersion: 1, Capabilities: []string{Read, IncrementalSync, CommentsRead}}
	m.Runtime.Transport = "stdio"
	m.Runtime.Entrypoints = map[string]PluginEntrypoint{"default": {Command: binary, Args: []string{"-test.run=^TestPluginProcessHelper$", "--", "plugin-helper:" + mode}}}
	raw, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "manifest.json")
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestPluginHostRegistrationDiscoveryAndRemoval(t *testing.T) {
	dir := t.TempDir()
	registry := NewRegistry()
	host := NewPluginHost(registry, dir)
	defer host.Close()
	manifestPath := pluginTestManifest(t, "normal")
	if _, err := host.Register(context.Background(), manifestPath, false); err == nil {
		t.Fatal("registration without explicit trust succeeded")
	}
	info, err := host.Register(context.Background(), manifestPath, true)
	if err != nil {
		t.Fatal(err)
	}
	if !info.Available || info.ID != "community.test" {
		t.Fatalf("unexpected plugin: %+v", info)
	}
	provider, err := registry.Get(info.ID)
	if err != nil {
		t.Fatal(err)
	}
	validation, err := provider.ValidateConnection(context.Background(), Connection{})
	if err != nil || validation.Account.ID != "tester" {
		t.Fatalf("validation: %+v %v", validation, err)
	}
	scopes, err := provider.ListScopes(context.Background(), Connection{})
	if err != nil || len(scopes) != 1 {
		t.Fatalf("scopes: %+v %v", scopes, err)
	}
	page, err := provider.SyncIssues(context.Background(), Connection{}, SyncRequest{Scope: scopes[0]})
	if err != nil || len(page.Issues) != 1 || page.Issues[0].ExternalID != "A-1" {
		t.Fatalf("sync: %+v %v", page, err)
	}
	item, err := provider.GetIssue(context.Background(), Connection{}, "A-1")
	if err != nil || item.Title != "Alpha" {
		t.Fatalf("get: %+v %v", item, err)
	}
	if _, err := provider.(CommentWriter).CreateComment(context.Background(), Connection{}, "A-1", "unsafe"); err == nil {
		t.Fatal("undeclared write accepted")
	}
	host.Close()
	second := NewPluginHost(NewRegistry(), dir)
	defer second.Close()
	if err := second.Discover(); err != nil {
		t.Fatal(err)
	}
	if list := second.List(); len(list) != 1 || !list[0].Available {
		t.Fatalf("discovery: %+v", list)
	}
	if err := second.Remove(info.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := second.registry.Get(info.ID); err == nil {
		t.Fatal("removed provider remains registered")
	}
	if _, err := provider.ValidateConnection(context.Background(), Connection{}); err == nil {
		t.Fatal("closed provider accepted request")
	}
}

func TestPluginManifestChangedRequiresNewTrust(t *testing.T) {
	dir := t.TempDir()
	host := NewPluginHost(NewRegistry(), dir)
	manifestPath := pluginTestManifest(t, "normal")
	if _, err := host.Register(context.Background(), manifestPath, true); err != nil {
		t.Fatal(err)
	}
	host.Close()
	file, err := os.OpenFile(manifestPath, os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = file.WriteString("\n ")
	_ = file.Close()
	second := NewPluginHost(NewRegistry(), dir)
	defer second.Close()
	if err := second.Discover(); err != nil {
		t.Fatal(err)
	}
	list := second.List()
	if len(list) != 1 || list[0].Available || !strings.Contains(list[0].Error, "changed") {
		t.Fatalf("changed manifest loaded: %+v", list)
	}
}

func TestPluginRejectsInvalidHandshakeAndMessages(t *testing.T) {
	for _, mode := range []string{"version", "capability", "malformed", "oversized"} {
		t.Run(mode, func(t *testing.T) {
			host := NewPluginHost(NewRegistry(), t.TempDir())
			defer host.Close()
			if _, err := host.Register(context.Background(), pluginTestManifest(t, mode), true); err == nil {
				t.Fatal("invalid provider registered")
			}
		})
	}
}

func TestPluginCancellationCrashAndResponseIdentity(t *testing.T) {
	for _, mode := range []string{"timeout", "crash", "wrong-id"} {
		t.Run(mode, func(t *testing.T) {
			host := NewPluginHost(NewRegistry(), t.TempDir())
			defer host.Close()
			info, err := host.Register(context.Background(), pluginTestManifest(t, mode), true)
			if err != nil {
				t.Fatal(err)
			}
			provider, _ := host.registry.Get(info.ID)
			ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
			defer cancel()
			started := time.Now()
			_, err = provider.ValidateConnection(ctx, Connection{})
			if err == nil {
				t.Fatal("failed provider request succeeded")
			}
			if time.Since(started) > 2*time.Second {
				t.Fatalf("cancellation blocked for %v", time.Since(started))
			}
		})
	}
}

func TestPluginSecretsAndStderrAreBounded(t *testing.T) {
	host := NewPluginHost(NewRegistry(), t.TempDir())
	defer host.Close()
	info, err := host.Register(context.Background(), pluginTestManifest(t, "secret"), true)
	if err != nil {
		t.Fatal(err)
	}
	provider, _ := host.registry.Get(info.ID)
	const token = "test-only-secret-credential"
	_, err = provider.ValidateConnection(context.Background(), Connection{Token: token})
	if err == nil || strings.Contains(err.Error(), token) {
		t.Fatalf("unsafe plugin error: %v", err)
	}
	p := provider.(*externalIssueProvider).process
	p.logMu.Lock()
	defer p.logMu.Unlock()
	if len(p.logs) > pluginLogLimit || strings.Contains(string(p.logs), token) {
		t.Fatal("stderr limit or redaction failed")
	}
}

func TestPluginConfigurationAndManifestValidation(t *testing.T) {
	path := pluginTestManifest(t, "normal")
	manifest, _, err := loadPluginManifest(path)
	if err != nil {
		t.Fatal(err)
	}
	manifest.Configuration = map[string]any{"type": "object", "required": []any{"path"}, "properties": map[string]any{"path": map[string]any{"type": "string"}}}
	raw, _ := json.Marshal(manifest)
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	host := NewPluginHost(NewRegistry(), t.TempDir())
	defer host.Close()
	if _, err := host.Register(context.Background(), path, true); err != nil {
		t.Fatal(err)
	}
	provider, _ := host.registry.Get(manifest.ID)
	if _, err := provider.ValidateConnection(context.Background(), Connection{}); err == nil {
		t.Fatal("invalid connection config accepted")
	}
	if _, err := provider.ValidateConnection(context.Background(), Connection{Config: map[string]any{"path": "example"}}); err != nil {
		t.Fatal(err)
	}
	manifest.Configuration = map[string]any{"$ref": "https://untrusted.invalid/schema"}
	if err := manifest.validate(); err == nil {
		t.Fatal("external schema request allowed")
	}
	manifest.Configuration = nil
	manifest.ProtocolVersion = 2
	if err := manifest.validate(); err == nil {
		t.Fatal("unsupported protocol accepted")
	}
	manifest.ProtocolVersion = 1
	manifest.ID = "../../escape"
	if err := manifest.validate(); err == nil {
		t.Fatal("unsafe provider id accepted")
	}
}

func TestPluginQueuedCancellationAndResponsiveDescriptor(t *testing.T) {
	host := NewPluginHost(NewRegistry(), t.TempDir())
	defer host.Close()
	info, err := host.Register(context.Background(), pluginTestManifest(t, "timeout"), true)
	if err != nil {
		t.Fatal(err)
	}
	registered, _ := host.registry.Get(info.ID)
	provider := registered.(*externalIssueProvider)
	firstContext, stopFirst := context.WithTimeout(context.Background(), 3*time.Second)
	defer stopFirst()
	finished := make(chan error, 1)
	go func() { _, err := provider.ValidateConnection(firstContext, Connection{}); finished <- err }()
	deadline := time.Now().Add(time.Second)
	for len(provider.gate) != 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if len(provider.gate) != 0 {
		t.Fatal("first request never acquired provider channel")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	started := time.Now()
	if _, err := provider.ValidateConnection(ctx, Connection{}); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("queued cancellation: %v", err)
	}
	if time.Since(started) > 500*time.Millisecond {
		t.Fatal("queued request exceeded its deadline while waiting for serialization")
	}
	described := make(chan Descriptor, 1)
	go func() { described <- provider.Describe() }()
	select {
	case descriptor := <-described:
		if descriptor.ID != info.ID {
			t.Fatal("unexpected descriptor")
		}
	case <-time.After(500 * time.Millisecond):
		t.Fatal("a blocked external request locked provider discovery")
	}
	stopFirst()
	select {
	case <-finished:
	case <-time.After(2 * time.Second):
		t.Fatal("first request failed to stop")
	}
}

func TestPluginFinalResponseSurvivesImmediateProcessExit(t *testing.T) {
	path := pluginTestManifest(t, "oneshot")
	manifest, _, err := loadPluginManifest(path)
	if err != nil {
		t.Fatal(err)
	}
	entry, err := manifest.entrypoint(filepath.Dir(path))
	if err != nil {
		t.Fatal(err)
	}
	for attempt := 0; attempt < 8; attempt++ {
		process, err := startPluginProcess(entry, filepath.Dir(path))
		if err != nil {
			t.Fatal(err)
		}
		var descriptor Descriptor
		err = process.call(context.Background(), "initialize", map[string]any{"protocol_version": 1}, &descriptor)
		process.close()
		if err != nil || descriptor.ID != manifest.ID || len(descriptor.Configuration["payload"].(string)) != 256<<10 {
			t.Fatalf("final response %d: %v", attempt, err)
		}
	}
}

func TestPluginReferenceProvider(t *testing.T) {
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("python3 is not installed")
	}
	_, file, _, _ := runtime.Caller(0)
	example := filepath.Join(filepath.Dir(file), "..", "..", "examples", "issue-provider")
	path, err := filepath.Abs(filepath.Join(example, "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	host := NewPluginHost(NewRegistry(), t.TempDir())
	defer host.Close()
	info, err := host.Register(context.Background(), path, true)
	if err != nil {
		t.Fatal(err)
	}
	provider, _ := host.registry.Get(info.ID)
	connection := Connection{Config: map[string]any{"path": filepath.Join(example, "issues.json"), "page_size": float64(1)}}
	if _, err := provider.ValidateConnection(context.Background(), connection); err != nil {
		t.Fatal(err)
	}
	scopes, err := provider.ListScopes(context.Background(), connection)
	if err != nil || len(scopes) != 1 {
		t.Fatalf("reference scopes: %+v %v", scopes, err)
	}
	page, err := provider.SyncIssues(context.Background(), connection, SyncRequest{Scope: scopes[0]})
	if err != nil || len(page.Issues) != 1 || page.Issues[0].ExternalID != "EXAMPLE-1" {
		t.Fatalf("reference sync: %+v %v", page, err)
	}
	if comments, err := provider.(CommentReader).ListComments(context.Background(), connection, "EXAMPLE-1"); err != nil || len(comments) != 0 {
		t.Fatalf("reference comments: %+v %v", comments, err)
	}
	// Equal timestamp records must all survive inclusive incremental pagination.
	sourcePath := filepath.Join(t.TempDir(), "source.json")
	source := map[string]any{"issues": []Issue{
		{ExternalID: "B", Title: "Second", UpdatedAt: "2026-01-01T00:00:00Z"},
		{ExternalID: "A", Title: "First", UpdatedAt: "2026-01-01T00:00:00Z"},
		{ExternalID: "C", Title: "Third", UpdatedAt: "2026-01-01T00:00:00Z"},
	}}
	raw, _ := json.Marshal(source)
	if err := os.WriteFile(sourcePath, raw, 0600); err != nil {
		t.Fatal(err)
	}
	connection.Config["path"] = sourcePath
	request := SyncRequest{Scope: scopes[0], Since: "2026-01-01T00:00:00Z"}
	var identifiers []string
	for {
		page, err := provider.SyncIssues(context.Background(), connection, request)
		if err != nil || len(page.Issues) != 1 {
			t.Fatalf("reference paginated sync: %+v %v", page, err)
		}
		identifiers = append(identifiers, page.Issues[0].ExternalID)
		if page.NextCursor == "" {
			break
		}
		request.Cursor = page.NextCursor
		if len(identifiers) > 3 {
			t.Fatal("pagination did not terminate")
		}
	}
	if strings.Join(identifiers, ",") != "A,B,C" {
		t.Fatalf("equal timestamp records lost: %v", identifiers)
	}
}

func TestPluginProviderSynchronizesIntoOfflineCache(t *testing.T) {
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("python3 is not installed")
	}
	_, file, _, _ := runtime.Caller(0)
	example, err := filepath.Abs(filepath.Join(filepath.Dir(file), "..", "..", "examples", "issue-provider"))
	if err != nil {
		t.Fatal(err)
	}
	dataDir := t.TempDir()
	db, err := store.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	tx, err := db.DB.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err := store.MigrateIssues(tx); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	service := New(db, dataDir)
	defer service.Close()
	info, err := service.Plugins.Register(context.Background(), filepath.Join(example, "manifest.json"), true)
	if err != nil {
		t.Fatal(err)
	}
	connection, err := service.SaveConnection(context.Background(), Connection{
		ProviderID: info.ID, Name: "Local file source", Enabled: true,
		Config: map[string]any{"path": filepath.Join(example, "issues.json"), "page_size": float64(1)},
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	scopes, err := service.RemoteScopes(context.Background(), connection.ID)
	if err != nil || len(scopes) != 1 {
		t.Fatalf("remote scopes: %+v %v", scopes, err)
	}
	if _, err := service.SaveScope(context.Background(), scopes[0]); err != nil {
		t.Fatal(err)
	}
	if err := service.Sync(context.Background(), connection.ID); err != nil {
		t.Fatal(err)
	}
	issues, err := service.Search(context.Background(), Filter{Provider: info.ID})
	if err != nil || len(issues) != 1 || issues[0].Identifier != "EXAMPLE-1" {
		t.Fatalf("cached plugin issues: %+v %v", issues, err)
	}
	if err := service.Plugins.Remove(info.ID); err != nil {
		t.Fatal(err)
	}
	if err := service.Sync(context.Background(), connection.ID); err == nil {
		t.Fatal("removed plugin still synchronized")
	}
	cached, err := service.Get(context.Background(), issues[0].ID)
	if err != nil || cached.Title != issues[0].Title {
		t.Fatalf("provider removal destroyed cached issue: %+v %v", cached, err)
	}
}
