import {useEffect, useState} from "react"
import type {GitOverview, Worktree} from "@/entities/projects/model"
import {FileContent, type BrowserRequest} from "@/features/files/ui/browser"
import {uiText} from "@/shared/i18n"
import {Button} from "@/shared/ui/primitives/button"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"

type Props = {
  overview: GitOverview
  tree: Worktree
  environment: string
  request: BrowserRequest
}

export function BranchComparison({overview, tree, environment, request}: Props) {
  const current = overview.branches.find((b) => b.worktrees.includes(tree.path))?.ref
  const [base, left] = useState(overview.branches.find((b) => b.ref !== current)?.ref || "")
  const [target, right] = useState(current || "")
  const [result, setResult] = useState<{log: string; text: string; truncated: boolean}>()
  const [error, fail] = useState("")
  useEffect(() => {
    setResult(undefined)
    fail("")
    if (!base || !target || base === target) return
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
  }, [base, target, environment, overview.project.id, tree.path, request])
  const options = overview.branches.map((b) => (
    <Option key={b.ref} value={b.ref}>
      {b.name}
    </Option>
  ))
  return (
    <div className="git-section">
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
    </div>
  )
}
