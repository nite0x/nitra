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
	latestWrite time.Time
	files       map[string]string
	err         string
	git         bool
}

func (s fileSnapshot) retainedBytes() int {
	size := len(s.err)
	for name, digest := range s.files {
		size += 64 + len(name) + len(digest)
	}
	return size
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
		for _, f := range files {
			if ctx.Err() != nil {
				snapshot.err = ctx.Err().Error()
				return snapshot
			}
			signature := f.Index + f.Working + f.Previous + index[f.Path]
			if info, err := execution.Stat(ctx, platform.JoinWorkspacePath(dir, f.Path), false); err == nil {
				if info.ModTime().After(snapshot.latestWrite) {
					snapshot.latestWrite = info.ModTime()
				}
				fingerprint := fmt.Sprintf(":%d:%d", info.Size(), info.ModTime().UnixNano())
				if info.Mode().IsRegular() && info.Size() < 64<<10 {
					if preview, err := execution.BrowseWorkspace(ctx, dir, f.Path, true); err == nil {
						// A reverted edit changes mtime without changing content.
						fingerprint = fmt.Sprintf(":%o:%d:%x", info.Mode().Perm(), info.Size(), sha256.Sum256([]byte(fmt.Sprint(preview))))
					}
				}
				signature += fingerprint
			}
			snapshot.files[f.Path] = signature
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

func (a *Service) captureRunDirectories(ctx context.Context, run *ChatRun, bindings []model.SessionProjectBinding) {
	ctx = execution.WithClient(ctx, a.Execution.Remote)
	baseline := map[string]fileSnapshot{}
	for _, binding := range bindings {
		baseline[binding.Directory] = collectDirectorySnapshot(ctx, binding.Directory)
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
