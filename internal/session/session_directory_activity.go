package session

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/platform"
	"github.com/nite0x/nitra/internal/project"
)

type configuredDirectory struct {
	id        string
	access    string
	updatedAt int64
}

type fileSnapshot struct {
	text        map[string]string
	changes     map[string]HistoryFileChange
	latestWrite time.Time
	files       map[string]string
	working     map[string]string
	head        string
	err         string
	git         bool
}

func (s fileSnapshot) retainedBytes() int {
	size := len(s.err) + len(s.head)
	for _, text := range s.text {
		size += len(text) + 64
	}
	for _, change := range s.changes {
		size += len(change.Patch) + 128
	}
	for _, digest := range s.working {
		size += 64 + len(digest)
	}
	for name, digest := range s.files {
		size += 64 + len(name) + len(digest)
	}
	return size
}

func (root runRoot) workingFileChanged(name string) bool {
	if !root.before.git {
		return true
	}
	before, dirty := root.before.working[name]
	after, pending := root.after.working[name]
	if dirty && pending {
		// Staging an existing edit changes the index but not its contents.
		return before != "" && after != "" && before != after
	}
	// A commit can remove pre-existing edits from status without touching
	// their contents. Only infer clean/dirty transitions on the same HEAD.
	return root.before.head == root.after.head
}

func writableRoots(plan model.LaunchPlan) []string {
	if !plan.ManagedBindings {
		return uniqueDirectories(append([]string{plan.Cwd}, plan.AdditionalDirectories...))
	}
	dirs := []string{}
	hasPrimary := false
	for _, b := range plan.Bindings {
		hasPrimary = hasPrimary || b.Role == model.SessionBindingPrimary
		if b.Access == model.SessionBindingWrite {
			dirs = append(dirs, b.Directory)
		}
	}
	if !hasPrimary && plan.Cwd != "" {
		dirs = append(dirs, plan.Cwd)
	}
	return dirs
}

// reserveDirectories keeps Git checkout mutations from racing with execution.
// Independent conversations may use the same directory concurrently.
func (a *Service) reserveDirectories(plan model.LaunchPlan) (func(), error) {
	paths := append([]string{plan.Cwd}, plan.AdditionalDirectories...)
	for _, binding := range plan.Bindings {
		paths = append(paths, binding.Directory)
	}
	release, err := a.Execution.Directories.UseDirectories(paths...)
	if err != nil {
		return nil, conversationFailure(409, "directory_changing", err.Error())
	}
	return release, nil
}

func collectDirectorySnapshot(ctx context.Context, dir string) fileSnapshot {
	snapshot := fileSnapshot{files: map[string]string{}}
	top, err := execution.Git(ctx, dir, "rev-parse", "--show-toplevel")
	if err == nil && platform.SameWorkspacePath(dir, strings.TrimSpace(top)) {
		snapshot.git = true
		snapshot.head, _ = execution.Git(ctx, dir, "rev-parse", "--verify", "HEAD")
		snapshot.working = map[string]string{}
		files, err := project.ReadDirectoryChanges(ctx, dir)
		if err != nil {
			snapshot.err = err.Error()
			return snapshot
		}
		if len(files) > 512 {
			snapshot.err = "目录中有超过 512 个待处理文件，仅监测其中一部分"
			files = files[:512]
		}
		index := map[string]string{}
		if len(files) != 0 {
			args := []string{"--literal-pathspecs", "ls-files", "--stage", "-z", "--"}
			for _, f := range files {
				args = append(args, f.Path)
			}
			raw, err := execution.Git(ctx, dir, args...)
			if err != nil {
				snapshot.err = err.Error()
				return snapshot
			}
			for _, row := range strings.Split(raw, "\x00") {
				entry, path, ok := strings.Cut(row, "\t")
				if ok {
					index[path] += entry
				}
			}
		}
		// Hash in the execution environment without storing Git objects or
		// running filters. Rewriting identical bytes must not count as an edit.
		var names []string
		remaining := int64(128 << 20)
		for _, f := range files {
			if ctx.Err() != nil {
				snapshot.err = ctx.Err().Error()
				return snapshot
			}
			signature := f.Index + f.Working + f.Previous + index[f.Path]
			snapshot.working[f.Path] = "deleted"
			if info, err := execution.Stat(ctx, platform.JoinWorkspacePath(dir, f.Path), false); err == nil {
				if info.ModTime().After(snapshot.latestWrite) {
					snapshot.latestWrite = info.ModTime()
				}
				fingerprint := fmt.Sprintf(":%o:%d", info.Mode(), info.Size())
				hashContent := info.Mode().IsRegular() && info.Size() <= remaining
				if hashContent {
					remaining -= info.Size()
					names = append(names, f.Path)
				} else {
					fingerprint += fmt.Sprintf(":%d", info.ModTime().UnixNano())
				}
				signature += fingerprint
				snapshot.working[f.Path] = fingerprint
				if info.Mode().IsRegular() && !hashContent {
					// A path may cross the hashing budget between snapshots.
					// Never compare a timestamp with a content digest.
					snapshot.working[f.Path] = ""
				}
			}
			snapshot.files[f.Path] = signature
		}

		if len(names) > 0 {
			raw, err := execution.Git(ctx, dir, append([]string{"hash-object", "--no-filters", "--"}, names...)...)
			hashes := strings.Fields(raw)
			if err != nil || len(hashes) != len(names) {
				snapshot.err = "无法核实工作区文件内容"
				return snapshot
			}
			for i, name := range names {
				snapshot.files[name] += ":" + hashes[i]
				snapshot.working[name] += ":" + hashes[i]
			}
		}
		return snapshot
	}
	if execution.RemoteClient(ctx) != nil {
		snapshot.err = "远程非 Git 目录仅显示 Agent 原生事件"
		return snapshot
	}
	count := 0
	err = filepath.WalkDir(dir, func(path string, entry os.DirEntry, err error) error {
		if err != nil || ctx.Err() != nil {
			if err == nil {
				err = ctx.Err()
			}
			return err
		}
		if entry.IsDir() {
			if path != dir && (entry.Name() == ".git" || entry.Name() == "node_modules") {
				return filepath.SkipDir
			}
			return nil
		}
		count++
		if count > 4000 {
			return fmt.Errorf("非 Git 目录已达到监测上限（4000 个文件）")
		}
		if !entry.Type().IsRegular() {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		value := fmt.Sprintf("%d:%d", info.Size(), info.ModTime().UnixNano())
		if info.Size() < 64<<10 {
			file, err := os.Open(path)
			if err == nil {
				digest := sha256.New()
				_, err = io.Copy(digest, io.LimitReader(file, 64<<10))
				_ = file.Close()
				if err == nil {
					value = fmt.Sprintf(":%o:%x", info.Mode().Perm(), digest.Sum(nil))
				}
			}
		}
		snapshot.files[filepath.ToSlash(rel)] = value
		return nil
	})
	if err != nil {
		snapshot.err = err.Error()
	}
	return snapshot
}

func (a *Service) capturePlanDirectories(ctx context.Context, run *ChatRun, plan model.LaunchPlan) {
	bindings := plan.Bindings
	if len(bindings) == 0 && plan.Cwd != "" && !plan.ManagedBindings {
		bindings = []model.SessionProjectBinding{{Directory: plan.Cwd}}
	}
	inspect, cancel := context.WithTimeout(ctx, 5*time.Second)
	a.captureRunDirectories(inspect, run, bindings)
	cancel()
	run.mu.Lock()
	run.configured = map[string]configuredDirectory{}
	for _, b := range bindings {
		run.configured[b.Directory] = configuredDirectory{id: b.ID, access: b.Access, updatedAt: b.UpdatedAt}
	}
	run.mu.Unlock()
}

// Register the barrier before processing provider events. A completed turn
// can reach subscribers before its final directory scan has finished.
func (a *Service) directoryFinalizer(run *ChatRun) func() {
	done := make(chan struct{})
	run.mu.Lock()
	run.monitor.finalizing = done
	run.mu.Unlock()
	return func() {
		defer close(done)
		a.freezeRunDirectories(run)
	}
}

func (a *Service) captureRunDirectories(ctx context.Context, run *ChatRun, bindings []model.SessionProjectBinding) {
	ctx = execution.WithClient(ctx, a.Execution.Remote)
	baseline := map[string]fileSnapshot{}
	for _, binding := range bindings {
		baseline[binding.Directory] = captureTurnBaseline(ctx, binding.Directory)
	}
	run.mu.Lock()
	run.baseline = baseline
	run.mu.Unlock()
}

func (a *Service) freezeRunDirectories(run *ChatRun) {
	run.mu.Lock()
	paths := make([]string, 0, len(run.baseline))
	for dir := range run.baseline {
		paths = append(paths, dir)
	}
	run.mu.Unlock()
	if len(paths) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(execution.WithClient(context.Background(), a.Execution.Remote), 2*time.Second)
	defer cancel()
	final := map[string]fileSnapshot{}
	for _, dir := range paths {
		final[dir] = collectDirectorySnapshot(ctx, dir)
	}
	run.mu.Lock()
	roots := run.runRootsLocked(run.cwd)
	hasCommands := false
	for _, entry := range run.state.Entries {
		if entry.Kind == "command" {
			hasCommands = true
			break
		}
	}
	run.mu.Unlock()
	if hasCommands {
		diffCtx, stop := context.WithTimeout(execution.WithClient(context.Background(), a.Execution.Remote), 5*time.Second)
		defer stop()
		freezeTurnDiffs(diffCtx, roots, final)
	}
	run.mu.Lock()
	for dir, before := range run.baseline {
		before.text = nil
		run.baseline[dir] = before
	}
	run.finalSnapshots = final
	run.mu.Unlock()
}

func changedSince(before, after fileSnapshot) []string {
	files := []string{}
	for path, value := range after.files {
		if original, ok := before.files[path]; !ok || original != value {
			files = append(files, path)
		}
	}
	for path := range before.files {
		if _, ok := after.files[path]; !ok {
			files = append(files, path)
		}
	}
	sort.Strings(files)
	return files
}

func (a *Service) decorateBindingRuntime(ctx context.Context, record model.Session, v *bindingView) {
	provider := model.NormalizeProvider(record.Provider)
	if model.IsACPProvider(provider) || model.IsPiProvider(provider) {
		v.Status = "unsupported"
		v.Warning = model.ProviderName(provider) + " 无法强制独立目录权限。请使用 Codex 执行多目录操作。"
	}
	run := a.ChatFor(record.ID)
	if run == nil {
		return
	}
	run.mu.Lock()
	state := run.state
	entries := append([]HistoryEntry(nil), state.Entries...)
	configured := run.configured[v.Directory]
	configError := run.directoryError
	baseline, baselineOK := run.baseline[v.Directory]
	after, final := run.finalSnapshots[v.Directory]
	starting := state.Busy && state.Status == "starting"
	configuring := false
	if starting {
		for _, dir := range run.directoryRoots {
			configuring = configuring || platform.SameWorkspacePath(dir, v.Directory)
		}
	}
	if state.Busy {
		for _, grant := range run.pendingDirectoryGrants {
			configuring = configuring || grant.ID == v.ID
		}
	}
	run.mu.Unlock()
	if configured.id == v.ID && configured.access == v.Access && configured.updatedAt == v.UpdatedAt {
		v.Status = "ready"
	} else if configError != "" && provider == model.ProviderCodex {
		v.Status, v.Error = "error", configError
	} else if configuring && provider == model.ProviderCodex {
		v.Status = "configuring"
	}
	if baselineOK && (state.Busy || final) {
		if !final {
			after = collectDirectorySnapshot(ctx, v.Directory)
		}
		if baseline.err != "" || after.err != "" {
			v.Warning = strings.TrimSpace(strings.Join([]string{v.Warning, baseline.err, after.err}, " "))
		} else {
			v.Observed = changedSince(baseline, after)
		}
	}
	attributed := map[string]bool{}
	for _, e := range entries {
		if e.Cwd != "" && (platform.SameWorkspacePath(v.Directory, e.Cwd) || platform.Within(v.Directory, e.Cwd)) {
			v.Activities = append(v.Activities, safeExecutionEntry(e))
		}
		if e.Kind != "change" || e.Status != "completed" {
			continue
		}
		for _, f := range e.FileChanges {
			if path := f.Path; platform.AbsoluteWorkspacePath(path) && platform.Within(v.Directory, path) {
				attributed[path] = true
			}
		}
	}
	for path := range attributed {
		v.Attributed = append(v.Attributed, path)
	}
	sort.Strings(v.Attributed)
}
