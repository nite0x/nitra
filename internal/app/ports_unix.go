//go:build darwin || linux

package app

import (
	"context"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strconv"
	"strings"
)

// Resolve listeners only for known, live process trees. Never probe a URL.
func discoverPorts(ctx context.Context, list []liveRun) {
	owners := map[int][]int{}
	for i, x := range list {
		if x.Status == "running" && x.PID > 1 {
			owners[x.PID] = append(owners[x.PID], i)
		}
	}
	if len(owners) == 0 {
		return
	}
	ps, err := exec.CommandContext(ctx, "/bin/ps", "-ax", "-o", "pid=,ppid=").Output()
	if err == nil {
		children := map[int][]int{}
		for _, line := range strings.Split(string(ps), "\n") {
			f := strings.Fields(line)
			if len(f) != 2 {
				continue
			}
			id, _ := strconv.Atoi(f[0])
			parent, _ := strconv.Atoi(f[1])
			children[parent] = append(children[parent], id)
		}
		var queue []int
		for id := range owners {
			queue = append(queue, id)
		}
		for len(queue) > 0 && len(owners) < 1024 {
			parent := queue[0]
			queue = queue[1:]
			for _, id := range children[parent] {
				if owners[id] == nil {
					owners[id] = owners[parent]
					queue = append(queue, id)
				}
			}
		}
	}
	add := func(pid, port int) {
		if port < 1 || port > 65535 {
			return
		}
		for _, i := range owners[pid] {
			if !slices.Contains(list[i].Ports, port) {
				list[i].Ports = append(list[i].Ports, port)
			}
		}
	}
	if runtime.GOOS == "linux" {
		ports := map[string]int{}
		for _, name := range []string{"/proc/net/tcp", "/proc/net/tcp6"} {
			b, _ := os.ReadFile(name)
			for _, line := range strings.Split(string(b), "\n") {
				f := strings.Fields(line)
				if len(f) < 10 || f[3] != "0A" {
					continue
				}
				_, hex, _ := strings.Cut(f[1], ":")
				p, _ := strconv.ParseInt(hex, 16, 32)
				ports["socket:["+f[9]+"]"] = int(p)
			}
		}
		for pid := range owners {
			if ctx.Err() != nil {
				return
			}
			dir := "/proc/" + strconv.Itoa(pid) + "/fd/"
			entries, _ := os.ReadDir(dir)
			for _, e := range entries {
				target, _ := os.Readlink(dir + e.Name())
				add(pid, ports[target])
			}
		}
	} else {
		var pids []string
		for id := range owners {
			pids = append(pids, strconv.Itoa(id))
		}
		data, _ := exec.CommandContext(ctx, "/usr/sbin/lsof", "-nP", "-a", "-p", strings.Join(pids, ","), "-iTCP", "-sTCP:LISTEN", "-Fpn").Output()
		pid := 0
		for _, line := range strings.Split(string(data), "\n") {
			if strings.HasPrefix(line, "p") {
				pid, _ = strconv.Atoi(line[1:])
			}
			if strings.HasPrefix(line, "n") {
				port, _ := strconv.Atoi(line[strings.LastIndex(line, ":")+1:])
				add(pid, port)
			}
		}
	}
	for i := range list {
		slices.Sort(list[i].Ports)
	}
}
