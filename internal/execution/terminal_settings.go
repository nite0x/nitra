package execution

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/nite0x/nitra/internal/httpx"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/platform"
)

func DefaultTerminalSettings() model.TerminalSettings {
	if runtime.GOOS == "darwin" {
		return model.TerminalSettings{Kind: "macos-terminal", Style: "macos-terminal"}
	}
	if runtime.GOOS == "windows" {
		if _, err := exec.LookPath("wt.exe"); err == nil {
			return model.TerminalSettings{Kind: "windows-terminal", Style: "windows-terminal"}
		}
		return model.TerminalSettings{Kind: "powershell", Style: "powershell"}
	}
	if os.Getenv("WSL_DISTRO_NAME") != "" {
		return model.TerminalSettings{Kind: "windows-terminal", Style: "windows-terminal"}
	}
	return model.TerminalSettings{Kind: "auto", Style: "command"}
}

func (a *Service) TerminalSettings() (model.TerminalSettings, error) {
	raw, err := a.Store.Setting(context.Background(), "terminal")
	if errors.Is(err, sql.ErrNoRows) {
		return DefaultTerminalSettings(), nil
	}
	if err != nil {
		return model.TerminalSettings{}, err
	}
	var settings model.TerminalSettings
	err = json.Unmarshal([]byte(raw), &settings)
	return settings, err
}

func (a *Service) TerminalSettingsHandler(w http.ResponseWriter, r *http.Request) {
	var settings model.TerminalSettings
	if !httpx.Decode(w, r, &settings) {
		return
	}
	settings.Path = strings.TrimSpace(settings.Path)
	switch settings.Kind {
	case "macos-terminal":
		if runtime.GOOS != "darwin" || a.Remote != nil {
			httpx.WriteError(w, 400, "macOS Terminal 仅用于 macOS 本机")
			return
		}
		settings.Path, settings.Style = "", settings.Kind
	case "windows-terminal", "otty", "powershell":
		settings.Path = ""
		settings.Style = settings.Kind
	case "custom":
		if settings.Style != "windows-terminal" && settings.Style != "otty" && settings.Style != "command" {
			httpx.WriteError(w, 400, "请选择自定义终端的启动方式")
			return
		}
		var err error
		if a.Remote != nil {
			err = a.Remote.Call(r.Context(), Request{Op: "validate-terminal", Path: settings.Path}, nil)
		} else {
			_, err = CustomTerminalPath(settings.Path)
		}
		if err != nil {
			httpx.WriteError(w, 400, err.Error())
			return
		}
	case "auto":
		settings.Path, settings.Style = "", "command"
	default:
		httpx.WriteError(w, 400, "请选择当前执行环境支持的终端工具")
		return
	}
	// Save valid preferences even if an app is temporarily unavailable (e.g. before installation).
	a.Mu.Lock()
	raw, err := json.Marshal(settings)
	if err == nil {
		err = a.Store.SaveSetting(context.Background(), "terminal", string(raw))
	}
	a.Mu.Unlock()
	if err != nil {
		httpx.DbError(w, err)
		return
	}
	httpx.WriteJSON(w, 200, a.ResolveTerminal(settings))
}

// Paths are executable names only; never evaluate them as a shell command.
func CustomTerminalPath(raw string) (string, error) {
	if raw == "" || strings.ContainsAny(raw, "\x00\r\n\"") {
		return "", fmt.Errorf("请输入终端程序的绝对路径，不要添加引号或命令参数")
	}
	if len(raw) >= 3 && raw[1] == ':' && (raw[2] == '\\' || raw[2] == '/') {
		if runtime.GOOS != "windows" {
			raw = "/mnt/" + strings.ToLower(raw[:1]) + "/" + strings.ReplaceAll(raw[3:], "\\", "/")
		}
	}
	if !filepath.IsAbs(raw) {
		return "", fmt.Errorf("请输入终端可执行文件的绝对路径，不要添加引号或参数")
	}
	return filepath.Clean(raw), nil
}

func ResolveTerminal(settings model.TerminalSettings) (string, error) {
	if usesMacTerminal(settings) {
		for _, app := range []string{"/System/Applications/Utilities/Terminal.app", "/Applications/Utilities/Terminal.app"} {
			if info, err := os.Stat(app); err == nil && info.IsDir() {
				return app, nil
			}
		}
		return "", fmt.Errorf("未找到系统 Terminal.app，请检查 macOS 系统终端")
	}
	if settings.Kind == "powershell" {
		if runtime.GOOS != "windows" {
			return "", fmt.Errorf("独立 PowerShell 终端仅用于 Windows 本机")
		}
		return exec.LookPath("powershell.exe")
	}
	switch settings.Kind {
	case "windows-terminal":
		if path, err := exec.LookPath("wt.exe"); err == nil {
			return path, nil
		}
	case "otty":
		if path, err := exec.LookPath("otty.exe"); err == nil {
			return OttyCLIPath(path), nil
		}
		for _, base := range []string{WindowsLocalAppData(), "/mnt/c/Program Files", "/mnt/c/Program Files (x86)"} {
			if base == "" {
				continue
			}
			for _, rel := range []string{"Programs/otty/bin/otty.exe", "Programs/otty/otty.exe", "Otty/bin/otty.exe", "Otty/otty.exe"} {
				if path, err := exec.LookPath(filepath.Join(base, rel)); err == nil {
					return OttyCLIPath(path), nil
				}
			}
		}
	case "custom":
		path, err := CustomTerminalPath(settings.Path)
		if err != nil {
			return "", err
		}
		if path, err = exec.LookPath(path); err == nil {
			if st, err := os.Stat(path); err == nil && !st.IsDir() {
				if settings.Style == "otty" {
					return OttyCLIPath(path), nil
				}
				return path, nil
			}
		}
		return "", fmt.Errorf("自定义终端程序不存在或不可执行，请在“终端设置”检查路径")
	case "auto":
		for _, name := range []string{"x-terminal-emulator", "gnome-terminal", "konsole"} {
			if path, err := exec.LookPath(name); err == nil {
				return path, nil
			}
		}
	}
	return "", fmt.Errorf("未找到%s，请安装后重试，或在“终端设置”指定程序路径", settings.Label())
}

func OttyCLIPath(path string) string {
	// Windows ships both a GUI executable and a control CLI under bin/.
	if cli, err := exec.LookPath(filepath.Join(filepath.Dir(path), "bin", "otty.exe")); err == nil {
		return cli
	}
	return path
}

var localAppDataOnce sync.Once
var localAppDataPath string

func WindowsLocalAppData() string {
	localAppDataOnce.Do(func() {
		raw := os.Getenv("LOCALAPPDATA")
		if raw == "" && os.Getenv("WSL_DISTRO_NAME") != "" {
			// Query the current Windows user only; do not scan other users' installations.
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			out, err := exec.CommandContext(ctx, "cmd.exe", "/d", "/c", "echo", "%LOCALAPPDATA%").Output()
			if err == nil {
				raw = strings.TrimSpace(string(out))
			}
		}
		localAppDataPath, _ = CustomTerminalPath(raw)
	})
	return localAppDataPath
}

func TerminalCommand(settings model.TerminalSettings, launcher, distro string, p model.LaunchPlan) (*exec.Cmd, error) {
	if usesMacTerminal(settings) {
		return exec.Command("/usr/bin/open", "-a", launcher, p.Script), nil
	}
	command := []string{"bash", p.Script}
	if runtime.GOOS == "windows" {
		command = []string{"powershell.exe", "-NoLogo", "-NoProfile", "-NoExit", "-ExecutionPolicy", "Bypass", "-File", p.Script}
	} else if strings.EqualFold(filepath.Ext(launcher), ".exe") {
		if distro == "" {
			return nil, fmt.Errorf("Windows 终端需要从 WSL 服务启动，请检查 WSL_DISTRO_NAME")
		}
		command = append([]string{"wsl.exe", "-d", distro, "--cd", p.Cwd, "--exec"}, command...)
	}
	style := settings.Style
	if settings.Kind != "custom" {
		style = settings.Kind
	}
	var args []string
	switch style {
	case "powershell":
		if runtime.GOOS != "windows" {
			return nil, fmt.Errorf("PowerShell 终端仅用于 Windows 本机")
		}
		args = command[1:]
	case "windows-terminal":
		args = append([]string{"-w", "new", "new-tab", "--title", p.Title}, command...)
	case "otty":
		parts := make([]string, len(command))
		for i, arg := range command {
			if strings.EqualFold(filepath.Ext(launcher), ".exe") {
				parts[i] = WindowsQuoteArg(arg)
			} else {
				parts[i] = platform.ShellQuote(arg)
			}
		}
		args = []string{"tab", "new", "--json", "--title", p.Title, "--command", strings.Join(parts, " ")}
	case "command":
		args = append([]string{"-e"}, command...)
	case "auto":
		flag := "-e"
		if filepath.Base(launcher) == "gnome-terminal" {
			flag = "--"
		}
		args = append([]string{flag}, command...)
	default:
		return nil, fmt.Errorf("不支持的终端启动方式，请重新保存终端设置")
	}
	return exec.Command(launcher, args...), nil
}

func usesMacTerminal(settings model.TerminalSettings) bool {
	return runtime.GOOS == "darwin" && (settings.Kind == "macos-terminal" || settings.Kind == "auto")
}

func terminalChoices(system string, wsl bool) ([]string, []string) {
	switch {
	case system == "darwin":
		return []string{"macos-terminal", "custom", "auto"}, []string{"command"}
	case system == "windows":
		return []string{"windows-terminal", "powershell", "otty", "custom"}, []string{"windows-terminal", "otty", "command"}
	case wsl:
		return []string{"windows-terminal", "otty", "custom", "auto"}, []string{"windows-terminal", "otty", "command"}
	default:
		return []string{"auto", "custom"}, []string{"command"}
	}
}

// Quote a Windows argv element for CreateProcess / CommandLineToArgvW, including
// embedded quotes and trailing backslashes. This string is never a shell script.
func WindowsQuoteArg(arg string) string {
	var out strings.Builder
	out.WriteByte('"')
	backslashes := 0
	for _, c := range arg {
		if c == '\\' {
			backslashes++
			continue
		}
		if c == '"' {
			out.WriteString(strings.Repeat("\\", backslashes*2+1))
		} else {
			out.WriteString(strings.Repeat("\\", backslashes))
		}
		backslashes = 0
		out.WriteRune(c)
	}
	out.WriteString(strings.Repeat("\\", backslashes*2))
	out.WriteByte('"')
	return out.String()
}

func LaunchOtty(launcher string, args []string, cwd string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return LaunchOttyContext(ctx, launcher, args, cwd)
}

func LaunchOttyContext(ctx context.Context, launcher string, args []string, cwd string) error {
	run := func(args ...string) ([]byte, error) {
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, launcher, args...)
		cmd.Dir = cwd
		return cmd.CombinedOutput()
	}
	out, err := run(args...)
	if err != nil && strings.Contains(string(out), "Cannot connect to Otty") {
		// The CLI needs a running GUI. Start it, then create our own new tab;
		// never send commands into an existing user pane.
		// The GUI can inherit the CLI's output handles. Do not capture its output
		// or wait for EOF: those handles may stay open for the GUI's lifetime.
		start := exec.Command(launcher, "open", "--json")
		start.Dir = cwd
		if startErr := start.Start(); startErr != nil {
			return fmt.Errorf("无法启动 Otty，请检查终端程序路径：%w", startErr)
		}
		go func() { _ = start.Wait() }()
		for {
			select {
			case <-ctx.Done():
				return fmt.Errorf("等待 Otty 初始化超时或已取消，请稍后重试：%w", ctx.Err())
			case <-time.After(200 * time.Millisecond):
			}
			out, err = run(args...)
			// On cold start the IPC server accepts requests before the GUI has
			// registered tab.new. Retry that explicit rejection too; never retry
			// a timed-out creation whose outcome is unknown (it could duplicate tabs).
			if err == nil || (!strings.Contains(string(out), "Cannot connect to Otty") &&
				!strings.Contains(string(out), "unknown command: tab.new")) {
				break
			}
		}
	}
	if ctx.Err() != nil {
		return fmt.Errorf("等待 Otty 响应超时或已取消，请稍后重试：%w", ctx.Err())
	}
	if err != nil {
		if strings.Contains(string(out), "unknown command: tab.new") {
			return fmt.Errorf("当前运行中的 Otty 不支持新建标签页并执行 WSL 命令。请完全退出并重新打开 Otty 后重试；仍失败时请更新 Otty，或在“终端设置”选择 Windows Terminal")
		}
		return fmt.Errorf("无法打开 Otty：%w；%s", err, strings.TrimSpace(string(out)))
	}
	var result struct {
		OK   bool `json:"ok"`
		Data struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if json.Unmarshal(out, &result) != nil || !result.OK || result.Data.ID == "" {
		return fmt.Errorf("Otty 未确认标签页创建，请将程序路径指向安装目录下的 bin/otty.exe 命令行程序")
	}
	return nil
}
