package app

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/platform"
)

// Run starts the desktop host, HTTP service, or a command-line mode.
func Run() {
	if len(os.Args) > 1 && os.Args[1] == "--mcp" {
		if err := runMCP(os.Args[2:]); err != nil {
			log.Fatal(err)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "--codex-live" {
		platform.ConfigureCommandEnvironment()
		if home, err := os.UserHomeDir(); err == nil {
			_ = os.Setenv("PATH", filepath.Join(home, ".local", "bin")+string(os.PathListSeparator)+os.Getenv("PATH"))
		}
		if err := codex.RelayDaemon(context.Background(), os.Stdin, os.Stdout); err != nil {
			log.Print(err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "--execution-agent" {
		if home, err := os.UserHomeDir(); err == nil {
			_ = os.Setenv("PATH", filepath.Join(home, ".local", "bin")+string(os.PathListSeparator)+os.Getenv("PATH"))
		}
		if err := runExecutionAgent(os.Stdin, os.Stdout); err != nil {
			log.Print(err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "credential-helper" {
		if len(os.Args) != 3 {
			fmt.Fprintln(os.Stderr, "凭证助手需要 get/store/erase 操作")
			os.Exit(1)
		}
		if err := execution.CredentialBridge(execution.WindowsCredentialManager(), os.Args[2], os.Stdin, os.Stdout, os.Stderr); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	home, _ := os.UserHomeDir()
	defaultRoot := filepath.Join(home, "workspaces")
	defaultAddress := "127.0.0.1:4317"
	if runtime.GOOS == "windows" {
		defaultAddress = "127.0.0.1:0"
	}
	addr := flag.String("listen", defaultAddress, "local HTTP address")
	data := flag.String("data", platform.DefaultDataDir(), "SQLite and launcher directory")
	root := flag.String("root", defaultRoot, "parent directory for new Worktrees")
	headless := flag.Bool("headless", runtime.GOOS != "windows", "run without the desktop window")
	interactive := flag.Bool("interactive-sessions", false, "enable agent chat (enabled by default; retained for compatibility)")
	readOnly := flag.Bool("read-only-sessions", false, "disable agent chat and show session history only")
	stopInstance := flag.String("stop-instance", "", "limit --stop to the desktop handshake instance")
	stopService := flag.Bool("stop", false, "stop the background service when no Git operation is running")
	prepareUpgrade := flag.Bool("prepare-upgrade", false, "safely stop an existing backend before replacing installed files; succeed when already stopped")
	desktopStart := flag.Bool("desktop-start", false, "start or reuse the desktop backend and print its JSON handshake")
	force := flag.Bool("force", false, "stop even with active agents")
	var server *serverOptions
	if len(os.Args) > 1 {
		command := os.Args[1]
		switch command {
		case "--version", "version":
			fmt.Println("Nitra", BuildVersion)
			return
		case "serve", "register", "status", "stop", "pair", "devices", "revoke":
			options, argument, confirmed, err := serverFlags(command, os.Args[2:], *data, *root)
			if errors.Is(err, flag.ErrHelp) {
				return
			}
			if err != nil {
				log.Fatal(err)
			}
			if command != "serve" {
				if err := coreCommand(command, options.Data, argument, confirmed); err != nil {
					log.Fatal(err)
				}
				return
			}
			server = &options
			*data, *root, *readOnly, *headless, *addr = options.Data, options.Root, options.ReadOnly, true, "127.0.0.1:0"
			log.SetOutput(os.Stdout)
		}
	}
	if server == nil {
		flag.Parse()
		if flag.NArg() != 0 {
			log.Fatalf("unknown command %q; use serve, register, status, pair, devices, revoke or stop", flag.Arg(0))
		}
	}
	if *prepareUpgrade {
		if *desktopStart || *stopService || *interactive {
			log.Fatal("prepare-upgrade 不能与其他运行模式同时使用")
		}
		if err := prepareDesktopUpgrade(*data); err != nil {
			log.Fatal(err)
		}
		return
	}
	rootExplicit, listenExplicit := false, false
	flag.Visit(func(f *flag.Flag) {
		rootExplicit = rootExplicit || f.Name == "root"
		listenExplicit = listenExplicit || f.Name == "listen"
	})
	if *desktopStart {
		if *stopService || *interactive {
			log.Fatal("desktop-start 不能与 stop 或 interactive-sessions 同时使用")
		}
		if !listenExplicit {
			*addr = "127.0.0.1:0"
		}
		info, err := ensureDesktopService(*data, *root, *addr, rootExplicit)
		if err != nil {
			log.Fatal(err)
		}
		if err := json.NewEncoder(os.Stdout).Encode(struct {
			desktopServiceInfo
			Instance string `json:"instance"`
		}{info, info.instanceID()}); err != nil {
			log.Fatal(err)
		}
		return
	}
	if *stopService {
		if err := stopDesktopInstance(*data, *stopInstance, *force); err != nil {
			log.Fatal(err)
		}
		return
	}
	if runtime.GOOS == "windows" && !*headless {
		if err := runDesktopHost(*data, *root, *addr); err != nil {
			platform.ShowDesktopError(err)
			os.Exit(1)
		}
		return
	}
	host, _, err := net.SplitHostPort(*addr)
	if err != nil || (host != "localhost" && (net.ParseIP(host) == nil || !net.ParseIP(host).IsLoopback())) {
		log.Fatal("listen 必须是本地回环地址")
	}
	if err := os.MkdirAll(*data, 0700); err != nil {
		log.Fatal(err)
	}
	unlock, err := platform.LockDataDirectory(*data)
	if err != nil {
		if !*headless {
			if saved, readErr := os.ReadFile(filepath.Join(*data, "instance-url")); readErr == nil {
				if err := platform.ShowDesktop(strings.TrimSpace(string(saved)), *data); err == nil {
					return
				}
			}
		}
		log.Fatal("当前数据目录已由另一个实例使用：", err)
	}
	defer unlock()
	platform.ConfigureCommandEnvironment()
	a, err := openApp(*data, *root)
	if err != nil {
		log.Fatal(err)
	}
	defer a.Close()
	a.Execution.ReadOnlySessions = *readOnly
	a.headless = server != nil
	if server != nil {
		a.browser.publicOrigin = server.PublicOrigin
	}
	hub, err := newEnvironmentHub(a)
	if err != nil {
		log.Fatal(err)
	}
	defer hub.Close()
	if a.delegations != nil && !a.Execution.ReadOnlySessions {
		if err := a.delegations.restoreGroups(); err != nil {
			log.Fatal(err)
		}
	}
	srv := &http.Server{Addr: *addr, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	srv.BaseContext = func(net.Listener) context.Context { return ctx }
	a.shutdown = stop
	srv.Handler = a.handler()
	listener, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatal(err)
	}
	address := "http://" + listener.Addr().String()
	_ = os.WriteFile(filepath.Join(*data, "instance-url"), []byte(address), 0600)
	defer os.Remove(filepath.Join(*data, "instance-url"))
	if server != nil {
		if err := a.browser.serve(server.Port); err != nil {
			log.Fatal(err)
		}
		origin := fmt.Sprintf("http://127.0.0.1:%d", server.Port)
		if server.PublicOrigin != "" {
			origin = server.PublicOrigin
			log.Printf("WARNING: Paired clients can operate local projects via agents. Forward only the Web port %d through your HTTPS proxy.", server.Port)
		}
		log.Printf("Web: %s | Run nitra pair --data %q in another terminal", origin, *data)
	} else if err := a.browser.restore(); err != nil {
		log.Printf("Browser access: %v", err)
	}
	if err := writeDesktopService(*data, a.desktopInfo(address)); err != nil {
		log.Fatal(err)
	}
	defer os.Remove(filepath.Join(*data, "service.json"))
	if a.remoteMCP != nil {
		if err := a.remoteMCP.restore(); err != nil {
			log.Printf("Remote MCP: %v", err)
		}
	}
	if server == nil {
		log.Printf("Nitra: %s | SQLite: %s | worktrees: %s", address, *data, a.Execution.Root)
	}
	go func() {
		if err := srv.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Print(err)
			stop()
		}
	}()
	if !*headless {
		if err := platform.ShowDesktop(address, *data); err != nil {
			log.Print(err)
		}
		stop()
	}
	<-ctx.Done()
	a.Execution.Closing.Store(true)
	shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdown); err != nil {
		_ = srv.Close()
	}
}
