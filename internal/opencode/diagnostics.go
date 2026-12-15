package opencode

import (
	"context"
	"os/user"
	"runtime"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/acp"
)

type Diagnostics = acp.Diagnostics

func Diagnose(ctx context.Context, open func(context.Context, ...string) (acp.Client, acp.InitializeResult, error)) Diagnostics {
	if open == nil {
		open = OpenACP
	}
	path, candidates := ResolveBinary()
	report := Diagnostics{
		Platform:   runtime.GOOS,
		CLIPath:    path,
		Candidates: candidates,
		AgentName:  "OpenCode",
		CheckedAt:  time.Now().UTC().Format(time.RFC3339),
		Status:     "ok",
		Checks:     []acp.DiagnosticCheck{},
	}
	if u, err := user.Current(); err == nil {
		report.User = u.Username
	}
	check := func(id, name, status, message, advice string) {
		report.Checks = append(report.Checks, acp.DiagnosticCheck{ID: id, Name: name, Status: status, Message: message, Advice: advice})
		if status == "error" || (status == "warning" && report.Status == "ok") {
			report.Status = status
		}
	}
	if path == "" {
		check("cli", "CLI 安装与路径", "error", "未找到 OpenCode CLI", "请先安装 OpenCode，或通过 OPENCODE_PATH 指定可执行文件。")
		return report
	}
	check("cli", "CLI 安装与路径", "ok", path, "")
	versionCtx, stop := context.WithTimeout(ctx, 5*time.Second)
	if out, err := Command(versionCtx, "--version").Output(); err == nil {
		report.Version = strings.TrimSpace(string(out))
	}
	stop()

	probeCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	client, init, err := open(probeCtx)
	if err != nil {
		check("acp", "ACP 协议握手", "error", err.Error(), "请确认 OpenCode 版本支持 `opencode acp`。")
		return report
	}
	defer client.Close()
	report.AuthMethods = init.AuthMethods
	if init.AgentInfo.Version != "" && report.Version == "" {
		report.Version = init.AgentInfo.Version
	}
	check("acp", "ACP 协议握手", "ok", "OpenCode ACP 已连接", "")

	var list acp.SessionListResult
	if err := client.Call(probeCtx, "session/list", map[string]any{}, &list); err != nil {
		advice := "请检查 OpenCode 认证状态或网络环境。"
		if acp.IsAuthRequired(err) {
			advice = "OpenCode 尚未登录，请先在终端运行 opencode auth login 完成认证。"
		}
		check("sessions", "认证与对话接口", "warning", err.Error(), advice)
		return report
	}
	check("sessions", "认证与对话接口", "ok", "已成功连接并读取对话列表", "")
	return report
}
