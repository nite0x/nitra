import {loadSidebarNavigation} from "@/app/bridge/sidebar-nav"
import type {FunctionsMenuProps, MenuDestination, mountFunctionsMenu} from "./functions-menu"
import {useEffect, useRef} from "react"
import type {PageSnapshot} from "@/core/page-protocol"
import {AgentUsage} from "@/features/conversations/usage/agent-usage"
import {uiText} from "@/shared/i18n"
import type {Root} from "react-dom/client"
import {createRecoverableRoot as createRoot} from "@/shared/ui/feedback/root"
import {flushSync} from "react-dom"
import {ChevronsDownUp, PanelRight, Search, Settings, SquarePen} from "lucide-react"
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from "@/shared/ui/primitives/tooltip"
import {setupSplitResize} from "@/shared/lib/split-resize"
import {LayoutRoot, type LayoutRootProps} from "@/app/pane-layout/components/layout-root"
import {resolveDropTarget} from "@/app/pane-layout/interactions/drag-and-drop"
import {matchPaneShortcut} from "@/app/pane-layout/interactions/shortcuts"
import {findGroupForConversation, isMultiPaneLayout} from "@/app/pane-layout/model/groups"
import {createInitialLayout, movePane, resizeSplit} from "@/app/pane-layout/model/operations"
import {computeMinSubtreeSize, canSplitPaneInDirection, countPanes, findNode, findPane, findPaneByConversationId, listPanes, layoutFitsViewport} from "@/app/pane-layout/model/tree"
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
type Destination = MenuDestination | "assistant" | "sessions" | "settings"
type RefreshResult = "updated" | "pending" | "failed" | "cancelled"
interface WindowChromeProps {
  ready: boolean
  sidebarExpanded?: boolean
  railStyle?: React.CSSProperties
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
type DockSide = FunctionsMenuProps["side"]
function RunDock({open, target, side}: {side: DockSide; open: (snapshot: PageSnapshot) => void; target?: HTMLElement | null}) {
  const host = useRef<HTMLDivElement>(null)
  const update = useRef<((target: HTMLElement | null, side: DockSide) => void) | null>(null)
  const latest = useRef({open, target, side})
  latest.current = {open, target, side}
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
      dock.render(latest.current.target ?? null, latest.current.side)
    }).catch(() => { if (!disposed && node) node.title = uiText("运行中心加载失败") })
    return () => { disposed = true; update.current = null; queueMicrotask(() => cleanup?.()) }
  }, [])
  useEffect(() => update.current?.(target ?? null, side), [target, side])
  return <div ref={host} className="run-dock" />
}

function FunctionsSlot(props: FunctionsMenuProps) {
  const host = useRef<HTMLDivElement>(null)
  const menu = useRef<ReturnType<typeof mountFunctionsMenu> | null>(null)
  const latest = useRef(props)
  latest.current = props
  useEffect(() => {
    let disposed = false
    void loadSidebarNavigation().then(module => {
      if (disposed || !host.current) return
      menu.current = module.mountFunctionsMenu(host.current)
      menu.current.render(latest.current)
    }).catch(() => {})
    return () => {
      disposed = true
      const current = menu.current
      menu.current = null
      queueMicrotask(() => current?.unmount())
    }
  }, [])
  useEffect(() => menu.current?.render(props), [props])
  return <div ref={host} className="window-functions-slot" />
}

function WindowChrome(props: WindowChromeProps) {
  const unread = props.assistantUnreadCount ?? 0
  const assistant = uiText("Nitra 助手")
  const assistantLabel = unread > 0 ? `${assistant} · ${uiText("{0} 条未读", unread)}` : assistant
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
    <TooltipContent side="top" className="window-header-tooltip">{companionLabel}</TooltipContent>
  </Tooltip> : null
  const docked = !props.sidebarExpanded
  const local = !!props.openRunResource && props.environment === "local"
  const tooltipSide = docked ? "right" : "bottom"
  const functions = <FunctionsSlot side={tooltipSide} align="start" ready={props.ready} navigate={props.navigate} activeView={props.activeView} activeTaskCount={props.activeTaskCount} />
  const actions = <div className="window-conversation-actions" role="group" aria-label={uiText("快捷操作")}>
    {props.search && <Tooltip>
      <TooltipTrigger asChild><button type="button" className="window-utility-button" aria-label={searchLabel} aria-controls={docked ? "globalSearch" : undefined}
        disabled={!props.ready} onClick={event => props.search?.(event.currentTarget)}>
        <Search aria-hidden="true" />
      </button></TooltipTrigger>
      <TooltipContent side={tooltipSide} className="window-header-tooltip">{searchLabel}</TooltipContent>
    </Tooltip>}
    {props.createConversation && <Tooltip>
      <TooltipTrigger asChild><button type="button" className="window-utility-button" aria-label={uiText("新建对话")}
        disabled={!props.canCreateConversation} onClick={() => props.createConversation?.("current")}>
        <SquarePen aria-hidden="true" />
      </button></TooltipTrigger>
      <TooltipContent side={tooltipSide} className="window-header-tooltip">{uiText("新建对话")}</TooltipContent>
    </Tooltip>}
  </div>
  const assistantButton = <Tooltip>
    <TooltipTrigger asChild>
      <button type="button" className="window-utility-button window-nav-item" data-view="assistant"
        aria-label={assistantLabel} aria-current={props.activeView === "assistant" ? "page" : undefined}
        disabled={!props.ready} onClick={() => props.navigate("assistant")}>
        <img src="/nitra.svg" alt="" className="window-nav-brand-icon" />
        <span className="window-nav-label">{assistant}</span>
        {unread > 0 && <span className="window-nav-badge" aria-hidden="true">{unread}</span>}
      </button>
    </TooltipTrigger>
    {!props.sidebarExpanded && <TooltipContent side={tooltipSide} className="window-header-tooltip">{assistantLabel}</TooltipContent>}
  </Tooltip>
  return <TooltipProvider delayDuration={450}>
    <div role="group" aria-label={uiText("主导航")} className="window-header-row"
      data-panel={docked ? "sidebar" : undefined} style={docked ? props.railStyle : undefined}
      data-docked={docked ? "" : undefined}>
      <div className="window-header-leading">
        {functions}
        {props.openRunResource && local && <RunDock side={tooltipSide} open={props.openRunResource} target={props.runTarget} />}
        {actions}
        <nav className="window-destinations" aria-label={uiText("主导航")}>
          {assistantButton}
          {!docked && props.canCollapseGroups && props.collapseAllGroups && <Tooltip>
            <TooltipTrigger asChild><button type="button" className="window-utility-button" aria-label={uiText("全部收起")}
              onClick={props.collapseAllGroups}>
              <ChevronsDownUp aria-hidden="true" />
            </button></TooltipTrigger>
            <TooltipContent side="bottom" className="window-header-tooltip">{uiText("全部收起")}</TooltipContent>
          </Tooltip>}
        </nav>
      </div>
      <div className="window-sidebar-footer">
        {props.sidebarExpanded ? settingsButton : <Tooltip>
          <TooltipTrigger asChild>{settingsButton}</TooltipTrigger>
          <TooltipContent side={tooltipSide} className="window-header-tooltip">{settingsLabel}</TooltipContent>
        </Tooltip>}
        {companionButton}
        <AgentUsage load={loadSidebarNavigation} side={tooltipSide} align="start" key={JSON.stringify([props.environment, props.activeView])} environment={props.environment || "local"} expanded={!!props.sidebarExpanded} />
      </div>
    </div>
  </TooltipProvider>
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
  computeMinSubtreeSize,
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
