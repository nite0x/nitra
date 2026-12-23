import {useEffect, useLayoutEffect, useRef, useState, type ReactNode} from "react"
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Copy,
  Folder,
  Pin,
  GitBranch,
  GitPullRequest,
  Maximize2,
  MessageSquare,
  Plus,
} from "lucide-react"
import {uiLocale, uiText} from "@/shared/i18n"
import {setupSplitResize} from "@/shared/lib/split-resize"
import {Action, IconButton} from "@/shared/ui/actions/button"
import {Button} from "@/shared/ui/primitives/button"
import {Input} from "@/shared/ui/primitives/input"
import {ResourceIcon} from "@/shared/ui/resource-icons"
import {ResourceSwitcherTrigger} from "@/shared/ui/list-controls"
import type {Project, Worktree} from "@/entities/projects/model"
import type {ProjectOpenTool} from "@/entities/projects/presentation"
import type {Session} from "@/entities/conversations/catalog"
import {ConversationList} from "@/features/conversations/list/browser"
import {
  DirectoryMenu,
  directoryBranch,
  directoryUsable,
  ProjectConversationFeedback,
  type ProjectConversations,
} from "./working-directories"

type Item = {tree: Worktree; primary: boolean; name: string; related: Session[]}
const preference = "workhub:project-table:v1"
function layout() {
  try {
    const saved = JSON.parse(localStorage.getItem(preference) || "{}")
    return {
      height: Number.isFinite(saved.height) ? Math.max(56, saved.height) : 176,
      folded: saved.folded === true,
    }
  } catch {
    return {height: 176, folded: false}
  }
}
function sync(tree: Worktree) {
  if (!directoryUsable(tree)) return "—"
  if (!tree.upstream) return uiText("未设置上游")
  return tree.sync_available ? `↑${tree.sync_ahead}  ↓${tree.sync_behind}` : uiText("暂不可用")
}
function activity({tree, related}: Item) {
  const latest = related[0]
  const time = Math.max(
    Date.parse(tree.committed_at || "") || 0,
    (latest?.updated_at || latest?.updatedAt || 0) * 1000,
  )
  return time
    ? new Date(time).toLocaleString(uiLocale(), {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "—"
}
function matches({tree, name}: Item, text: string) {
  return [name, tree.branch, tree.path].join(" ").toLowerCase().includes(text.trim().toLowerCase())
}
function state(tree: Worktree) {
  if (tree.missing || tree.prunable) return uiText("目录丢失")
  if (tree.error) return uiText("暂不可用")
  if (tree.bare) return uiText("裸仓库")
  return directoryUsable(tree) ? tree.operation : "…"
}

export function DirectoryTable({
  environment,
  project,
  items,
  selected,
  actions,
  tool,
  readOnly,
  conversations,
}: {
  environment?: string
  project: Project
  items: Item[]
  selected?: Item
  actions: ReactNode
  tool: ProjectOpenTool
  readOnly: boolean
  conversations: ProjectConversations
}) {
  const [{height, folded}, setLayout] = useState(layout)
  const [expanded, expand] = useState(false)
  const [query, search] = useState("")
  const [dirty, filter] = useState(false)
  const [sort, order] = useState(0)
  const [popupPath, show] = useState<string>()
  const popup = popupPath ? items.find((item) => item.tree.path === popupPath) : undefined
  const [term, find] = useState("")
  const pop = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null),
    panel = useRef<HTMLDivElement>(null),
    handle = useRef<HTMLDivElement>(null)
  useEffect(() => {
    try {
      localStorage.setItem(preference, JSON.stringify({height, folded}))
    } catch {}
  }, [height, folded])
  useLayoutEffect(() => {
    const container = host.current,
      table = panel.current,
      bar = handle.current
    if (!container || !table || !bar) return
    return setupSplitResize({
      handle: bar,
      container,
      panel: table,
      axis: "y",
      bounds: () => ({min: 56, max: Math.max(56, container.clientHeight - 280)}),
      resize: (value) => {
        expand(false)
        setLayout({height: value, folded: false})
      },
    })
  }, [])
  const groups =
    popupPath === ""
      ? [
          {label: uiText("置顶"), members: items.filter((item) => item.primary)},
          {
            label: uiText("活跃 Worktree"),
            members: items.filter(({primary, tree}) => !primary && !tree.missing && !tree.prunable),
          },
          {
            label: uiText("失效目录"),
            members: items.filter(({primary, tree}) => !primary && (tree.missing || tree.prunable)),
          },
        ]
      : []
  const changed = items.filter(({tree}) => directoryUsable(tree) && tree.dirty)
  const rows = (dirty ? changed : items).filter((item) => matches(item, query))
  if (sort)
    rows.sort(
      (a, b) =>
        Number(directoryUsable(b.tree)) - Number(directoryUsable(a.tree)) ||
        sort * ((b.tree.dirty ?? 0) - (a.tree.dirty ?? 0)),
    )
  const rowIndex = selected ? rows.indexOf(selected) : -1
  const size = Math.min(26 + 30 * Math.max(1, rows.length), expanded ? Infinity : height)
  useLayoutEffect(() => {
    const table = panel.current
    if (!table || folded || rowIndex < 0 || !size) return
    const reveal = () => {
      const top = rowIndex * 30
      table.scrollTop = Math.max(0, Math.min(top, Math.max(table.scrollTop, top + 56 - table.clientHeight)))
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(table)
    return () => observer.disconnect()
  }, [folded, rowIndex, size])
  const open = (item: "directories" | Item, button: HTMLElement) => {
    const el = pop.current
    if (!el) return
    show(item === "directories" ? "" : item.tree.path)
    find("")
    const rect = button.getBoundingClientRect()
    el.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 368)) + "px"
    const above = rect.bottom > window.innerHeight / 2
    el.style.top = above ? "auto" : rect.bottom + 4 + "px"
    el.style.bottom = above ? window.innerHeight - rect.top + 4 + "px" : "auto"
    el.showPopover()
    el.querySelector("input")?.focus()
  }
  const count = (item: Item) =>
    !item.related.length && (conversations.error || conversations.loading) ? "—" : item.related.length
  const target = (tree: Worktree) => ({id: project.id, "data-path": tree.path})
  const changes = (tree: Worktree, footer = false) => (
    <Action
      variant="ghost"
      action="directory-changes"
      {...target(tree)}
      disabled={!directoryUsable(tree)}
      data-dirty={!!tree.dirty}
    >
      {directoryUsable(tree)
        ? tree.dirty
          ? footer
            ? uiText("{0} 项改动", tree.dirty)
            : tree.dirty
          : uiText("干净")
        : "—"}
    </Action>
  )
  const commit = (tree: Worktree, full = false) => (
    <Action
      variant="ghost"
      className="justify-start"
      action="directory-commit"
      {...target(tree)}
      disabled={!tree.head || !directoryUsable(tree)}
      title={[tree.head, tree.subject].join(" ")}
    >
      <code>{tree.head?.slice(0, 7) || "—"}</code>
      {full && <span>{tree.subject}</span>}
    </Action>
  )
  const tree = selected?.tree
  const usable = directoryUsable(tree) && !project.error
  const restore = () => setLayout({height, folded: false})
  return (
    <div
      ref={host}
      className="resource-detail-content project-detail-content project-matrix"
      data-project-id={project.id}
    >
      <header className="project-detail-heading desktop-pane-header">
        <div className="project-detail-identity">
          <a href="#/projects" data-action="project-list" aria-label={uiText("返回项目列表")}>
            <ArrowLeft />
          </a>
          <ResourceIcon
            kind="project"
            id={project.id}
            name={project.name}
            environment={environment}
            size={24}
            editable
          />
          <h2 title={project.name}>{project.name}</h2>
          <ResourceSwitcherTrigger kind="project" />
        </div>
        <Button variant="ghost" aria-expanded={!folded} onClick={() => setLayout({height, folded: !folded})}>
          {folded ? <ChevronRight /> : <ChevronDown />}
          <span>{uiText("工作目录")}</span>
          {items.length || "—"}
        </Button>
        <Button
          variant="ghost"
          aria-pressed={dirty}
          onClick={() => {
            filter(!dirty)
            restore()
          }}
        >
          {uiText("有变更")}{" "}
          {items.some(({tree}) => !directoryUsable(tree) && !tree.missing && !tree.prunable)
            ? "—"
            : changed.length}
        </Button>
        <Input
          type="search"
          className="ml-auto"
          value={query}
          aria-label={uiText("搜索工作目录")}
          placeholder={uiText("目录、分支或路径")}
          onChange={(e) => {
            search(e.target.value)
            restore()
          }}
        />
        {actions}
        <IconButton
          label={expanded ? uiText("还原") : uiText("展开")}
          onClick={() => {
            expand(!expanded)
            restore()
          }}
        >
          <ChevronsUpDown />
        </IconButton>
      </header>
      <div ref={panel} className="directory-table" hidden={folded} style={{height: size}}>
        <div className="matrix-line matrix-heading">
          <span>{uiText("工作目录")}</span>
          <span>{uiText("分支")}</span>
          <Button variant="ghost" onClick={() => order(sort === 1 ? -1 : 1)}>
            {uiText("变更")}
            {sort === 1 ? "↓" : sort ? "↑" : ""}
          </Button>
          <span title={uiText("同步")}>↑ ↓ {uiText("同步")}</span>
          <span>{uiText("最近提交")}</span>
          <span title={uiText("对话")}>{uiText("对话")}</span>
          <span>{uiText("最近活动")}</span>
        </div>
        {rows.map((item) => {
          const {tree: t, name} = item
          const branch = directoryBranch(t)
          const updated = activity(item)
          return (
            <div
              key={t.path}
              className="matrix-line"
              data-selected={item === selected}
              title={t.error || t.path}
            >
              <Action
                variant="ghost"
                className="justify-start"
                action="project-directory-select"
                {...target(t)}
                aria-current={item === selected}
              >
                {item.primary ? <Pin /> : <Folder />}
                <span>{name}</span>
                {state(t) && <small>{state(t)}</small>}
              </Action>
              <Action
                variant="ghost"
                className="justify-start"
                action="project-directory-select"
                {...target(t)}
                title={branch}
              >
                <span>{branch}</span>
              </Action>
              {changes(t)}
              <Action
                variant="ghost"
                className="justify-start"
                action="project-directory-select"
                {...target(t)}
                title={t.upstream || sync(t)}
              >
                {sync(t)}
              </Action>
              {commit(t, true)}
              <Button
                variant="ghost"
                aria-label={uiText("关联对话")}
                onClick={(e) => open(item, e.currentTarget)}
              >
                <MessageSquare />
                {count(item)}
              </Button>
              <Action
                variant="ghost"
                className="justify-end"
                action="project-directory-select"
                {...target(t)}
                title={updated}
              >
                {updated}
              </Action>
            </div>
          )
        })}
        {!rows.length && <p className="quiet">{uiText("没有匹配的工作目录")}</p>}
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: Focusable window splitter with keyboard resizing. */}
      <div
        hidden={folded}
        aria-valuenow={size}
        ref={handle}
        className="matrix-resize"
        role="separator"
        tabIndex={0}
        aria-label={uiText("工作目录")}
        aria-orientation="horizontal"
        onDoubleClick={() => {
          expand(false)
          setLayout({height: 176, folded: false})
        }}
      />
      <div id="projectDetailWorkspace" className="project-detail-workspace">
        {selected && tree && (
          <div className="matrix-tools" data-directory-path={tree.path}>
            <Button variant="ghost" title={tree.path} onClick={(e) => open("directories", e.currentTarget)}>
              <Folder />
              <span>{selected.name}</span>
              <ChevronDown />
            </Button>
            <Action
              variant="ghost"
              action="git-open"
              data-git-section="branches"
              {...target(tree)}
              disabled={!usable}
              title={directoryBranch(tree)}
            >
              <GitBranch />
              <span>{directoryBranch(tree)}</span>
              <ChevronDown />
            </Action>
            <Action
              variant="ghost"
              action="copy-path"
              data-path={tree.path}
              title={tree.path}
              aria-label={uiText("复制目录路径 {0}", tree.path)}
            >
              <Copy />
            </Action>
            <Action
              variant="outline"
              action="git-open"
              {...target(tree)}
              disabled={!usable}
              aria-label={uiText("Git 操作")}
            >
              <GitPullRequest />
              <span>{uiText("Git 操作")}</span>
            </Action>
            <Button
              variant="ghost"
              title={uiText("关联对话")}
              onClick={(e) => open(selected, e.currentTarget)}
            >
              <MessageSquare />
              <span>{uiText("关联对话")}</span> {count(selected)}
            </Button>
            <Action
              variant="default"
              action="project-conversation-new"
              {...target(tree)}
              disabled={!usable || readOnly}
              aria-label={uiText("在此目录新建对话")}
            >
              <Plus />
              <span>{uiText("新建对话")}</span>
            </Action>
            <DirectoryMenu tree={tree} primary={selected.primary} project={project.id} tool={tool} />
          </div>
        )}
        {!usable && (
          <div className="project-detail-empty">
            {project.error ||
              tree?.error ||
              (tree
                ? state(tree)
                : project.refreshing
                  ? uiText("正在发现工作目录…")
                  : items.length
                    ? uiText("此工作目录已不存在或不再属于该项目。")
                    : uiText("尚未发现工作目录，请检查项目路径后重新扫描。"))}
            <Action action="project-refresh" id={project.id}>
              {uiText("重新检查")}
            </Action>
          </div>
        )}
        <aside
          id="projectFilesPane"
          className="project-files-pane"
          hidden={!usable}
          aria-label={uiText("文件与改动")}
        >
          <div id="projectFilesMount" />
          {tree && (
            <footer className="matrix-status">
              <GitBranch />
              <span title={tree.path}>{directoryBranch(tree)}</span>
              <Action variant="ghost" action="git-open" {...target(tree)} title={tree.upstream || sync(tree)}>
                {sync(tree)}
              </Action>
              {changes(tree, true)}
              {commit(tree)}
              <Action
                action="project-directory-files-expand"
                variant="ghost"
                title={uiText("全屏查看文件")}
                aria-label={uiText("全屏查看文件")}
              >
                <Maximize2 />
              </Action>
            </footer>
          )}
        </aside>
      </div>
      <div
        ref={pop}
        popover="auto"
        className="matrix-popup"
        onToggle={(event) => {
          if (event.newState === "closed") show(undefined)
        }}
      >
        <Input
          type="search"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault()
              pop.current?.hidePopover()
            }
          }}
          aria-label={uiText("搜索")}
          placeholder={!popup ? uiText("搜索工作目录") : uiText("关联对话")}
          value={term}
          onChange={(e) => find(e.target.value)}
        />
        {popupPath === undefined ? null : !popup ? (
          <>
            {groups.map(({label, members}) => {
              const found = members.filter((item) => matches(item, term))
              return found.length ? (
                <section key={label}>
                  <strong>
                    {label} · {found.length}
                  </strong>
                  {found.map((item) => (
                    <Action
                      variant="ghost"
                      key={item.tree.path}
                      className="justify-start"
                      action="project-directory-select"
                      {...target(item.tree)}
                      title={item.tree.path}
                      onClick={() => pop.current?.hidePopover()}
                    >
                      {item.name} · {directoryBranch(item.tree)} {state(item.tree)}
                    </Action>
                  ))}
                </section>
              ) : null
            })}
            {!items.some((item) => matches(item, term)) && <p>{uiText("没有匹配的工作目录")}</p>}
            <Action
              action="new-worktree"
              id={project.id}
              variant="ghost"
              disabled={!!project.error}
              onClick={() => pop.current?.hidePopover()}
            >
              <Plus />
              {uiText("新建目录")}
            </Action>
          </>
        ) : (
          <>
            <strong>
              {popup.name} · {directoryBranch(popup.tree)}
            </strong>
            <ProjectConversationFeedback project={project.id} conversations={conversations} />
            <ConversationList
              sessions={popup.related.filter((s) =>
                (s.name || "").toLowerCase().includes(term.toLowerCase()),
              )}
              showDirectory={false}
              showContext={false}
              loading={!!conversations.loading}
              error={!!conversations.error}
              canCreate={false}
              projectAction={project.id}
            />
            <Action
              action="project-conversation-new"
              variant="ghost"
              {...target(popup.tree)}
              disabled={readOnly || !directoryUsable(popup.tree)}
              onClick={() => pop.current?.hidePopover()}
            >
              <Plus />
              {uiText("新建对话")}
            </Action>
          </>
        )}
      </div>
    </div>
  )
}
