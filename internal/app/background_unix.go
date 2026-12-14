//go:build darwin || linux

package app

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const canTrackProcesses = true

// Never follow a reused PID. Only inspect the local user's processes.
func (t *backgroundTrack) observe(ctx context.Context) string {
	snapshot := processSnapshot(ctx, []backgroundTrack{*t})
	return t.verify(snapshot[t.PID])
}

// Batch identity checks across conversations rather than spawning ps per row.
func processSnapshot(ctx context.Context, tracks []backgroundTrack) map[int][]string {
	rows := map[int][]string{}
	for len(tracks) > 0 && ctx.Err() == nil {
		batch := tracks[:min(256, len(tracks))]
		tracks = tracks[len(batch):]
		ids := make([]string, 0, len(batch))
		for _, t := range batch {
			ids = append(ids, strconv.Itoa(t.PID))
		}
		cmd := exec.CommandContext(ctx, "/bin/ps", "-ww", "-p", strings.Join(ids, ","), "-o", "pid=,uid=,lstart=,stat=,comm=")
		cmd.Env = []string{"LC_ALL=C", "TZ=UTC"}
		b, _ := cmd.Output()
		for _, line := range strings.Split(string(b), "\n") {
			fields := strings.Fields(line)
			if len(fields) < 9 {
				continue
			}
			if id, err := strconv.Atoi(fields[0]); err == nil {
				rows[id] = fields[1:]
			}
		}
	}
	return rows
}

func observeTracks(ctx context.Context, tracks []backgroundTrack) {
	rows := processSnapshot(ctx, tracks)
	for i := range tracks {
		tracks[i].State = tracks[i].verify(rows[tracks[i].PID])
	}
}

func (t *backgroundTrack) verify(f []string) string {
	if len(f) == 0 && syscall.Kill(t.PID, 0) == syscall.ESRCH {
		return "exited"
	}
	if len(f) < 8 || f[0] != strconv.Itoa(os.Getuid()) {
		return "unknown"
	}
	started, err := time.Parse("Mon Jan 2 15:04:05 2006", strings.Join(f[1:6], " "))
	if err != nil {
		return "unknown"
	}
	name := strings.Join(f[7:], " ")
	if strings.HasPrefix(f[6], "Z") || t.Started != 0 && (t.Started != started.Unix() || t.executable != name) {
		return "exited"
	}
	t.Started = started.Unix()
	t.executable = name
	return "running"
}

func logKey(info os.FileInfo) string {
	st := info.Sys().(*syscall.Stat_t)
	if !info.Mode().IsRegular() || int(st.Uid) != os.Getuid() {
		return ""
	}
	return fmt.Sprintf("%d:%d", st.Dev, st.Ino)
}

// Only accept redirected stdout/stderr. No client-supplied file paths.
func (t *backgroundTrack) findLog(ctx context.Context) {
	pid := strconv.Itoa(t.PID)
	var paths []string
	if runtime.GOOS == "darwin" {
		b, err := exec.CommandContext(ctx, "/usr/sbin/lsof", "-nP", "-a", "-p", pid, "-d", "1,2", "-Fn0").Output()
		if err != nil {
			return
		}
		for _, field := range strings.Split(string(b), "\x00") {
			if strings.HasPrefix(field, "n/") {
				paths = append(paths, field[1:])
			}
		}
	} else {
		for _, fd := range []string{"1", "2"} {
			path, _ := os.Readlink("/proc/" + pid + "/fd/" + fd)
			paths = append(paths, path)
		}
	}
	for _, path := range paths {
		if !filepath.IsAbs(path) || !strings.HasSuffix(path, ".log") {
			continue
		}
		if info, err := os.Lstat(path); err == nil && logKey(info) != "" {
			t.Log = path
			t.fileKey = logKey(info)
			return
		}
	}
}

func (t backgroundTrack) tail() (string, error) {
	f, err := os.OpenFile(t.Log, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return "", err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || t.fileKey == "" || logKey(info) != t.fileKey {
		return "", errLogChanged
	}
	const limit = 32 << 10
	start := max(0, info.Size()-limit)
	b, err := io.ReadAll(io.NewSectionReader(f, start, limit))
	return string(b), err
}

func (t backgroundTrack) processDirectory(ctx context.Context) string {
	pid := strconv.Itoa(t.PID)
	if runtime.GOOS == "linux" {
		cwd, _ := os.Readlink("/proc/" + pid + "/cwd")
		return cwd
	}
	out, err := exec.CommandContext(ctx, "/usr/sbin/lsof", "-nP", "-a", "-p", pid, "-d", "cwd", "-Fn0").Output()
	if err != nil {
		return ""
	}
	for _, field := range strings.Split(string(out), "\x00") {
		if strings.HasPrefix(field, "n/") {
			return field[1:]
		}
	}
	return ""
}
