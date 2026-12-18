package session

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"os"

	"golang.org/x/sys/unix"

	"github.com/nite0x/nitra/internal/execution"
)

const darwinZombie = 5 // SZOMB in sys/proc.h: exited, awaiting collection by parent.

func nativeTerminalConflict(id, cwd string) error {
	if id == "" {
		return nil
	}
	processes, err := unix.SysctlKinfoProcSlice("kern.proc.uid", os.Getuid())
	if err != nil {
		return fmt.Errorf("无法核实 Codex 终端占用：%w", err)
	}
	for _, process := range processes {
		if unix.ByteSliceToString(process.Proc.P_comm[:]) != "codex" || process.Proc.P_stat == darwinZombie {
			continue
		}
		pid := int(process.Proc.P_pid)
		raw, err := unix.SysctlRaw("kern.procargs2", pid)
		if errors.Is(err, unix.ESRCH) {
			continue
		}
		if err != nil {
			// macOS also returns EINVAL when a process exits after the snapshot.
			// Confirm that it is gone; EINVAL alone is not proof of an exit.
			if errors.Is(err, unix.EINVAL) && darwinProcessExited(pid) {
				continue
			}
			return fmt.Errorf("无法读取 Codex 终端参数：%w", err)
		}
		args, err := darwinProcessArgs(raw)
		if err != nil {
			return err
		}
		if len(args) > 1 && isCodexServerCommand(args[1]) {
			continue
		}
		for _, arg := range args[1:] {
			if arg == id {
				return &execution.SessionConflictError{Message: "此对话仍有 Codex 终端打开，请先退出终端中的 Codex"}
			}
		}
	}
	return nil
}

func darwinProcessExited(pid int) bool {
	processes, err := unix.SysctlKinfoProcSlice("kern.proc.pid", pid)
	return err == nil && (len(processes) == 0 || processes[0].Proc.P_stat == darwinZombie)
}

// KERN_PROCARGS2 is argc, the executable path, padding, then NUL-separated
// argv. Stop at argc so environment values never enter argument matching.
func darwinProcessArgs(raw []byte) ([]string, error) {
	invalid := fmt.Errorf("无法读取 Codex 终端参数")
	if len(raw) < 4 {
		return nil, invalid
	}
	count := int(binary.LittleEndian.Uint32(raw[:4]))
	data := raw[4:]
	end := bytes.IndexByte(data, 0)
	if count < 1 || count > len(data) || end < 0 {
		return nil, invalid
	}
	data = bytes.TrimLeft(data[end:], "\x00")
	args := make([]string, 0, count)
	for range count {
		end = bytes.IndexByte(data, 0)
		if end < 0 {
			return nil, invalid
		}
		args = append(args, string(data[:end]))
		data = data[end+1:]
	}
	return args, nil
}
