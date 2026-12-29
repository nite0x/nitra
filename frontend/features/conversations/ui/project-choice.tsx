import {useRef, useState} from "react"
import {Popover} from "radix-ui"
import {ProjectIcon} from "@/shared/ui/resource-icons"
import {Check, ChevronDown, GitBranch, Settings} from "lucide-react"
import {uiText} from "@/shared/i18n"
import {conversationPathKey as key} from "@/shared/lib/workspace-identity"
import type {ConversationOverview} from "@/entities/conversations/context"
import type {ChatController} from "../runtime/controller"

type Project = ConversationOverview["projects"][number]
export function availableTrees(project: Project) {
  const trees = new Map(project.worktrees.map((tree) => [key(tree.path), tree]))
  const main = key(project.path)
  if (!trees.has(main)) trees.set(main, {path: project.path})
  return [...trees.values()].filter((t) => t.path && !t.error && !t.missing && !t.prunable)
}
function storageKey(environment: string, id: string) {
  return JSON.stringify(["nitra:tree", environment, id])
}
export function preferredTree(environment: string, project: Project) {
  let path = ""
  try {
    path = localStorage.getItem(storageKey(environment, project.id)) || ""
  } catch {}
  return availableTrees(project).find((t) => key(t.path) === key(path))?.path || project.path
}

export function ProjectChoice({
  controller,
  disabled,
  recent,
  remember,
  onLink,
  createWorktree,
  onCreateChange,
}: {
  controller: ChatController
  disabled: boolean
  recent: string[]
  remember: (id: string) => void
  onLink?: (project: Project, path: string) => void
  createWorktree?: boolean
  onCreateChange?: (create: boolean) => void
}) {
  const {pane, overview, target, environment} = controller.options
  const [menu, setMenu] = useState<"project" | "tree" | null>(null)
  const treeTrigger = useRef<HTMLButtonElement>(null)
  const [treeHeight, setTreeHeight] = useState<number>()
  const [query, setQuery] = useState("")
  const [linkProject, setLinkProject] = useState<Project>()
  const projects = [
    ...new Map(
      (overview?.projects || [])
        .filter((p) => p.id && !p.error && availableTrees(p).some((t) => key(t.path) === key(p.path)))
        .map((p) => [p.id, p]),
    ).values(),
  ]
  const selected = onLink
    ? linkProject
    : projects.find((p) =>
        target?.project_id
          ? p.id === target.project_id
          : target?.cwd && availableTrees(p).some((t) => key(t.path) === key(target.cwd || "")),
      )
  const path = onLink ? "" : target?.cwd || selected?.path || ""
  const trees = selected ? availableTrees(selected) : []
  const current = trees.find((t) => key(t.path) === key(path))
  const matches = (name: string, path: string) =>
    (name + " " + path).toLowerCase().includes(query.trim().toLowerCase())
  const latest = [...new Set(recent)].flatMap((id) => projects.filter((p) => p.id === id)).slice(0, 3)
  const close = () => {
    setMenu(null)
    setQuery("")
    setLinkProject(undefined)
  }
  function choose(p?: Project, cwd = "") {
    if (p && onLink) {
      onLink(p, cwd)
    } else {
      onCreateChange?.(false)
      pane?.choose(cwd, p?.id)
      if (p) {
        remember(p.id)
        try {
          localStorage.setItem(storageKey(environment, p.id), cwd)
        } catch {}
      }
    }
    close()
  }
  const group = (label: string, items: Project[]) => {
    const visible = items.filter((p) => matches(p.name, p.path))
    return (
      visible.length > 0 && (
        <>
          <small>{label}</small>
          {visible.map((p) => (
            <button
              type="button"
              key={p.id}
              title={p.path}
              onClick={() => {
                if (onLink) {
                  setLinkProject(p)
                  setQuery("")
                  return
                }
                choose(p, preferredTree(environment, p))
              }}
            >
              <ProjectIcon active={selected?.id === p.id} />
              <span>
                {p.name}
                <small>{p.path}</small>
              </span>
              {selected?.id === p.id && <Check />}
            </button>
          ))}
        </>
      )
    )
  }
  function picker(tree: boolean) {
    const mode = tree ? "tree" : "project"
    const showTrees = tree || !!linkProject
    function changeOpen(open: boolean) {
      if (!open) return close()
      if (tree && treeTrigger.current) {
        // Fit the list below the trigger before Radix considers flipping it.
        const space = window.innerHeight - treeTrigger.current.getBoundingClientRect().bottom - 6 - 12
        setTreeHeight(space >= 144 ? Math.floor(space) : undefined)
      }
      setMenu(mode)
    }
    return (
      <Popover.Root open={menu === mode} onOpenChange={changeOpen}>
        <Popover.Trigger asChild>
          <button
            ref={tree ? treeTrigger : undefined}
            type="button"
            disabled={disabled}
            title={tree && createWorktree ? uiText("发送首条消息时创建新 Worktree") : tree ? path : selected?.path || path}
          >
            {tree ? <GitBranch /> : <ProjectIcon type={onLink || selected || path ? "project" : "independent"} active={!!selected} />}
            <span>
              {onLink
                ? uiText("关联项目")
                : tree
                  ? createWorktree ? uiText("新 Worktree") : current?.branch || path.split(/[\\/]/).pop()
                  : selected?.name ||
                    (target?.project_id || path ? uiText("请重新选择项目") : uiText("无项目"))}
            </span>
            <ChevronDown />
          </button>
        </Popover.Trigger>
        <Popover.Portal container={pane?.host}>
          <Popover.Content
            align="start"
            style={tree && treeHeight ? {maxHeight: `min(580px, ${treeHeight}px, var(--radix-popover-content-available-height, 100vh))`} : undefined}
            sideOffset={6}
            collisionPadding={12}
            className="shadcn-scope chat-control-overlay draft-project-menu"
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              const rows = Array.from(event.currentTarget.querySelectorAll("button"))
              const i = rows.indexOf(event.target as HTMLButtonElement)
              if (event.key === "Enter" && i < 0 && query.trim()) {
                event.preventDefault()
                rows.find((row) => row.querySelector("span"))?.click()
              }
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault()
                rows[
                  i < 0
                    ? event.key === "ArrowDown"
                      ? 0
                      : rows.length - 1
                    : (i + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length
                ]?.focus()
              }
            }}
          >
            <input
              aria-label={uiText("搜索")}
              placeholder={showTrees ? uiText("搜索 Worktree") : uiText("搜索项目")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {showTrees && selected ? (
              <>
                {onLink && <small>{selected.name}</small>}
                {onCreateChange && !query && (
                  <button
                    type="button"
                    onClick={() => {
                      close()
                      onCreateChange(true)
                    }}
                  >
                    <GitBranch />
                    {uiText("创建新 Worktree")}
                    {createWorktree && <Check />}
                  </button>
                )}
                {trees
                  .filter((t) => matches(t.branch || "", t.path))
                  .map((t) => (
                    <button
                      type="button"
                      key={t.path}
                      title={t.path}
                      onClick={() => choose(selected, t.path)}
                    >
                      <GitBranch />
                      <span>
                        {t.branch || uiText("工作目录")}
                        <small>{t.path}</small>
                      </span>
                      {!createWorktree && current === t && <Check />}
                    </button>
                  ))}
              </>
            ) : (
              <>
                {!onLink && !query && (
                  <button type="button" onClick={() => choose()}>
                    <ProjectIcon type="independent" />
                    {uiText("无项目")}
                    {!selected && !path && <Check />}
                  </button>
                )}
                {group(uiText("最近使用"), latest)}
                {group(
                  uiText("其他项目"),
                  projects.filter((p) => !latest.includes(p)),
                )}
                {controller.options.openProject && <button
                  type="button"
                  onClick={() => {
                    close()
                    controller.options.openProject?.("")
                  }}
                >
                  <Settings />
                  {uiText("管理项目")}
                </button>}
              </>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    )
  }
  return (
    <div className="draft-project-row">
      {picker(false)}
      {!onLink && selected && (
        <>
          <span>/</span>
          {picker(true)}
          {!current && <span role="alert">{uiText("请重新选择工作目录")}</span>}
        </>
      )}
    </div>
  )
}
