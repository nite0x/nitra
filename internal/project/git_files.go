package project

import (
	"context"
	"strings"

	"github.com/nite0x/nitra/internal/execution"
	"github.com/nite0x/nitra/internal/model"
)

// The panel selects whole files. Never include unrelated staged paths or
// silently replace a partial index entry with its working copy.
func (a *Service) changeGitFiles(ctx context.Context, p model.Project, in GitAction) (map[string]any, error) {
	if in.Path == "" || len(in.Files) == 0 || (in.Action == "commit" && strings.TrimSpace(in.Message) == "") {
		return nil, gitIssue(gitInvalid, "请选择文件并填写提交说明")
	}
	t, err := selectedWorktree(ctx, p, in.Path)
	if err != nil {
		return nil, gitIssue(gitConflict, err.Error())
	}
	if a.ReserveWorktree != nil {
		release, e := a.ReserveWorktree(ctx, t.Path)
		if e != nil {
			return nil, gitIssue(gitConflict, e.Error())
		}
		defer release()
		t, err = selectedWorktree(ctx, p, t.Path)
	}
	if err != nil || t.Head != in.ExpectedHead || t.Branch != in.ExpectedBranch || t.Operation != "" || len(t.Conflicts) > 0 {
		return nil, gitIssue(gitConflict, "工作目录状态已变化或存在未完成的操作，请刷新")
	}
	files, err := ReadDirectoryChanges(ctx, t.Path)
	if err != nil {
		return nil, err
	}
	available := make(map[string]ChangedFile, len(files))
	for _, f := range files {
		available[f.Path] = f
	}
	var paths, untracked []string
	for _, path := range in.Files {
		f, ok := available[path]
		if !ok || strings.HasSuffix(path, "/") {
			return nil, gitIssue(gitConflict, "文件列表已变化，请刷新")
		}
		delete(available, path)
		if in.Action == "commit" && !f.Untracked && f.Index != " " && f.Working != " " {
			return nil, gitIssue(gitConflict, "所选文件同时含暂存和未暂存修改，请先暂存或取消暂存")
		}
		if f.Untracked {
			untracked = append(untracked, path)
		}
		if f.Index == "R" && in.Action != "stage" {
			paths = append(paths, f.Previous)
		}
		paths = append(paths, path)
	}
	run := func(args, files []string) (string, error) {
		return execution.GitOperation(ctx, t.Path, append(append([]string{"--literal-pathspecs"}, args...), files...)...)
	}
	var output string
	switch in.Action {
	case "stage":
		output, err = run([]string{"add", "--"}, paths)
	case "unstage":
		output, err = run([]string{"reset", "-q", "--"}, paths)
	case "commit":
		if len(untracked) > 0 {
			if _, err = run([]string{"add", "--intent-to-add", "--"}, untracked); err != nil {
				return nil, err
			}
		}
		output, err = run([]string{"commit", "--only", "-m", in.Message, "--"}, paths)
	}
	return gitCommandResult("Git 操作已完成", output, err)
}
