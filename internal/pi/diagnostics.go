package pi

import (
	"context"
	"fmt"
	"os"
	"os/user"
	"runtime"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/acp"
)

type Diagnostics = acp.Diagnostics

func Diagnose(ctx context.Context, open OpenRPCFunc) Diagnostics {
	if open == nil {
		open = OpenRPC
	}
	path, candidates := ResolveBinary()
	report := Diagnostics{
		Platform:   runtime.GOOS,
		CLIPath:    path,
		Candidates: candidates,
		AgentName:  "Pi",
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
		check("cli", "CLI 安装与路径", "error", "未找到 Pi CLI", "请先安装 Pi，或通过 PI_CLI_PATH 指定可执行文件。")
		return report
	}
	check("cli", "CLI 安装与路径", "ok", path, "")

	versionCtx, stop := context.WithTimeout(ctx, 5*time.Second)
	if out, err := Command(versionCtx, "--version").Output(); err == nil {
		report.Version = strings.TrimSpace(string(out))
	}
	stop()

	dir, err := os.MkdirTemp("", "nitra-pi-diag-")
	if err != nil {
		check("rpc", "RPC 协议连接", "error", err.Error(), "请检查本机临时目录权限。")
		return report
	}
	defer os.RemoveAll(dir)

	probeCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	client, err := open(probeCtx, dir, "--no-session", "--no-approve")
	if err != nil {
		check("rpc", "RPC 协议连接", "error", err.Error(), "请确认已安装的 Pi 版本支持 `pi --mode rpc`。")
		return report
	}
	defer client.Close()

	var state State
	if err := client.Call(probeCtx, map[string]any{"type": "get_state"}, &state); err != nil {
		check("rpc", "RPC 协议连接", "error", err.Error(), "请检查 Pi 运行环境是否正常。")
		return report
	}
	check("rpc", "RPC 协议连接", "ok", "Pi RPC 已连接", "")

	var modelsResp struct {
		Models []Model `json:"models"`
	}
	if err := client.Call(probeCtx, map[string]any{"type": "get_available_models"}, &modelsResp); err != nil {
		check("models", "认证与可用模型", "warning", err.Error(), "请在终端运行 pi 并执行 /login，或配置对应的模型提供商 API Key。")
		return report
	}
	if len(modelsResp.Models) == 0 {
		check("models", "认证与可用模型", "warning", "当前没有可用模型", "请在终端运行 pi 并执行 /login 登录提供商，或配置 API Key 环境变量。")
		return report
	}
	check("models", "认证与可用模型", "ok", fmt.Sprintf("已检测到 %d 个可用模型", len(modelsResp.Models)), "")
	return report
}
