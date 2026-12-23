// Package session indexes Codex threads and owns history, chat runs and terminal
// handoff and their working directory associations.
package session

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/agentprompt"
	"github.com/nite0x/nitra/internal/agy"
	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/cursor"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/memory"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/opencode"
	"github.com/nite0x/nitra/internal/pi"
	"github.com/nite0x/nitra/internal/platform"
	"github.com/nite0x/nitra/internal/store"
)

type Service struct {
	composerMu     sync.Mutex
	composerExpiry time.Time
	methods        map[string]bool
	chatRuntime
	controlCoordinator
	Execution         *execution.Service
	AssistantMCP      []string
	TrackBackground   func(context.Context, BackgroundLaunch) string
	Memory            *memory.Service
	InstructionStore  *store.Store
	PromptInspector   agentprompt.Inspector
	openSessions      func(context.Context) (codex.SessionClient, error)
	openCloudSessions func(context.Context) (codex.SessionClient, error)
	sessionPool       *codex.SessionPool
	codexInstaller    codex.Installer
	openLive          func(context.Context) (codex.LiveClient, error)
	openTitleLive     func(context.Context) (codex.LiveClient, error)
	openCursor        func(context.Context, ...string) (acp.Client, acp.InitializeResult, error)
	cursorCatalogMu   sync.Mutex
	cursorCatalog     *acp.OptionCatalog
	openOpenCode      func(context.Context, ...string) (acp.Client, acp.InitializeResult, error)
	openCodeFork      atomic.Int32 // 0 unknown, 1 unavailable, 2 supported
	openCodeCatalogMu sync.Mutex
	openCodeCatalog   *acp.OptionCatalog
	openPi            pi.OpenRPCFunc
	piSessionDir      string
	piCatalogMu       sync.Mutex
	piCatalog         *pi.OptionCatalog
	openAgy           func(context.Context, ...string) (acp.Client, acp.InitializeResult, error)
	diagnoseAgy       func(context.Context) agy.Diagnostics
	agyFork           atomic.Int32 // 0 unknown, 1 unavailable, 2 supported
	agyList           *agyListJob
	agyListClosed     bool
	agyCatalogMu      sync.Mutex
	agyCatalog        *agy.OptionCatalog
	agyOptionsJob     *agyOptionsJob
	watchHistory      func(context.Context, string, func(HistoryPush) error) error
	terminalConflict  func(string, string) error
	openExternal      func(string) error
	bridgeMu          sync.Mutex
	catalogMu         sync.Mutex
	catalogs          map[string]*catalogEntry
	cloudCatalogCache *cloudCatalogEntry
	agyQuotaMu        sync.Mutex
	agyQuota          []agy.QuotaGroup
	agyQuotaAt        time.Time
	cursorUsageMu     sync.Mutex
	cursorUsage       *cursor.Usage
	rateLimitsMu      sync.Mutex
	rateLimits        *RateLimitsResponse
	bridges           map[string]*terminalBridge
	mediaOnce         sync.Once
	mediaKey          [32]byte
	searchMu          sync.Mutex
	searchIndexer     *conversationIndexer
	searchClosed      bool
}

func New(environment *execution.Service) *Service {
	s := &Service{Execution: environment, openSessions: codex.OpenSessionClient, openLive: codex.OpenLive, openAgy: agy.OpenACP, openCursor: cursor.OpenACP, openOpenCode: opencode.OpenACP, openPi: pi.OpenRPC, watchHistory: WatchCodexHistory, terminalConflict: terminalSessionConflict, openExternal: platform.OpenExternal, chatRuntime: chatRuntime{chats: map[string]*ChatRun{}, streamShutdown: make(chan struct{})}, bridges: map[string]*terminalBridge{}}
	s.diagnoseAgy = func(ctx context.Context) agy.Diagnostics { return agy.Diagnose(ctx, s.openAgy) }
	if environment.Remote != nil {
		s.openLive = environment.Remote.OpenCodex
		s.terminalConflict = func(id, cwd string) error {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			return environment.Remote.Call(ctx, execution.Request{Op: "session-conflict", Path: cwd, Method: id}, nil)
		}
		s.openSessions = func(ctx context.Context) (codex.SessionClient, error) {
			return &execution.Sessions{Context: ctx, Client: environment.Remote}, nil
		}
		s.watchHistory = func(ctx context.Context, id string, emit func(HistoryPush) error) error {
			return watchRemoteHistory(ctx, environment.Remote, id, emit)
		}
	} else {
		// The host boot time says nothing about a remote execution environment.
		if environment.Store != nil && !environment.ReadOnlySessions {
			if err := environment.Store.InterruptPreBootRuns(context.Background(), platform.BootTimeUnix()); err != nil {
				slog.Warn("Could not recover runs after reboot", "error", err)
			}
		}
		s.sessionPool = codex.NewSessionPool()
		s.openSessions = s.sessionPool.Open
		s.openCloudSessions = s.openSessions
	}
	s.openTitleLive = s.openLive
	s.InstructionStore = environment.Store
	return s
}

// A launcher can exit after accepting the request. Only release an unused
// reservation; an already connected terminal retains its ownership.
func (s *Service) releaseUnconnectedBridge(plan model.LaunchPlan) {
	if len(plan.Args) == 0 {
		return
	}
	s.bridgeMu.Lock()
	b := s.bridges[strings.TrimPrefix(plan.Args[len(plan.Args)-1], "unix://")]
	s.bridgeMu.Unlock()
	if b == nil {
		return
	}
	b.mu.Lock()
	unused := !b.connected
	if unused {
		b.revoked = true
	}
	b.mu.Unlock()
	if unused {
		b.Close()
	}
}

func (s *Service) Close() {
	s.closeAgyList()
	s.closeSearchIndex()
	s.codexInstaller.Close()
	s.CloseChats()
	s.CloseBridges()
	if s.sessionPool != nil {
		s.sessionPool.Close()
	}
}
