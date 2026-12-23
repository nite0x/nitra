import {useEffect, useState} from "react"
import type {GitOverview, Worktree} from "@/entities/projects/model"
import type {ChangedFile} from "@/features/files/model/changes"
import {FileContent, type BrowserRequest} from "@/features/files/ui/browser"
import {uiText} from "@/shared/i18n"
import {Button} from "@/shared/ui/primitives/button"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"

type Props = {
  overview: GitOverview
  tree: Worktree
  environment: string
  request: BrowserRequest
  busy: boolean
  run: (body: Record<string, unknown>, title: string) => Promise<unknown>
}

export function GitSelection({overview, tree, environment, request, busy, run}: Props) {
  const [files, setFiles] = useState<ChangedFile[]>([])
  const [selected, select] = useState<string[]>([])
  const [message, edit] = useState("")
  const [error, fail] = useState("")
  const [loaded, ready] = useState(false)
  const endpoint = `/api/projects/${encodeURIComponent(overview.project.id)}/changes?${new URLSearchParams({path: tree.path})}`
  useEffect(() => {
    const abort = new AbortController()
    ready(false)
    fail("")
    void request<{files: ChangedFile[]; head: string; branch: string}>(endpoint, {
      environment,
      signal: abort.signal,
    })
      .then((data) => {
        if (abort.signal.aborted) return
        if (data.head !== tree.head || data.branch !== tree.branch) throw new Error(uiText("请刷新状态"))
        setFiles(data.files)
        select((paths) => paths.filter((path) => data.files.some((file) => file.path === path)))
        ready(true)
      })
      .catch((e) => {
        if (!abort.signal.aborted) fail(String(e))
      })
    return () => abort.abort()
  }, [endpoint, environment, request, tree])
  const chosen = new Set(selected)
  const change = async (action: string, title: string) => {
    if (
      action === "commit" &&
      !window.confirm(uiText("提交所选文件到 {0}？\n{1}", tree.branch || tree.path, tree.path))
    )
      return
    const result = await run(
      {action, path: tree.path, files: selected, message, expected_head: tree.head},
      title,
    )
    if (result && action === "commit") edit("")
  }
  return (
    <section className="git-section" id="git-commit">
      <h3>{uiText("分批提交")}</h3>
      {error ? (
        <p role="alert">{error}</p>
      ) : !loaded ? (
        <p>{uiText("正在读取改动文件…")}</p>
      ) : !files.length ? (
        <p>{uiText("工作目录干净")}</p>
      ) : (
        <fieldset disabled={busy || !!tree.operation} className="grid min-w-0 gap-2">
          <label>
            <input
              type="checkbox"
              checked={selected.length === files.length}
              onChange={(e) => select(e.target.checked ? files.map((f) => f.path) : [])}
            />{" "}
            {uiText("全选")} · {selected.length}/{files.length}
          </label>
          <div className="max-h-48 overflow-auto">
            {files.map((file) => (
              <label key={file.path} className="flex items-baseline gap-2 py-1 break-all">
                <input
                  type="checkbox"
                  checked={chosen.has(file.path)}
                  onChange={(e) =>
                    select(
                      e.target.checked ? [...selected, file.path] : selected.filter((p) => p !== file.path),
                    )
                  }
                />
                <code className="whitespace-pre">
                  {file.index}
                  {file.working}
                </code>
                {file.previous && file.previous + " → "}
                {file.path}
              </label>
            ))}
          </div>
          <div className="git-inline">
            <Button
              variant="outline"
              disabled={!selected.length}
              onClick={() => change("stage", uiText("暂存"))}
            >
              {uiText("暂存")}
            </Button>
            <Button
              variant="outline"
              disabled={!selected.length}
              onClick={() => change("unstage", uiText("取消暂存"))}
            >
              {uiText("取消暂存")}
            </Button>
            <Button
              variant="ghost"
              disabled={!selected.length}
              onClick={() =>
                edit(uiText("更新 {0}", selected.slice(0, 3).join(", ")) + (selected.length > 3 ? " …" : ""))
              }
            >
              {uiText("生成提交说明")}
            </Button>
          </div>
          <textarea
            className="rounded-md border p-2"
            value={message}
            onChange={(e) => edit(e.target.value)}
            placeholder={uiText("提交说明")}
            aria-label={uiText("提交说明")}
          />
          <Button
            disabled={!selected.length || !message.trim()}
            onClick={() => change("commit", uiText("提交所选文件"))}
          >
            {uiText("提交所选文件")} ({selected.length})
          </Button>
        </fieldset>
      )}
    </section>
  )
}

export function BranchComparison({overview, tree, environment, request}: Props) {
  const current = overview.branches.find((b) => b.worktrees.includes(tree.path))?.ref
  const [base, left] = useState(overview.branches.find((b) => b.ref !== current)?.ref || "")
  const [target, right] = useState(current || "")
  const [result, setResult] = useState<{log: string; text: string; truncated: boolean}>()
  const [error, fail] = useState("")
  const [open, toggle] = useState(false)
  useEffect(() => {
    setResult(undefined)
    fail("")
    if (!open || !base || !target || base === target) return
    const abort = new AbortController()
    const params = new URLSearchParams({path: tree.path, base, target})
    void request<NonNullable<typeof result>>(
      `/api/projects/${encodeURIComponent(overview.project.id)}/changes?${params}`,
      {environment, signal: abort.signal},
    )
      .then((data) => {
        if (!abort.signal.aborted) setResult(data)
      })
      .catch((e) => {
        if (!abort.signal.aborted) fail(String(e))
      })
    return () => abort.abort()
  }, [base, target, open, environment, overview.project.id, tree.path, request])
  const options = overview.branches.map((b) => (
    <Option key={b.ref} value={b.ref}>
      {b.name}
    </Option>
  ))
  return (
    <details className="git-section" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>{uiText("比较分支")}</summary>
      <div className="git-inline">
        <NativeSelect aria-label={uiText("基准分支")} value={base} onChange={(e) => left(e.target.value)}>
          {options}
        </NativeSelect>
        <Button
          variant="outline"
          aria-label={uiText("交换分支")}
          onClick={() => {
            left(target)
            right(base)
          }}
        >
          ⇄
        </Button>
        <NativeSelect aria-label={uiText("目标分支")} value={target} onChange={(e) => right(e.target.value)}>
          {options}
        </NativeSelect>
      </div>
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <p>{uiText("左侧与右侧独有提交（最多 40 条）")}</p>
          <pre className="whitespace-pre-wrap break-all">{result.log}</pre>
          {result.truncated && (
            <p>{uiText("差异超过 256 KiB，已显示部分纯文本；请在 IDE 中查看完整内容。")}</p>
          )}
          <FileContent
            id="branchPatch"
            split={false}
            preview={{...result, format: "patch", name: uiText("比较分支")}}
          />
        </>
      )}
    </details>
  )
}
