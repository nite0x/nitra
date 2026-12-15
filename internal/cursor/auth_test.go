package cursor

import (
	"bufio"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nite0x/nitra/internal/acp"
)

// Run a real stdio peer through OpenACP, without using installed credentials or
// opening a browser. Like Cursor, the peer loads its login state at startup and
// would start interactive login if authenticate were called.
func TestMain(m *testing.M) {
	if os.Getenv("NITRA_CURSOR_AUTH_TEST_PROCESS") != "1" {
		os.Exit(m.Run())
	}
	for _, arg := range os.Args[1:] {
		if arg == "--version" {
			_, _ = os.Stdout.WriteString("cursor-auth-fixture\n")
			os.Exit(0)
		}
	}
	log, err := os.OpenFile(os.Getenv("NITRA_CURSOR_AUTH_TEST_LOG"), os.O_APPEND|os.O_WRONLY|os.O_CREATE, 0600)
	if err != nil {
		os.Exit(1)
	}
	defer log.Close()
	scanner, encoder := bufio.NewScanner(os.Stdin), json.NewEncoder(os.Stdout)
	for scanner.Scan() {
		var request struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
		}
		if json.Unmarshal(scanner.Bytes(), &request) != nil {
			os.Exit(1)
		}
		_, _ = log.WriteString(request.Method + "\n")
		response := map[string]any{"jsonrpc": "2.0", "id": request.ID}
		switch request.Method {
		case "initialize":
			response["result"] = map[string]any{"protocolVersion": 1, "authMethods": []any{map[string]any{"id": "cursor_login", "name": "Cursor Login"}}}
		case "authenticate":
			response["error"] = map[string]any{"code": -32603, "message": "Interactive browser login was requested"}
		case "session/list", "session/new":
			if os.Getenv("NITRA_CURSOR_AUTH_TEST_LOGGED_IN") != "1" {
				response["error"] = map[string]any{"code": -32000, "message": "Authentication required. Please run cursor-agent login first."}
			} else if request.Method == "session/list" {
				response["result"] = map[string]any{"sessions": []any{map[string]any{"sessionId": "existing", "cwd": "/workspace"}}}
			} else {
				response["result"] = map[string]any{"sessionId": "options", "models": map[string]any{"currentModelId": "default[]", "availableModels": []any{map[string]any{"modelId": "default[]", "name": "Auto"}}}}
			}
		default:
			response["error"] = map[string]any{"code": -32601, "message": "Unexpected method"}
		}
		if encoder.Encode(response) != nil {
			os.Exit(1)
		}
	}
	os.Exit(0)
}

func TestCursorDiscoveryNeverStartsInteractiveLogin(t *testing.T) {
	for _, loggedIn := range []bool{false, true} {
		name, state := "signed-out", "0"
		if loggedIn {
			name, state = "signed-in", "1"
		}
		t.Run(name, func(t *testing.T) {
			binary, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			log := filepath.Join(t.TempDir(), "rpc.log")
			t.Setenv("CURSOR_AGENT_PATH", binary)
			t.Setenv("NITRA_CURSOR_AUTH_TEST_PROCESS", "1")
			t.Setenv("NITRA_CURSOR_AUTH_TEST_LOGGED_IN", state)
			t.Setenv("NITRA_CURSOR_AUTH_TEST_LOG", log)
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()

			// Repeated sidebar refreshes open independent ACP connections.
			for range 3 {
				client, _, err := OpenACP(ctx)
				if err != nil {
					t.Fatal(err)
				}
				var list acp.SessionListResult
				err = client.Call(ctx, "session/list", map[string]any{}, &list)
				client.Close()
				if loggedIn && (err != nil || len(list.Sessions) != 1) || !loggedIn && !acp.IsAuthRequired(err) {
					t.Fatalf("session discovery: %+v, %v", list, err)
				}
			}

			catalog, err := DiscoverCatalog(ctx, OpenACP)
			if loggedIn && (err != nil || catalog.CurrentModel != "default[]") || !loggedIn && !acp.IsAuthRequired(err) {
				t.Fatalf("model discovery: %+v, %v", catalog, err)
			}
			report := Diagnose(ctx, nil)
			wantStatus := "warning"
			if loggedIn {
				wantStatus = "ok"
			}
			if report.Status != wantStatus || len(report.Checks) != 3 || report.Checks[1].Status != "ok" {
				t.Fatalf("diagnostics: %+v", report)
			}
			if !loggedIn && (!strings.Contains(report.Checks[2].Advice, "cursor-agent login") || strings.Contains(report.Checks[1].Message, "完成认证")) {
				t.Fatalf("diagnostics confused a handshake with authentication: %+v", report)
			}
			calls, err := os.ReadFile(log)
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(string(calls), "authenticate") {
				t.Fatalf("discovery requested interactive login: %s", calls)
			}
		})
	}
}
