import {Check, CircleAlert, Folder, GitBranch, LoaderCircle, MessageSquare, MoreHorizontal, Pin, TriangleAlert} from "lucide-react"
import type {Session} from "@/entities/conversations/catalog"
import type {Worktree} from "@/entities/projects/model"
import {uiLocale, uiText} from "@/shared/i18n"
import {Action, IconButton} from "@/shared/ui/actions/button"
import {Button} from "@/shared/ui/primitives/button"
import {directoryBranch, directoryUsable} from "./working-directories"

export type DirectoryItem = {tree: Worktree; primary: boolean; name: string; related: Session[]}

export function directoryState(tree: Worktree) {
  if (tree.missing || tree.prunable) return uiText("目录丢失")
  if (tree.error) return uiText("读取失败")
  if (tree.bare) return uiText("裸仓库")
  return directoryUsable(tree) ? tree.operation : "…"
}

export function branchTitle(tree: Worktree) {
  return tree.detached ? `detached HEAD ${tree.head ?? ""}` : directoryBranch(tree)
}

export function BranchName({tree}: {tree: Worktree}) {
  return <><GitBranch aria-hidden="true" />
    <span>{tree.detached ? <><span className="matrix-muted">Detached</span> {tree.head?.slice(0, 7)}</> : directoryBranch(tree)}</span>
  </>
}

function sync(tree: Worktree) {
  if (!directoryUsable(tree)) return {title: tree.error || directoryState(tree), text: "—"}
  if (tree.detached || !tree.upstream)
    return {title: tree.detached ? uiText("游离 HEAD") : uiText("未设置上游"), text: "—"}
  const {sync_ahead: ahead, sync_behind: behind} = tree
  if (!tree.sync_available || ahead === undefined || behind === undefined)
    return {title: uiText("上游不可用，请获取远端"), text: <CircleAlert />}
  const description = ahead || behind
    ? uiText("↑ 待推送 {0} · ↓ 待拉取 {1}{2}", ahead, behind, ahead && behind ? uiText(" · 已分歧") : "")
    : uiText("已同步")
  return {
    title: `${tree.upstream} · ${description}`,
    text: ahead || behind ? <>
      {ahead > 0 && <span className="matrix-ahead">↑{ahead}</span>}
      {behind > 0 && <span className="matrix-behind">↓{behind}</span>}
    </> : <Check />,
  }
}

function activity({tree, related}: DirectoryItem) {
  const latest = related[0]
  const time = Math.max(
    Date.parse(tree.committed_at || "") || 0,
    (latest?.updated_at || latest?.updatedAt || 0) * 1000,
  )
  if (!time) return {text: "—", title: undefined}
  const date = new Date(time)
  const now = new Date()
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const two = (n: number) => String(n).padStart(2, "0")
  const clock = `${two(date.getHours())}:${two(date.getMinutes())}`
  const day = `${two(date.getMonth() + 1)}-${two(date.getDate())}`
  const text = date.toDateString() === now.toDateString() ? clock
    : date.toDateString() === yesterday.toDateString() ? `${uiText("昨天")} ${clock}`
    : date.getFullYear() === now.getFullYear() ? `${day} ${clock}` : `${date.getFullYear()}-${day}`
  return {text, title: date.toLocaleString(uiLocale())}
}

export function changeCount(tree: Worktree) {
  if (!directoryUsable(tree)) return undefined
  return tree.conflicts?.length ? Math.max(tree.conflicts.length, tree.dirty ?? 0) : tree.dirty
}

export function DirectoryChanges({project, tree, toolbar}: {project: string; tree: Worktree; toolbar?: boolean}) {
  const count = changeCount(tree)
  const conflicts = tree.conflicts?.length
  if (!count && toolbar) return null
  const target = {id: project, "data-path": tree.path}
  if (count === undefined) {
    const error = tree.error || (tree.bare || tree.missing || tree.prunable ? directoryState(tree) : undefined)
    const title = error || uiText("加载中…")
    return <Action action="directory-changes" {...target} variant="ghost" disabled title={title} aria-label={title}>
      {error ? <CircleAlert className="text-destructive" /> : <LoaderCircle className="motion-safe:animate-spin" />}
    </Action>
  }
  if (count === 0) return <Action action="project-directory-select" variant="ghost" tabIndex={-1} {...target} title={uiText("干净")}>—</Action>
  const title = conflicts ? uiText("{0} 个冲突", conflicts) : uiText("{0} 项改动", count)
  return <Action action="directory-changes" variant="ghost" {...target} data-dirty data-conflict={!!conflicts} title={title} aria-label={title}>
    {conflicts ? <><TriangleAlert /> {conflicts}</> : toolbar ? <span>{title}</span> : count}
  </Action>
}

export function DirectoryRow({item, project, selected, count, open, menu}: {
  item: DirectoryItem
  project: string
  selected: boolean
  count: number | string
  open: (item: DirectoryItem, button: HTMLElement) => void
  menu: (item: DirectoryItem, x: number, y: number) => void
}) {
  const {tree, primary, name} = item
  const target = {id: project, "data-path": tree.path}
  const select = {...target, action: "project-directory-select", variant: "ghost" as const, tabIndex: -1}
  const status = directoryState(tree)
  const updated = activity(item)
  const upstream = sync(tree)
  const commit = [tree.head, tree.subject].filter(Boolean).join(" ")
  return (
    <div className="matrix-line" data-selected={selected} data-primary={primary}
      onContextMenuCapture={(event) => {
        event.preventDefault()
        menu(item, event.clientX, event.clientY)
      }}
    >
      <Action {...select} tabIndex={0} title={tree.path} aria-current={selected}>
        {primary ? <Pin /> : <Folder />}
        <span>{name}</span>
        {status && <small title={tree.error || status}>{status}</small>}
      </Action>
      <Action {...select} title={branchTitle(tree)}><BranchName tree={tree} /></Action>
      <DirectoryChanges project={project} tree={tree} />
      <Action {...select} title={upstream.title} aria-label={upstream.title}>{upstream.text}</Action>
      <div className="matrix-commit-cell" title={commit}>
        {tree.head && directoryUsable(tree) && (
          <Action {...target} variant="ghost" action="directory-commit" title={commit}>
            <code>{tree.head.slice(0, 7)}</code>
          </Action>
        )}
        <Action {...select} title={commit}><span>{tree.subject || "—"}</span></Action>
      </div>
      {item.related.length ? (
        <Button variant="ghost" title={uiText("关联对话")} aria-label={uiText("关联对话")}
          onClick={(e) => open(item, e.currentTarget)}>
          <MessageSquare />{count}
        </Button>
      ) : <Action {...select} title={count === 0 ? uiText("关联对话") : uiText("暂不可用")}>—</Action>}
      <Action {...select} title={updated.title}>{updated.text}</Action>
      <IconButton className="matrix-row-more" label={uiText("{0} 更多操作", name)} onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        menu(item, rect.right, rect.bottom)
      }}><MoreHorizontal /></IconButton>
    </div>
  )
}
