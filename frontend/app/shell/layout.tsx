import {useEffect, useRef} from "react"
import type {PageSnapshot} from "@/core/page-protocol"
import {AgentUsage} from "@/features/conversations/usage/agent-usage"
import {uiText} from "@/shared/i18n"
import type {Root} from "react-dom/client"
import {createRecoverableRoot as createRoot} from "@/shared/ui/feedback/root"
import {flushSync} from "react-dom"
import {ChevronsDownUp, FolderGit2, ListTodo, PanelLeftClose, PanelLeftOpen, PanelRight, Search, Settings, SquarePen, Ticket} from "lucide-react"
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from "@/shared/ui/primitives/tooltip"
import {setupSplitResize} from "@/shared/lib/split-resize"
import {LayoutRoot, type LayoutRootProps} from "@/app/pane-layout/components/layout-root"
import {resolveDropTarget} from "@/app/pane-layout/interactions/drag-and-drop"
import {matchPaneShortcut} from "@/app/pane-layout/interactions/shortcuts"
import {findGroupForConversation, isMultiPaneLayout} from "@/app/pane-layout/model/groups"
import {createInitialLayout, movePane, resizeSplit} from "@/app/pane-layout/model/operations"
import {canSplitPaneInDirection, countPanes, findNode, findPane, findPaneByConversationId, listPanes, layoutFitsViewport} from "@/app/pane-layout/model/tree"
import {resourceContent, resourceSnapshot, resourceIdentity} from "@/app/pane-layout/model/content"
import {DEFAULT_LAYOUT_CONSTRAINTS} from "@/app/pane-layout/model/types"
import {createPaneLayoutPersistence} from "@/app/pane-layout/persistence/serializer"
import {createPaneLayoutStore} from "@/app/pane-layout/state/layout-store"
import {computeLayoutView, getPaneCapabilities} from "@/app/pane-layout/state/selectors"
import {RightPanel, type RightPanelProps} from "@/app/right-panel/right-panel"
import {isDirectMainRoute, MainWorkspace, type MainWorkspaceProps} from "@/app/shell/main-workspace"
import {resourceFromSnapshot, resourceSnapshot as rightResourceSnapshot} from "@/app/right-panel/registry"
import {createInitialRightPanelState, createRightPanelStore} from "@/app/right-panel/store"
import {DEFAULT_RIGHT_PANEL_WIDTH, MAX_RIGHT_PANEL_WIDTH, MIN_RIGHT_PANEL_WIDTH} from "@/app/right-panel/types"

export { setupSplitResize }
export { createGlobalSearch } from "./search-loader"
export { createSidebarNavigation } from "@/app/bridge/sidebar-nav"
export { terminalPane } from "@/app/bridge/terminal-pane"

const roots = new WeakMap<HTMLElement, Root>()
const destinations = [
  { view: "assistant", label: "Nitra 助手", Icon: null },
  { view: "projects", label: "项目", Icon: FolderGit2 },
  { view: "issues", label: "Issues", Icon: Ticket },
  { view: "tasks", label: "任务", Icon: ListTodo },
] as const
type Destination = typeof destinations[number]["view"] | "sessions" | "settings"
type RefreshResult = "updated" | "pending" | "failed" | "cancelled"
interface WindowChromeProps {
  ready: boolean
  sidebarExpanded?: boolean
  toggleSidebar?: () => void
  environment?: string
  activeView?: string
  canGoBack?: boolean
  canGoForward?: boolean
  back?: () => void
  forward?: () => void
  navigate: (view: Destination) => void
  createConversation?: (placement: "current" | "split") => void
  canCreateConversation?: boolean
  canCollapseGroups?: boolean
  collapseAllGroups?: () => void
  canSplitConversation?: boolean
  search?: (trigger: HTMLButtonElement) => void
  appMenu?: (trigger: HTMLButtonElement) => void
  refresh?: () => Promise<RefreshResult>
  rightPanelOpen?: boolean
  rightPanelTabCount?: number
  toggleRightPanel?: () => void
  runTarget?: HTMLElement | null
  openRunResource?: (snapshot: PageSnapshot) => void
  activeTaskCount?: number
  assistantUnreadCount?: number
}
function RunDock({open, target}: {open: (snapshot: PageSnapshot) => void; target?: HTMLElement | null}) {
  const host = useRef<HTMLDivElement>(null)
  const update = useRef<((target: HTMLElement | null) => void) | null>(null)
  const latest = useRef({open, target})
  latest.current = {open, target}
  useEffect(() => {
    const node = host.current
    let disposed = false
    let cleanup: (() => void) | undefined
    const path = "/ui/run-center.js"
    void import(/* @vite-ignore */ path).then(module => {
      if (disposed || !node) return
      const dock = module.mount(node, (snapshot: PageSnapshot) => latest.current.open(snapshot))
      update.current = dock.render
      cleanup = dock.unmount
      dock.render(latest.current.target ?? null)
    }).catch(() => { if (!disposed && node) node.textContent = uiText("运行中心加载失败") })
    return () => { disposed = true; update.current = null; queueMicrotask(() => cleanup?.()) }
  }, [])
  useEffect(() => update.current?.(target ?? null), [target])
  return <div ref={host} className="window-nav-slot run-dock" />
}

function WindowChrome(props: WindowChromeProps) {
  const sidebarLabel = props.sidebarExpanded ? uiText("收起侧栏") : uiText("展开侧栏")
  const settingsActive = props.activeView === "settings"
  const settingsLabel = uiText("设置")
  const searchLabel = uiText("搜索")
  const companionLabel = props.rightPanelOpen ? uiText("收起伴随面板") : uiText("展开伴随面板")
  const settingsButton = <button type="button" className="window-utility-button window-sidebar-settings"
    data-view="settings" aria-label={settingsLabel} aria-current={settingsActive ? "page" : undefined}
    disabled={!props.ready} onClick={() => props.navigate(settingsActive ? "sessions" : "settings")}>
    <Settings aria-hidden="true" /><span className="window-sidebar-footer-label">{settingsLabel}</span>
  </button>
  const companionButton = (props.rightPanelTabCount ?? 0) > 0 && props.toggleRightPanel && props.activeView === "sessions" ? <Tooltip>
    <TooltipTrigger asChild><button type="button" className="window-utility-button window-sidebar-companion"
      aria-label={companionLabel} aria-pressed={!!props.rightPanelOpen}
      onClick={props.toggleRightPanel}>
      <PanelRight aria-hidden="true" />
      <span className="window-nav-badge" aria-hidden="true">{props.rightPanelTabCount}</span>
    </button></TooltipTrigger>
    <TooltipContent side={props.sidebarExpanded ? "top" : "right"} className="window-header-tooltip">{companionLabel}</TooltipContent>
  </Tooltip> : null
  return <TooltipProvider delayDuration={450}><div className="window-header-row">
    <div className="window-header-leading">
      {props.toggleSidebar && <Tooltip>
        <TooltipTrigger asChild><button type="button" className="window-utility-button window-sidebar-toggle"
          aria-label={sidebarLabel} aria-expanded={!!props.sidebarExpanded} aria-controls="workspaceSharedList"
          onClick={props.toggleSidebar}>
          {props.sidebarExpanded ? <PanelLeftClose aria-hidden="true" /> : <PanelLeftOpen aria-hidden="true" />}
        </button></TooltipTrigger>
        <TooltipContent side="right" className="window-header-tooltip">{sidebarLabel}</TooltipContent>
      </Tooltip>}
      <div className="window-conversation-actions" role="group" aria-label={uiText("快捷操作")}>
        {props.sidebarExpanded && props.canCollapseGroups && props.collapseAllGroups && <Tooltip>
          <TooltipTrigger asChild><button type="button" className="window-utility-button" aria-label={uiText("全部收起")}
            onClick={props.collapseAllGroups}>
            <ChevronsDownUp aria-hidden="true" />
          </button></TooltipTrigger>
          <TooltipContent side="bottom" className="window-header-tooltip">{uiText("全部收起")}</TooltipContent>
        </Tooltip>}
        {props.search && <Tooltip>
          <TooltipTrigger asChild><button type="button" className="window-utility-button" aria-label={searchLabel}
            disabled={!props.ready} onClick={event => props.search?.(event.currentTarget)}>
            <Search aria-hidden="true" />
          </button></TooltipTrigger>
          <TooltipContent side={props.sidebarExpanded ? "bottom" : "right"} className="window-header-tooltip">{searchLabel}</TooltipContent>
        </Tooltip>}
        {props.createConversation && <Tooltip>
          <TooltipTrigger asChild><button type="button" className="window-utility-button" aria-label={uiText("新建对话")}
            disabled={!props.canCreateConversation} onClick={() => props.createConversation?.("current")}>
            <SquarePen aria-hidden="true" />
          </button></TooltipTrigger>
          <TooltipContent side={props.sidebarExpanded ? "bottom" : "right"} className="window-header-tooltip">{uiText("新建对话")}</TooltipContent>
        </Tooltip>}
      </div>
    </div>
    <nav className="window-destinations" aria-label={uiText("主导航")}>
      {destinations.map(({view, label, Icon}) => {
        const text = uiText(label)
        const count = view === "tasks" ? Math.max(0, props.activeTaskCount ?? 0) : view === "assistant" ? Math.max(0, props.assistantUnreadCount ?? 0) : 0
        const accessibleLabel = count > 0 ? `${text} · ${view === "assistant" ? uiText("{0} 条未读", count) : uiText("{0} 个进行中", count)}` : text
        const renderButton = () => <button type="button" className="window-utility-button window-nav-item"
          data-view={view} aria-label={accessibleLabel} aria-current={props.activeView === view ? "page" : undefined}
          disabled={!props.ready} onClick={() => props.navigate(view)}>
          {Icon ? <Icon aria-hidden="true" /> : <img src="/nitra.svg" alt="" className="window-nav-brand-icon" aria-hidden="true" />}
          <span className="window-nav-label">{text}</span>
          {count > 0 && <span className="window-nav-badge" aria-hidden="true">{count}</span>}
        </button>
        return props.sidebarExpanded ? <span key={view} className="window-nav-slot">{renderButton()}</span> : <Tooltip key={view}>
          <TooltipTrigger asChild>{renderButton()}</TooltipTrigger>
          <TooltipContent side="right" className="window-header-tooltip">{count > 0 ? `${text} · ${count}` : text}</TooltipContent>
        </Tooltip>
      })}
      {props.openRunResource && props.environment === "local" && <RunDock open={props.openRunResource} target={props.runTarget} />}
    </nav>
    <div className="window-sidebar-footer">
      {props.sidebarExpanded ? settingsButton : <Tooltip>
        <TooltipTrigger asChild>{settingsButton}</TooltipTrigger>
        <TooltipContent side="right" className="window-header-tooltip">{settingsLabel}</TooltipContent>
      </Tooltip>}
      {companionButton}
      <AgentUsage key={JSON.stringify([props.environment, props.activeView])} environment={props.environment || "local"} expanded={!!props.sidebarExpanded} />
    </div>
  </div></TooltipProvider>
}
export function renderChrome(container: HTMLElement, props: WindowChromeProps) {
  let root = roots.get(container)
  if (!root) { root = createRoot(container); roots.set(container, root) }
  flushSync(() => root.render(<WindowChrome {...props} />))
}

export function renderPaneLayout(container: HTMLElement, props: LayoutRootProps | null) {
  let root = roots.get(container)
  if (!root) { root = createRoot(container); roots.set(container, root) }
  flushSync(() => root.render(props ? <LayoutRoot {...props} /> : null))
}

export function renderRightPanel(container: HTMLElement, props: RightPanelProps | null) {
  let root = roots.get(container)
  if (!root) { root = createRoot(container); roots.set(container, root) }
  flushSync(() => root.render(props ? <RightPanel {...props} /> : null))
}

export function renderMainWorkspace(container: HTMLElement, props: MainWorkspaceProps | null) {
  let root = roots.get(container)
  if (!root) { root = createRoot(container); roots.set(container, root) }
  flushSync(() => root.render(props ? <MainWorkspace {...props} /> : null))
}

export { isDirectMainRoute }

export const paneLayout = {
  constraints: DEFAULT_LAYOUT_CONSTRAINTS,
  resourceContent,
  resourceSnapshot,
  resourceIdentity,
  createInitialLayout,
  movePane,
  resizeSplit,
  layoutFitsViewport,
  createStore: createPaneLayoutStore,
  createPersistence: createPaneLayoutPersistence,
  computeLayoutView,
  getPaneCapabilities,
  canSplitPaneInDirection,
  findGroupForConversation,
  isMultiPaneLayout,
  findNode,
  findPane,
  findPaneByConversationId,
  listPanes,
  countPanes,
  resolveDropTarget,
  matchPaneShortcut,
  render: renderPaneLayout,
}

export const rightPanel = {
  fromSnapshot: resourceFromSnapshot,
  snapshot: rightResourceSnapshot,
  defaultWidth: DEFAULT_RIGHT_PANEL_WIDTH,
  minWidth: MIN_RIGHT_PANEL_WIDTH,
  maxWidth: MAX_RIGHT_PANEL_WIDTH,
  createInitialState: createInitialRightPanelState,
  createStore: createRightPanelStore,
  render: renderRightPanel,
}

export { conversationDefaults } from "@/shared/lib/preferences"
