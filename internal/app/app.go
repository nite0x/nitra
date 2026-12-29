package app

import (
	"context"
	"os"
	"runtime"
	"sync"
	"sync/atomic"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/issue"
	"github.com/nite0x/nitra/internal/memory"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/platform"
	"github.com/nite0x/nitra/internal/project"
	"github.com/nite0x/nitra/internal/session"
	"github.com/nite0x/nitra/internal/task"
	"github.com/nite0x/nitra/internal/terminal"
)

type App struct {
	headless            bool
	Execution           *execution.Service
	Projects            *project.Service
	Sessions            *session.Service
	Terminals           *terminal.Manager
	Issues              *issue.Service
	Tasks               *task.Service
	Assistant           *assistant.Service
	delegations         *delegationService
	taskExecution       *taskExecutionCoordinator
	taskTools           taskToolGrants
	token               string
	environments        *environmentHub
	shutdown            func()
	closeOnce           sync.Once
	closeErr            error
	pickDirectory       func(context.Context) (string, error)
	openWorkspaceFile   func(context.Context, string, bool) error
	directoryPickerBusy atomic.Bool
	mcpInstallMu        sync.Mutex
	terminalWorktreeMu  sync.RWMutex
	browser             *browserAccess
	remoteMCP           *remoteMCPAccess
	voice               *codex.VoiceService
}

func openApp(dataDir, root string) (*App, error) { return openAppForExecution(dataDir, root, nil) }
func openAppForExecution(dataDir, root string, remote *execution.Client) (*App, error) {
	env, err := execution.Open(dataDir, root, remote)
	if err != nil {
		return nil, err
	}
	sessions := session.New(env)
	projects := project.New(env)
	projects.ReserveWorktree = sessions.ReserveWorktree
	a := &App{Execution: env, Projects: projects, Sessions: sessions, Terminals: terminal.New(), token: model.NewID() + model.NewID(), pickDirectory: platform.PickDirectory}
	a.Issues = issue.New(env.Store, env.DataDir)
	a.Tasks = task.New(env.Store)
	if remote == nil {
		if canTrackProcesses {
			sessions.TrackBackground = a.trackAgentBackground
		}
		if runtime.GOOS == "darwin" {
			a.openWorkspaceFile = platform.OpenMacFile
		}
		if launch, err := currentMCPLaunch(env.DataDir); err == nil {
			sessions.AssistantMCP = []string{launch.Command, "--mcp", "--data", launch.DataDir}
		}
		if binary, err := os.Executable(); err == nil {
			sessions.Memory = memory.New(memory.BundledBinary(binary), env.DataDir, env.Store.SessionBindingsContext)
		}
		a.voice = codex.NewVoiceService(env.DataDir, func(ctx context.Context) (codex.LiveClient, error) {
			client, err := codex.OpenLive(ctx)
			if err != nil {
				return nil, err
			}
			return codex.InspectPrompts(client, &sessions.PromptInspector, "voice", ""), nil
		})
		a.browser = newBrowserAccess(a)
		a.remoteMCP = newRemoteMCPAccess(a)
		projects.CheckWorktreeIdle = a.checkTerminalWorktree
		projects.ReserveWorktree = a.reserveWorktree
		a.setupAssistant()
		if a.Assistant != nil {
			if err := a.setupDelegations(); err != nil {
				a.Close()
				return nil, err
			}
		}
	}
	if err := a.setupTaskExecution(); err != nil {
		a.Close()
		return nil, err
	}
	return a, nil
}

// Close releases the resources owned by this application, including partially
// initialized remote environments. Schedulers are stopped by their owner first.
func (a *App) Close() error {
	a.closeOnce.Do(func() {
		a.Execution.Closing.Store(true)
		if a.delegations != nil {
			a.delegations.close()
		}
		if a.Assistant != nil {
			a.Assistant.Close()
		}
		a.closeTaskExecution()
		a.taskTools.close()
		if a.Issues != nil {
			a.Issues.Close()
		}
		if a.voice != nil {
			a.voice.Close()
		}
		if a.browser != nil {
			a.browser.close()
		}
		if a.remoteMCP != nil {
			a.remoteMCP.close()
		}
		if a.Terminals != nil {
			a.Terminals.Close()
		}
		a.Sessions.Close()
		a.Projects.Close()
		a.closeErr = a.Execution.Close()
	})
	return a.closeErr
}
