import {useFloatingToolbar} from "./floating-toolbar"
import {loadSidebarNavigation} from "@/app/bridge/sidebar-nav"
import type {FunctionsMenuProps, MenuDestination, mountFunctionsMenu} from "./functions-menu"
import {useEffect, useRef, useState} from "react"
import type {PageSnapshot} from "@/core/page-protocol"
import {AgentUsage} from "@/features/conversations/usage/agent-usage"
import {uiText} from "@/shared/i18n"
import type {Root} from "react-dom/client"
import {createRecoverableRoot as createRoot} from "@/shared/ui/feedback/root"
import {flushSync} from "react-dom"
import {GripHorizontal, ChevronsDownUp, PanelLeftClose, PanelLeftOpen, PanelRight, Search, Settings, SquarePen} from "lucide-react"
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
type Destination = MenuDestination | "assistant" | "sessions" | "settings"
type RefreshResult = "updated" | "pending" | "failed" | "cancelled"
interface WindowChromeProps {
  ready: boolean
  sidebarExpanded?: boolean
  sidebarDocked?: boolean
  railStyle?: React.CSSProperties
  setSidebarMode?: (mode: "docked" | "floating") => void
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
    <TooltipContent side="top" className="window-header-tooltip">{companionLabel}</TooltipContent>
  </Tooltip> : null
  const docked = !!props.sidebarDocked
  const floating = !props.sidebarExpanded && !docked
  const local = !!props.openRunResource && props.environment === "local"
  const [usage,setUsage] = useState<HTMLButtonElement | null>(null)
  const {ref, preview, ghost, grip, docking, side, align, onContextMenu,onKeyDown,control,variant,horizontal,reverse,mini} = useFloatingToolbar(floating || docked,local,docked,props.setSidebarMode)
  const compact = floating && variant === "compact"
  useEffect(() => { if (!compact) setUsage(null) },[compact])
  const tooltipSide = docked ? "right" : floating ? side : "bottom"
  const toggle = props.toggleSidebar && <Tooltip>
    <TooltipTrigger asChild><button type="button" className="window-utility-button window-sidebar-toggle"
      aria-label={sidebarLabel} aria-expanded={!!props.sidebarExpanded} aria-controls="workspaceSharedList"
      onClick={props.toggleSidebar}>
      {props.sidebarExpanded ? <PanelLeftClose aria-hidden="true" /> : <PanelLeftOpen aria-hidden="true" />}
    </button></TooltipTrigger>
    <TooltipContent side={floating ? side : "right"} className="window-header-tooltip">{sidebarLabel}</TooltipContent>
  </Tooltip>
  const functions = <FunctionsSlot docking={docking && {...docking,expand:props.toggleSidebar,usage:setUsage}} side={tooltipSide} align={floating ? align : "start"} ready={props.ready} navigate={props.navigate} activeView={props.activeView} activeTaskCount={props.activeTaskCount} />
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
        {!(floating && mini) && unread > 0 && <span className="window-nav-badge" aria-hidden="true">{unread}</span>}
      </button>
    </TooltipTrigger>
    {!props.sidebarExpanded && <TooltipContent side={side} className="window-header-tooltip">{assistantLabel}</TooltipContent>}
  </Tooltip>
  return <TooltipProvider delayDuration={450}>
    {(floating || docked) && <div ref={preview} hidden className="toolbar-preview" aria-hidden="true">
      <span>{uiText("松开以固定到左侧")}</span>
    </div>}
    {docked && <div ref={ghost} hidden className="toolbar-detach-ghost" aria-hidden="true">
      <GripHorizontal size={16} />
      <img src="/nitra.svg" width="20" height="20" alt="" />
    </div>}
    <div ref={ref} role="group" aria-label={uiText("主导航")} className="window-header-row" data-floating={floating ? "" : undefined}
      data-panel={docked ? "sidebar" : undefined} style={docked ? props.railStyle : undefined}
      data-docked={docked ? "" : undefined} data-no-window-drag={floating ? "" : undefined} data-variant={floating ? variant : undefined} data-horizontal={floating && horizontal ? "" : undefined}
      data-reverse={floating && reverse ? "" : undefined} onKeyDown={onKeyDown} onContextMenu={onContextMenu}>
      {docked && <>
        {toggle}
        {functions}
        {actions}
        {assistantButton}
        {props.openRunResource && local && <RunDock side="right" open={props.openRunResource} target={props.runTarget} />}
        {grip}
      </>}
      {!docked && <>
        {floating && grip}
        {floating && !mini && control(false)}
        <div className="window-header-leading">
          {floating ? !mini && toggle : functions}
          {floating && !mini && actions}
          {floating && !mini && <div className="toolbar-divider" />}
          {floating && assistantButton}
          {props.openRunResource && local && <RunDock side={tooltipSide} open={props.openRunResource} target={props.runTarget} />}
          {floating ? functions : actions}
        </div>
        {floating && variant !== "full" && control(true)}
        {floating ? variant === "full" && <div className="toolbar-divider" /> : <nav className="window-destinations" aria-label={uiText("主导航")}>
          {assistantButton}
            {props.canCollapseGroups && props.collapseAllGroups && <Tooltip>
              <TooltipTrigger asChild><button type="button" className="window-utility-button" aria-label={uiText("全部收起")}
                onClick={props.collapseAllGroups}>
                <ChevronsDownUp aria-hidden="true" />
              </button></TooltipTrigger>
              <TooltipContent side="bottom" className="window-header-tooltip">{uiText("全部收起")}</TooltipContent>
            </Tooltip>}
          {toggle}
        </nav>}
      </>}
      {compact && usage && <AgentUsage load={loadSidebarNavigation} expanded={false} side={side} align={align} anchorButton={usage} dismiss={setUsage} environment={props.environment || "local"} />}
      {(!floating || variant === "full") && <div className="window-sidebar-footer">
        {props.sidebarExpanded ? settingsButton : <Tooltip>
          <TooltipTrigger asChild>{settingsButton}</TooltipTrigger>
          <TooltipContent side={side} className="window-header-tooltip">{settingsLabel}</TooltipContent>
        </Tooltip>}
        {!floating && companionButton}
        <AgentUsage load={loadSidebarNavigation} side={side} align={align} key={JSON.stringify([props.environment, props.activeView])} environment={props.environment || "local"} expanded={!!props.sidebarExpanded} />
      </div>}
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
