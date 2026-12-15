package execution

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"

	"github.com/nite0x/nitra/internal/cursor"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/platform"
)

func (a *Service) LaunchSimpleTerminal(p model.LaunchPlan) error {
	settings, err := a.TerminalSettings()
	if err != nil {
		return err
	}
	if a.Remote != nil {
		return a.Remote.Call(context.Background(), Request{Op: "terminal", Plan: &p, Settings: settings}, nil)
	}
	if err := WriteTerminalScript(a.DataDir, &p); err != nil {
		return err
	}
	if err := a.Launch(p, nil); err != nil {
		_ = os.Remove(p.Script)
		return err
	}
	return nil
}

func WriteTerminalScript(dataDir string, p *model.LaunchPlan) error {
	if p.Tool == "" {
		p.Tool = "codex"
	}
	if p.Tool != "codex" && p.Tool != "agy" && p.Tool != "cursor-agent" && p.Tool != "git" {
		return fmt.Errorf("不支持的终端程序")
	}
	dir := filepath.Join(dataDir, "launches")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	ext := ".sh"
	if runtime.GOOS == "windows" {
		ext = ".ps1"
	} else if runtime.GOOS == "darwin" {
		ext = ".command"
	}
	p.Script = filepath.Join(dir, model.NewID()+ext)
	tool := p.Tool
	if tool == "cursor-agent" {
		if resolved, _ := cursor.ResolveBinary(); resolved != "" {
			tool = resolved
		}
	}
	p.Command = platform.DisplayCommand(tool, p.Args, runtime.GOOS == "windows")
	script := "#!/usr/bin/env bash\nexport PATH=\"$HOME/.local/bin:$PATH\"\n"
	if dir := platform.CodexInstallDir(); p.Tool == "codex" && os.Getenv("CODEX_INSTALL_DIR") != "" && dir != "" {
		script += "export PATH=\"$PATH\":" + platform.ShellQuote(dir) + "\n"
	}
	script += "cd -- " + platform.ShellQuote(p.Cwd) + " || exit 1\n" + p.Command + "\nexec bash -i\n"
	if runtime.GOOS == "darwin" {
		// The document is executed inside Terminal's login session, which can
		// have a different PATH from the GUI. Use the backend's resolved tools
		// consistently, and return to the user's preferred interactive shell.
		script = "#!/bin/bash\nexport PATH=" + platform.ShellQuote(platform.PathWithCodexInstallDir(os.Getenv("PATH"))) + "\n"
		if codexHome := os.Getenv("CODEX_HOME"); codexHome != "" {
			script += "export CODEX_HOME=" + platform.ShellQuote(codexHome) + "\n"
		}
		script += "cd -- " + platform.ShellQuote(p.Cwd) + " || exit 1\n" + p.Command + "\nexec \"${SHELL:-/bin/zsh}\" -i\n"
	}
	if runtime.GOOS == "windows" {
		script = "\ufeff$ErrorActionPreference = 'Stop'\r\nSet-Location -LiteralPath " + platform.PowershellQuote(p.Cwd) + "\r\n$env:GIT_TERMINAL_PROMPT = '1'\r\n"
		if dir := platform.CodexInstallDir(); p.Tool == "codex" && dir != "" {
			script += "$env:Path += " + platform.PowershellQuote(string(os.PathListSeparator)+dir) + "\r\n"
		}
		script += p.Command + "\r\nWrite-Host '操作结束，可继续在当前项目目录工作。'\r\n"
	}
	return os.WriteFile(p.Script, []byte(script), 0700)
}
