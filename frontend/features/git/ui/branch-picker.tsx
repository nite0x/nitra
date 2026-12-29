import {useEffect, useId, useRef, useState} from "react"
import {ArrowDownToLine, ArrowUpFromLine, GitCompare, Check, ChevronsDownUp, ChevronsUpDown, FolderTree, ChevronDown, ChevronLeft, ChevronRight, Folder, GitBranch, GitBranchPlus, GitCommitHorizontal, GitPullRequest, Plus, RefreshCw, Tag} from "lucide-react"
import type {GitBranch as Branch, GitOverview, Worktree} from "@/entities/projects/model"
import {uiText} from "@/shared/i18n"
import {Action, IconButton} from "@/shared/ui/actions/button"
import {Button} from "@/shared/ui/primitives/button"
import {Input} from "@/shared/ui/primitives/input"

export type LoadBranches = (id: string, path: string, signal: AbortSignal) => Promise<GitOverview>
type Props = {
  title: string
  children: React.ReactNode
  onAction?: (path: string, section?: string, ref?: string) => void
  id: string; tree: Worktree; disabled: boolean; readOnly: boolean; load: LoadBranches}

export function BranchPicker(props: Props) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  return <>
    <Button ref={trigger} data-git-section="branches" variant="ghost" disabled={props.disabled}
      title={props.title} popoverTarget={id} aria-expanded={open}>
      {props.children}<ChevronDown />
    </Button>
    <div id={id} popover="auto" className="matrix-popup branch-picker" role="dialog" aria-label={uiText("Git 分支")}
      onBeforeToggle={event => {
        if (event.newState !== "open" || !trigger.current) return
        const rect = trigger.current.getBoundingClientRect()
        const above = rect.top > window.innerHeight - rect.bottom
        Object.assign(event.currentTarget.style, {
          left: `${Math.max(6, Math.min(rect.left, window.innerWidth - 366))}px`,
          top: above ? "auto" : `${rect.bottom + 4}px`,
          bottom: above ? `${window.innerHeight - rect.top + 4}px` : "auto",
          maxHeight: `${Math.min(520, (above ? rect.top : window.innerHeight - rect.bottom) - 12)}px`,
        })
      }}
      onToggle={event => setOpen(event.newState === "open")}
      onClick={event => {
        const button = (event.target as Element).closest<HTMLButtonElement>("button[data-action]")
        if (!button || button.disabled) return
        event.currentTarget.hidePopover()
        if (props.onAction) {
          event.stopPropagation()
          const {path, gitSection, ref} = button.dataset
          props.onAction(path || props.tree.path, gitSection, ref)
        }
      }}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault()
          event.stopPropagation()
          event.currentTarget.hidePopover()
          trigger.current?.focus()
          return
        }
        if (!["ArrowDown","ArrowUp","Enter"].includes(event.key) || event.nativeEvent.isComposing) return
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("input, button:enabled"))
        const index = controls.indexOf(event.target as HTMLElement)
        if (event.key === "Enter") {
          if (index === 0) {
            event.preventDefault()
            event.stopPropagation()
            event.currentTarget.querySelector<HTMLButtonElement>(".branch-results button:enabled:not([aria-expanded])")?.click()
          }
          return
        }
        event.preventDefault()
        const step = event.key === "ArrowDown" ? 1 : -1
        controls[(index + step + controls.length) % controls.length]?.focus()
      }}>
      {open && <BranchList {...props} />}
    </div>
  </>
}

function BranchList({id, tree, readOnly, load}: Props) {
  const [overview, setOverview] = useState<GitOverview>()
  const [error, fail] = useState("")
  const [version, reload] = useState(0)
  const [grouped, setGrouped] = useState(true)
  const [expandAll, expand] = useState<boolean>()
  const [query, search] = useState("")
  const [selected, select] = useState<Branch>()
  const input = useRef<HTMLInputElement>(null)
  const path = tree.path
  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh explicitly requests a new snapshot.
  useEffect(() => {
    input.current?.focus()
    const abort = new AbortController()
    load(id, path, abort.signal).then(data => {
      if (!abort.signal.aborted) setOverview(data)
    }).catch(e => {
      if (!abort.signal.aborted) fail(String(e))
    })
    return () => abort.abort()
  }, [load, id, path, version])
  const term = query.trim().toLowerCase()
  const matches = (s: string) => s.toLowerCase().includes(term)
  const current = overview?.project.worktrees.find(t => t.path === path) || tree
  const blocked = !!current.dirty || !!current.operation
  const target = {id, "data-path": path, variant: "ghost" as const, className:"justify-start", action: "git-open"}
  const commands = [
    {label: uiText("更新项目"), icon: ArrowDownToLine, section: "sync", hint: uiText("快进拉取")},
    {label: uiText("提交"), icon: GitCommitHorizontal, section: "commit", disabled: readOnly},
    {label: uiText("推送"), icon: ArrowUpFromLine, section: "push"},
    {label: uiText("新建分支"), icon: Plus, section: "create"},
    {label: uiText("新建工作树"), icon: GitBranchPlus, section: "worktree", hint: "Worktree"},
    {label: uiText("比较分支"), icon: GitCompare, section: "compare"},
    {label: uiText("合并到当前分支"), icon: GitPullRequest, section: "merge"},
    {label: uiText("将当前分支合并到…"), icon: GitPullRequest, section: "mergeInto"},
    {label: uiText("检出标签或修订"), icon: Tag, section: "revision", disabled: blocked},
  ].filter(c => matches(`${c.label} ${c.hint || ""}`))
  const branches = (overview?.branches || []).filter(b => matches(`${b.name} ${b.upstream || ""} ${b.commit}`))
  const local = branches.filter(b => b.kind === "local")
  const remote = branches.filter(b => b.kind === "remote")
  const recent = (overview?.recent || []).flatMap(name => local.filter(b => b.name === name))
  const tags = (overview?.tags || []).filter(matches)
  const row = (b: Branch, name: string) => {
    const active = b.kind === "local" && b.name === current.branch
    const Icon = active ? Check : GitBranch
    return <Button key={b.ref} variant="ghost" size="sm" className="justify-start" title={b.name} aria-current={active || undefined}
      onClick={() => {select(b); input.current?.focus()}}>
      <Icon /><span>{name}</span><small>{b.upstream}</small><ChevronRight />
    </Button>
  }
  const folders = (items: Branch[], prefix = "", expanded = false) => {
    const groups = new Map<string, Branch[]>()
    const rows = []
    for (const b of items) {
      const name = b.name.slice(prefix.length)
      const slash = name.indexOf("/")
      if (!grouped || term || slash < 0) rows.push(row(b,name))
      else {
        const dir = name.slice(0,slash)
        if (!groups.has(dir)) groups.set(dir,[])
        groups.get(dir)?.push(b)
      }
    }
    return <>{rows}{Array.from(groups, ([dir, children]) =>
      <Group key={dir} title={dir} folder initial={expandAll ?? expanded}>{folders(children,`${prefix}${dir}/`,expanded)}</Group>)}</>
  }
  const owner = selected?.worktrees.find(p => p !== path)
  const active = selected?.kind === "local" && selected.name === current.branch
  return <>
    <div className="branch-search">
      <Input ref={input} type="search" aria-label={uiText("搜索分支和操作")} placeholder={uiText("搜索分支和操作")}
        value={query} onChange={e => {select(undefined); expand(undefined); search(e.target.value)}} />
      {!selected && !term && <>
        <IconButton size="icon-sm" label={uiText("按目录分组")} aria-pressed={grouped} onClick={() => setGrouped(!grouped)}><FolderTree /></IconButton>
        <IconButton size="icon-sm" label={expandAll === false ? uiText("全部展开") : uiText("全部折叠")} onClick={() => expand(expandAll === false)}>
          {expandAll === false ? <ChevronsUpDown /> : <ChevronsDownUp />}
        </IconButton>
      </>}
      <IconButton size="icon-sm" label={uiText("刷新状态")} onClick={() => {
        select(undefined); setOverview(undefined); fail(""); reload(n => n+1)
      }}><RefreshCw /></IconButton>
    </div>
    <div className="branch-results" key={JSON.stringify([selected?.ref,term,expandAll])}>
      {selected ? <>
        <Button variant="ghost" size="sm" className="justify-start" onClick={() => {select(undefined); input.current?.focus()}}><ChevronLeft /><span>{selected.name}</span></Button>
        {owner ? <Action {...target} action="project-directory-select" data-path={owner} title={owner}><Folder />{uiText("打开工作目录")}</Action>
          : !active && <Action {...target} data-git-section="switch" data-ref={selected.ref} disabled={blocked}><GitBranch />{uiText("切换分支")}</Action>}
        {!active && !owner && blocked && <p>{uiText("请先处理未提交修改或进行中的 Git 操作。")}</p>}
        <Action {...target} data-git-section="create" data-ref={selected.ref}><Plus />{uiText("以此创建分支")}</Action>
        {!active && <Action {...target} data-git-section="merge" data-ref={selected.ref}><GitPullRequest />{uiText("合并到当前分支")}</Action>}
        {active && <Action {...target} data-git-section="push"><ArrowUpFromLine />{uiText("推送")}</Action>}
      </> : <>
        {commands.map(({label,icon:Icon,section,disabled,hint}) =>
          <Action key={section} {...target} action={section === "worktree" ? "new-worktree" : "git-open"}
            data-git-section={section} disabled={disabled}><Icon /><span>{label}</span><small>{hint}</small></Action>)}
        {error ? <p role="alert">{error}</p> : !overview ? <p role="status">{uiText("正在读取分支与远端…")}</p> : <>
          {!term && !!recent.length && <Group title={uiText("最近")} initial={expandAll ?? true}>{folders(recent,"",true)}</Group>}
          {!!local.length && <Group title={uiText("本地")} initial={expandAll ?? (!!term || !recent.length)}>{folders(local)}</Group>}
          {!!remote.length && <Group title={uiText("远程")} initial={expandAll ?? !!term}>{folders(remote)}</Group>}
          {!!tags.length && <Group title={uiText("标签")} initial={expandAll ?? !!term}>{tags.map(tag =>
            <Action key={tag} {...target} data-git-section="revision" data-ref={`refs/tags/${tag}`} disabled={blocked}><Tag /><span>{tag}</span></Action>)}</Group>}
          {!branches.length && !tags.length && (!term || !commands.length) && <p>{uiText("没有匹配的分支，试试其他名称。")}</p>}
        </>}
      </>}
    </div>
  </>
}

function Group({title, initial, folder, children}: {title: string; initial: boolean; folder?: boolean; children: React.ReactNode}) {
  const [open, toggle] = useState(initial)
  const Icon = open ? ChevronDown : ChevronRight
  return <div className={folder ? "branch-folder" : "branch-group"}>
    <Button variant="ghost" size="sm" className="justify-start" aria-expanded={open} onClick={() => toggle(!open)}>
      <Icon />{folder && <Folder />}<span>{title}</span>
    </Button>
    {open && <div>{children}</div>}
  </div>
}
