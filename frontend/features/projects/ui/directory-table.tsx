import {useEffect, useLayoutEffect, useRef, useState, type ReactNode} from "react"
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Folder,
  GitPullRequest,
  MoreHorizontal,
  MessageSquare,
  Plus,
} from "lucide-react"
import {uiText} from "@/shared/i18n"
import {setupSplitResize} from "@/shared/lib/split-resize"
import {Action, IconButton} from "@/shared/ui/actions/button"
import {Button} from "@/shared/ui/primitives/button"
import {Input} from "@/shared/ui/primitives/input"
import {ProjectIcon} from "@/shared/ui/resource-icons"
import {ResourceSwitcherTrigger} from "@/shared/ui/list-controls"
import type {Project} from "@/entities/projects/model"
import type {ProjectOpenTool} from "@/entities/projects/presentation"
import {
  BranchName, branchTitle, changeCount, DirectoryChanges, DirectoryRow, directoryState, type DirectoryItem as Item,
} from "./directory-row"
import {ConversationList} from "@/features/conversations/list/browser"
import {
  DirectoryActions,
  directoryBranch,
  directoryUsable,
  ProjectConversationFeedback,
  type ProjectConversations,
} from "./working-directories"

const rowHeight = 32
const headingHeight = 30
const minimum = rowHeight + headingHeight
const defaultHeight = headingHeight + rowHeight * 5
const preference = "workhub:project-table:v1"
function layout() {
  try {
    const saved = JSON.parse(localStorage.getItem(preference) || "{}")
    return {
      height: Number.isFinite(saved.height) ? Math.max(minimum, saved.height) : defaultHeight,
      folded: saved.folded === true,
    }
  } catch {
    return {height: defaultHeight, folded: false}
  }
}
function matches({tree, name}: Item, text: string) {
  return [name, tree.branch, tree.path].join(" ").toLowerCase().includes(text.trim().toLowerCase())
}
export function DirectoryTable({
  project,
  items,
  selected,
  actions,
  tool,
  readOnly,
  conversations,
  files,
  filesExpanded,
}: {
  files?: ReactNode
  filesExpanded?: boolean
  project: Project
  items: Item[]
  selected?: Item
  actions: ReactNode
  tool: ProjectOpenTool
  readOnly: boolean
  conversations: ProjectConversations
}) {
  const [{height, folded}, setLayout] = useState(layout)
  const [menu, setMenu] = useState<{path: string; x: number; y: number}>()
  const menuItem = menu && items.find((item) => item.tree.path === menu.path)
  const menuRef = useRef<HTMLDivElement>(null)
  const openMenu = (item: Item, x: number, y: number) => setMenu({path: item.tree.path, x, y})
  useLayoutEffect(() => {
    const node = menuRef.current
    if (!menu || !node) return
    node.showPopover()
    node.style.left = `${Math.max(6, Math.min(menu.x, window.innerWidth - node.offsetWidth - 6))}px`
    node.style.top = `${Math.max(6, Math.min(menu.y, window.innerHeight - node.offsetHeight - 6))}px`
    node.querySelector("button")?.focus()
  }, [menu])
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
      bounds: () => table.hidden ? null : {
        min: minimum,
        max: Math.max(minimum, Math.min(headingHeight + (table.children.length - 1) * rowHeight, container.clientHeight - 280)),
      },
      resize: (value) => {
        table.style.height = `${value}px`
      },
      commit: () => setLayout({height: table.offsetHeight, folded: false}),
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
  const changed = items.filter(({tree}) => changeCount(tree))
  const rows = (dirty ? changed : items).filter((item) => matches(item, query))
  if (sort)
    rows.sort(
      (a, b) =>
        Number(directoryUsable(b.tree)) - Number(directoryUsable(a.tree)) ||
        sort * ((b.tree.dirty ?? 0) - (a.tree.dirty ?? 0)),
    )
  const rowIndex = selected ? rows.indexOf(selected) : -1
  const size = Math.min(headingHeight + rowHeight * Math.max(1, rows.length), height)
  useLayoutEffect(() => {
    const table = panel.current
    if (!table || folded || rowIndex < 0) return
    const reveal = () => {
      const top = rowIndex * rowHeight
      table.scrollTop = Math.max(0, Math.min(top, Math.max(table.scrollTop, top + minimum - table.clientHeight)))
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(table)
    return () => observer.disconnect()
  }, [folded, rowIndex])
  const open = (item: "directories" | Item, button: HTMLElement) => {
    const el = pop.current
    if (!el) return
    show(item === "directories" ? "" : item.tree.path)
    find("")
    const rect = button.getBoundingClientRect()
    el.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 368))}px`
    const above = rect.bottom > window.innerHeight / 2
    el.style.top = above ? "auto" : `${rect.bottom + 4}px`
    el.style.bottom = above ? `${window.innerHeight - rect.top + 4}px` : "auto"
    el.showPopover()
    el.querySelector("input")?.focus()
  }
  const count = (item: Item) =>
    !item.related.length && (conversations.error || conversations.loading) ? "—" : item.related.length
  const tree = selected?.tree
  const usable = directoryUsable(tree) && !project.error
  const target = {id: project.id, "data-path": tree?.path}
  const toggle = () => setLayout({height, folded: !folded})
  const toggleLabel = folded ? uiText("展开工作目录列表") : uiText("收起工作目录列表")
  const unknown = items.some(({tree}) => !tree.missing && !tree.prunable && !tree.bare && changeCount(tree) === undefined)
  const summary = uiText("{0} 个有变更", unknown ? "—" : changed.length)
  const restore = () => { if (folded) setLayout({height, folded: false}) }
  return (
    <div
      ref={host}
      className="resource-detail-content project-detail-content project-matrix"
      data-project-id={project.id}
    >
      <header className="project-detail-heading desktop-pane-header">
        <div className="project-detail-identity">
          <a href="#/projects" data-action="project-list" title={uiText("返回项目列表")} aria-label={uiText("返回项目列表")}>
            <ArrowLeft />
          </a>
          <ProjectIcon active size={20} />
          <h2 title={project.name}>{project.name}</h2>
          <ResourceSwitcherTrigger kind="project" />
        </div>
        <span className="matrix-total">{items.length === 1 ? uiText("1 个工作目录") : uiText("{0} 个工作目录", items.length)}</span>
        <Button
          className="matrix-filter"
          variant="ghost"
          title={summary}
          aria-label={summary}
          data-dirty={changed.length > 0}
          aria-pressed={dirty}
          onClick={() => {
            filter(!dirty)
            restore()
          }}
        >
          <span>{summary}</span>
          <span>{unknown ? "—" : changed.length}</span>
        </Button>
        <Input
          type="search"
          className="ml-auto h-[28px] bg-[var(--nitra-subtle)] dark:bg-[var(--nitra-subtle)] shadow-none text-xs md:text-xs"
          value={query}
          aria-label={uiText("搜索工作目录")}
          placeholder={uiText("目录、分支或路径")}
          onChange={(e) => {
            search(e.target.value)
            restore()
          }}
        />
        {actions}
        <IconButton size="icon-sm" label={toggleLabel} aria-expanded={!folded} onClick={toggle}>
          {folded ? <ChevronDown /> : <ChevronUp />}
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
          <span>{uiText("同步")}</span>
          <span>{uiText("最近提交")}</span>
          <span className="matrix-chat-heading" title={uiText("对话")}><span>{uiText("对话")}</span><MessageSquare aria-label={uiText("对话")} /></span>
          <span>{uiText("最近活动")}</span>
        </div>
        {rows.map((item) => (
          <DirectoryRow key={item.tree.path} project={project.id} item={item} selected={item === selected}
            count={count(item)} open={open} menu={openMenu} />
        ))}
        {!rows.length && <p className="quiet">{uiText("没有匹配的工作目录")}</p>}
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: Focusable window splitter with keyboard resizing. */}
      <div
        aria-valuenow={folded ? 0 : size}
        aria-valuemin={folded ? 0 : minimum}
        ref={handle}
        className="matrix-resize"
        role="separator"
        tabIndex={0}
        title={toggleLabel}
        aria-label={uiText("工作目录")}
        aria-orientation="horizontal"
        onDoubleClick={toggle}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault()
            toggle()
          }
        }}
      />
      <div id="projectDetailWorkspace" className="project-detail-workspace" data-files-expanded={(usable && filesExpanded) || undefined} data-files-open={usable || undefined}>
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
              {...target}
              disabled={!usable}
              title={branchTitle(tree)}
            >
              <BranchName tree={tree} />
              <ChevronDown />
            </Action>
            {usable && <DirectoryChanges project={project.id} tree={tree} toolbar />}
            <Action
              variant="outline"
              action="git-open"
              {...target}
              disabled={!usable}
              title={uiText("Git 操作")}
              aria-label={uiText("Git 操作")}
            >
              <GitPullRequest />
              <span>{uiText("Git 操作")}</span>
            </Action>
            <Button
              className="matrix-conversations"
              variant="ghost"
              title={uiText("关联对话")}
              aria-label={uiText("{0} 条关联对话", count(selected))}
              onClick={(e) => open(selected, e.currentTarget)}
            >
              <MessageSquare />
              <span>{uiText("已关联对话")}</span> {count(selected)}
            </Button>
            <Action
              variant="default"
              action="project-conversation-new"
              {...target}
              disabled={!usable || readOnly}
              title={uiText("在此目录新建对话")}
              aria-label={uiText("在此目录新建对话")}
            >
              <Plus />
              <span>{uiText("新建对话")}</span>
            </Action>
            <IconButton size="icon-sm" label={uiText("{0} 更多操作", selected.name)} onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              openMenu(selected, rect.right, rect.bottom)
            }}><MoreHorizontal /></IconButton>
          </div>
        )}
        {!usable && (
          <div className="project-detail-empty">
            {project.error ||
              tree?.error ||
              (tree
                ? directoryState(tree)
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
          <div id="projectFilesMount">{files}</div>
        </aside>
      </div>
      {menuItem && (
        <div ref={menuRef} popover="auto" className="matrix-popup matrix-actions" data-project-open
          onClickCapture={() => menuRef.current?.hidePopover()}
          onToggle={(event) => {
            if (event.newState === "closed") setMenu(undefined)
          }}>
          <DirectoryActions tree={menuItem.tree} primary={menuItem.primary} project={project.id} tool={tool} compact />
        </div>
      )}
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
                      id={project.id} data-path={item.tree.path}
                      title={item.tree.path}
                      onClick={() => pop.current?.hidePopover()}
                    >
                      {item.name} · {directoryBranch(item.tree)} {directoryState(item.tree)}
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
              id={project.id} data-path={popup.tree.path}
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
