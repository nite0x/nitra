import {ChevronDown, ChevronRight, ChevronsDownUp, RefreshCw, Search} from "lucide-react"
import {useEffect, useState} from "react"
import type {ChangedFile} from "@/features/files/model/changes"
import {uiText} from "@/shared/i18n"
import {FileActionsMenu} from "./file-actions-menu"
import {IconButton} from "@/shared/ui/actions/button"
import {FileTypeIcon} from "@/shared/ui/file-type-icon"
import {Button} from "@/shared/ui/primitives/button"

type ExplorerProps = {
  idPrefix: string
  changes: boolean
  count?: number
  switchView: (changes: boolean) => void
  search: () => void
  refresh: () => void
  collapse: () => void
}

export function ExplorerToolbar({idPrefix, changes, count, switchView, search, refresh, collapse}: ExplorerProps) {
  return <div className="project-explorer-toolbar">
    <div className="project-explorer-modes" id={`${idPrefix}Mode`}>
      <Button type="button" variant="ghost" size="xs" aria-pressed={!changes} onClick={() => switchView(false)}>
        {uiText("文件")}
      </Button>
      <Button type="button" variant="ghost" size="xs" aria-pressed={changes} onClick={() => switchView(true)}>
        {uiText("变更")} <span>{count ?? "…"}</span>
      </Button>
    </div>
    <div className="project-explorer-actions">
      <IconButton size="icon-sm" label={uiText("查找文件")} onClick={search}><Search /></IconButton>
      <IconButton size="icon-sm" label={uiText("刷新")} id={`${idPrefix}Refresh`} onClick={refresh}><RefreshCw /></IconButton>
      <IconButton size="icon-sm" label={uiText("全部折叠")} onClick={collapse}><ChevronsDownUp /></IconButton>
    </div>
    <FileActionsMenu label={uiText("更多操作")} className="project-explorer-more">{item => <>
      <Button {...item} onClick={search}><Search />{uiText("查找文件")}</Button>
      <Button {...item} onClick={refresh}><RefreshCw />{uiText("刷新")}</Button>
      <Button {...item} onClick={collapse}><ChevronsDownUp />{uiText("全部折叠")}</Button>
    </>}</FileActionsMenu>
  </div>
}

export function conflicted(file: ChangedFile) {
  return file.index === "U" || file.working === "U" || (file.index === file.working && /^(A|D)$/.test(file.index))
}

export function ChangeStatus({file, scope, tree}: {file: ChangedFile; scope?: string; tree?: boolean}) {
  const status = file.untracked ? "??" : scope === "index" ? file.index
    : scope === "working" && !conflicted(file) ? file.working : (file.index + file.working).trim()
  return <code aria-hidden={tree} className="shrink-0 browser-change-status" data-status={
    conflicted(file) ? "conflict" : status.includes("D") ? "deleted" : file.untracked || status.includes("A") ? "added" : "modified"
  }>{status}</code>
}

type Selection = {
  checked: Set<string>
  toggle: (path:string) => void
  disabled: boolean
}

export function ChangeRows({files, selected, mode, choose, scope, selection}: {
  selection?: Selection
  files: ChangedFile[]
  selected: string
  mode: string
  choose: (file: string, mode: string) => void
  scope?: string
}) {
  return <div className="changes-file-list">{files.length ? files.map(file => {
    const active = file.path === selected && (!scope || scope === mode)
    const label = file.previous ? `${file.previous} → ${file.path}` : file.path
    const row = <Button type="button" key={file.path} variant={active ? "secondary" : "ghost"}
      className="h-auto w-full justify-start whitespace-normal text-left break-all rounded-sm"
      data-change-file={file.path} data-change-scope={scope} title={label}
      aria-pressed={active} onClick={() => choose(file.path, scope || mode)}>
      <FileTypeIcon path={file.path} />
      <ChangeStatus file={file} scope={scope} />
      <span>{label}</span>
    </Button>
    return selection ? <div className="commit-file" key={file.path}>
      <input type="checkbox" aria-label={label} checked={selection.checked.has(file.path)}
        disabled={selection.disabled} onChange={() => selection.toggle(file.path)} />
      {row}
    </div> : row
  }) : <p className="quiet">{uiText("此区域没有改动。")}</p>}</div>
}

export function ChangeGroups({files, mode, selected, filter, choose, collapsedBy, selection}: {
  selection?: Selection
  collapsedBy?: object
  files: ChangedFile[]
  mode: string
  selected: string
  filter: string
  choose: (file: string, mode: string) => void
}) {
  const [collapsed, setCollapsed] = useState<string[]>([])
  useEffect(() => {
    if (collapsedBy) setCollapsed([uiText("冲突文件"), uiText("已暂存"), uiText("未暂存"), uiText("未跟踪")])
  }, [collapsedBy])
  if (!files.length) return <p className="quiet">{uiText("此区域没有改动。")}</p>
  const term = filter.toLowerCase()
  const visible = term ? files.filter(file => file.path.toLowerCase().includes(term)) : files
  if (!visible.length) return <p className="quiet">{uiText("没有匹配的结果")}</p>
  const tracked = visible.filter(file => !file.untracked && !conflicted(file))
  const groups = [
    {label: uiText("冲突文件"), scope: "working", entries: visible.filter(conflicted)},
    {label: uiText("已暂存"), scope: "index", entries: tracked.filter(file => file.index.trim())},
    {label: uiText("未暂存"), scope: "working", entries: tracked.filter(file => file.working.trim())},
    {label: uiText("未跟踪"), scope: "working", entries: visible.filter(file => file.untracked)},
  ]
  return groups.map(({label, scope, entries}) => {
    if (!entries.length) return null
    const open = !collapsed.includes(label)
    return <section key={label} className="project-change-group">
      <Button type="button" variant="ghost" size="xs" aria-expanded={open}
        onClick={() => setCollapsed(open ? [...collapsed, label] : collapsed.filter(item => item !== label))}>
        {open ? <ChevronDown /> : <ChevronRight />}{label} <span>{entries.length}</span>
      </Button>
      {open && <ChangeRows files={entries} {...{selected, mode, scope, choose, selection}} />}
    </section>
  })
}
