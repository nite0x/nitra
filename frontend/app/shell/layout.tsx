import {hostCapabilities} from "@/shared/lib/host-capabilities"
import {RemoteNavigation} from "./remote-navigation"
import type {HistoryProps} from "./history-controls"
import type {ConversationPopoverProps, mountConversationPopover} from "./conversation-popover"
import {setupFloatingToolbar} from "./floating-toolbar"
import type {SidebarMode, ToolbarPosition} from "./sidebar-layout"
import {loadSidebarNavigation} from "@/app/bridge/sidebar-nav"
import type {FunctionsMenuProps, MenuDestination, mountFunctionsMenu} from "./functions-menu"
import {useCallback, useEffect, useLayoutEffect, useRef, useState} from "react"
import type {OpenRunResource} from "@/core/page-protocol"
import {AgentUsage} from "@/features/conversations/usage/agent-usage"
import {uiText} from "@/shared/i18n"
import type {Root} from "react-dom/client"
import {createRecoverableRoot as createRoot} from "@/shared/ui/feedback/root"
import {flushSync} from "react-dom"
import {ChevronDown, ChevronRight, PanelRight, Search, Settings, SquarePen, Pin, PinOff} from "lucide-react"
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
type Destination = "runs" | MenuDestination | "assistant" | "sessions" | "settings"
type RefreshResult = "updated" | "pending" | "failed" | "cancelled"
interface WindowChromeProps extends HistoryProps {
  ready: boolean
  sidebarExpanded?: boolean
  compactSidebar?: boolean
  avoid?: boolean
  setAvoid?: (enabled:boolean)=>void
  projectRail?: FunctionsMenuProps["rail"]
  canDockSidebar?: boolean
  navigationScrollTop?: () => number
  conversationList?: HTMLElement
  conversationPopoverOpen?: boolean
  changeConversationPopover?: (open: boolean) => void
  setSidebarMode?: (mode: SidebarMode) => void
  canCompactSidebar?: boolean
  toolbarPosition?: ToolbarPosition | null
  saveToolbarPosition?: (position: ToolbarPosition) => void
  railStyle?: React.CSSProperties
  environment?: string
  activeView?: string
  navigate: (view: Destination) => void
  createConversation?: (placement: "current" | "split") => void
  canCreateConversation?: boolean
  groupAction?: "expand" | "collapse" | null
  toggleAllGroups?: () => void
  canSplitConversation?: boolean
  search?: (trigger: HTMLButtonElement) => void
  appMenu?: (trigger: HTMLButtonElement) => void
  refresh?: () => Promise<RefreshResult>
  rightPanelOpen?: boolean
  rightPanelTabCount?: number
  toggleRightPanel?: () => void
  runTarget?: HTMLElement | null
  openRunResource?: OpenRunResource
  assistantUnreadCount?: number
}
type DockSide = FunctionsMenuProps["side"]
// The compact toolbar replaces the sidebar DOM. Move the same mounted dock
// between slots so its feed, selection and canvas survive that transition.
function useRunDock(open: OpenRunResource | undefined, target: HTMLElement | null | undefined, side: DockSide) {
  const enabled = !!open
  const host = useRef<HTMLDivElement>(null)
  const attach = useCallback((slot: HTMLDivElement | null) => {
    if (!slot) return
    host.current ??= document.createElement("div")
    host.current.style.display = "contents"
    slot.append(host.current)
  }, [])
  const update = useRef<((target: HTMLElement | null, side: DockSide) => void) | null>(null)
  const latest = useRef({open, target, side})
  latest.current = {open, target, side}
  useEffect(() => {
    if (!enabled) return
    const node = host.current
    let disposed = false
    let cleanup: (() => void) | undefined
    const path = "/ui/run-center.js"
    void import(/* @vite-ignore */ path).then(module => {
      if (disposed || !node) return
      const dock = module.mount(node, ((snapshot, focus) => latest.current.open?.(snapshot, focus)) satisfies OpenRunResource)
      update.current = dock.render
      cleanup = dock.unmount
      dock.render(latest.current.target ?? null, latest.current.side)
    }).catch(() => { if (!disposed && node) node.title = uiText("运行中心加载失败") })
    return () => { disposed = true; update.current = null; queueMicrotask(() => cleanup?.()) }
  }, [enabled])
  useEffect(() => update.current?.(target ?? null, side), [target, side])
  return enabled && <div ref={attach} className="run-dock" />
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

function ConversationSlot(props: ConversationPopoverProps) {
  const host = useRef<HTMLDivElement>(null)
  const mounted = useRef<ReturnType<typeof mountConversationPopover> | null>(null)
  const latest = useRef(props)
  latest.current = props
  useEffect(() => {
    let disposed = false
    const path = "/ui/sidebar-popover.js"
    void import(/* @vite-ignore */ path).then(module => {
      if (disposed || !host.current) return
      mounted.current = module.mountConversationPopover(host.current)
      mounted.current?.render(latest.current)
    }).catch(() => { if (!disposed && host.current) host.current.title = uiText("对话列表加载失败") })
    return () => { disposed = true; const current = mounted.current; mounted.current = null; queueMicrotask(() => current?.unmount()) }
  },[])
  useEffect(() => mounted.current?.render(props),[props])
  return <div ref={host} className="window-conversation-slot" />
}

function RemoteChrome(props: WindowChromeProps) {
  const runs = useRunDock(props.openRunResource,props.runTarget,"bottom")
  return <RemoteNavigation runs={runs} reader={props.activeView === "sessions"}
    back={() => props.canGoBack ? props.back?.() : props.navigate("runs")}
    list={!!props.conversationPopoverOpen} changeList={open => props.changeConversationPopover?.(open)}
    create={props.canCreateConversation ? () => props.createConversation?.("current") : undefined}/>
}

function WindowChrome(props: WindowChromeProps) {
  const toolbar = useRef<HTMLDivElement>(null)
  const botSlot = useRef<HTMLDivElement>(null)
  const historySlot = useRef<HTMLDivElement>(null)
  const destinationSlot = useRef<HTMLDivElement>(null)
  const drag = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  latest.current = props
  useLayoutEffect(() => {
    if (props.sidebarExpanded || props.compactSidebar || !toolbar.current || !drag.current) return
    return setupFloatingToolbar(toolbar.current,drag.current,props.toolbarPosition ?? null,
      p => latest.current.saveToolbarPosition?.(p),() => latest.current.changeConversationPopover?.(false))
  },[props.sidebarExpanded,props.compactSidebar,props.toolbarPosition])
  const dismiss = () => props.changeConversationPopover?.(false)
  const unread = props.assistantUnreadCount ?? 0
  const groupLabel = props.groupAction === "collapse" ? uiText("全部收起") : uiText("全部展开")
  const GroupIcon = props.groupAction === "collapse" ? ChevronDown : ChevronRight
  const assistant = "Nitra Bot"
  const assistantLabel = unread > 0 ? `${assistant} · ${uiText("{0} 条未读", unread)}` : assistant
  const settingsActive = props.activeView === "settings"
  const settingsLabel = uiText("设置")
  const searchLabel = uiText("搜索")
  const modifier = navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl+"
  const companionLabel = props.rightPanelOpen ? uiText("收起伴随面板") : uiText("展开伴随面板")
  const settingsButton = <button type="button" className="window-utility-button window-sidebar-settings"
    data-view="settings" aria-label={settingsLabel} aria-current={settingsActive ? "page" : undefined}
    disabled={!props.ready} onClick={() => { dismiss(); props.navigate(settingsActive ? "sessions" : "settings") }}>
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
  const floating = !props.sidebarExpanded
  const tooltipSide = floating ? "right" : "bottom"
  const mode = props.sidebarExpanded ? "docked" : props.compactSidebar ? "compact" : "floating"
  const [summary,report] = useState({minimal:false,waiting:0,status:undefined as string|undefined})
  const minimal = mode==="floating" && summary.minimal
  const floatLabel = mode === "floating" ? uiText("固定到左侧") : uiText("切换为悬浮工具栏")
  const selectMode = (next: SidebarMode) => props.setSidebarMode?.(next)
  const floatButton = <Tooltip>
    <TooltipTrigger asChild>
      <button type="button" className="window-utility-button sidebar-float-button" aria-label={floatLabel} disabled={mode === "floating" && props.canCompactSidebar === false}
        onClick={() => selectMode(mode === "floating" ? "compact" : "floating")}>
        {mode === "floating" ? <Pin aria-hidden="true" /> : <PinOff aria-hidden="true" />}
      </button>
    </TooltipTrigger>
    <TooltipContent side={floating ? "right" : "top"} className="window-header-tooltip">
      {floatLabel}{mode !== "floating" && (modifier === "⌘" ? " · ⌘⇧B" : " · Ctrl+Shift+B")}
    </TooltipContent>
  </Tooltip>
  const functions = <FunctionsSlot key={mode} historySlot={historySlot} history={props} botSlot={botSlot} unread={unread} destinationSlot={destinationSlot} report={report} rail={props.projectRail} avoid={props.avoid} setAvoid={props.setAvoid}
    environment={props.environment} search={props.search} assistantLabel={assistantLabel} canCreate={props.canCreateConversation} sidebarMode={mode} setSidebarMode={selectMode} canDock={props.canDockSidebar} canCompact={props.canCompactSidebar} side={tooltipSide} align="start" ready={props.ready} navigate={view => { dismiss(); props.navigate(view) }} activeView={props.activeView} />
  const actions = <div className="window-conversation-actions" role="group" aria-label={uiText("快捷操作")}>
    {!minimal && props.search && <Tooltip>
      <TooltipTrigger asChild><button type="button" className="window-utility-button" data-tool="search" aria-label={searchLabel} aria-controls={floating ? "globalSearch" : undefined}
        disabled={!props.ready} onClick={event => { dismiss(); props.search?.(event.currentTarget) }}>
        <Search aria-hidden="true" />
      </button></TooltipTrigger>
      <TooltipContent side={tooltipSide} className="window-header-tooltip">{searchLabel} · {modifier}K</TooltipContent>
    </Tooltip>}
    {props.createConversation && <Tooltip>
      <TooltipTrigger asChild><button type="button" className="window-utility-button" data-tool="new" aria-label={uiText("新建对话")}
        disabled={!props.canCreateConversation} onClick={() => { dismiss(); props.createConversation?.("current") }}>
        <SquarePen aria-hidden="true" />
      </button></TooltipTrigger>
      <TooltipContent side={tooltipSide} className="window-header-tooltip">{uiText("新建对话")}</TooltipContent>
    </Tooltip>}
  </div>
  const assistantButton = <Tooltip>
    <TooltipTrigger asChild>
      <button type="button" className="window-utility-button window-nav-item" data-view="assistant"
        aria-label={assistantLabel} aria-current={props.activeView === "assistant" ? "page" : undefined}
        disabled={!props.ready} onClick={() => { dismiss(); props.navigate("assistant") }}>
        <img src="/nitra.svg" alt="" className="window-nav-brand-icon" />
        <span className="window-nav-label">{assistant}</span>
        {unread > 0 && <span className="window-nav-badge" aria-hidden="true">{unread}</span>}
      </button>
    </TooltipTrigger>
    {!props.sidebarExpanded && <TooltipContent side={tooltipSide} className="window-header-tooltip">{assistantLabel}</TooltipContent>}
  </Tooltip>
  const usage = <AgentUsage load={loadSidebarNavigation} side={tooltipSide} align="start" key={JSON.stringify([props.environment, props.activeView])} environment={props.environment || "local"} expanded={!!props.sidebarExpanded} />
  const run = useRunDock(props.openRunResource && ((snapshot, focus) => {
    dismiss()
    props.openRunResource?.(snapshot,focus)
  }), props.runTarget, tooltipSide)
  return <TooltipProvider delayDuration={450}>
    {floating ? <div key="toolbar" ref={toolbar} data-density={props.compactSidebar ? "compact" : minimal ? "minimal" : "standard"} role="group" aria-label={props.compactSidebar ? uiText("导航") : uiText("悬浮工具栏")} className="window-header-row floating-toolbar" data-no-window-drag="" style={props.railStyle}
      onClickCapture={event => { if ((event.target as Element).closest(".floating-toolbar") && !(event.target as Element).closest(".window-conversations-trigger")) dismiss() }}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: The drag handle duplicates the keyboard-accessible Pin button on double-click. */}
      {!props.compactSidebar && <div ref={drag} onDoubleClick={() => props.canCompactSidebar && selectMode("compact")} className="floating-toolbar-drag" data-no-window-drag="" />}
      <div className="toolbar-actions-scroll">
        {props.compactSidebar ? <>
          <div className="floating-toolbar-group rail-activity">{assistantButton}{run}</div>
          <div className="floating-toolbar-group rail-destinations" ref={destinationSlot} />
        </> : functions}
        <div className="floating-toolbar-group rail-primary">{actions}
          <ConversationSlot filter={props.projectRail?.filter} dock={props.canDockSidebar ? () => selectMode("docked") : undefined} create={props.canCreateConversation ? () => props.createConversation?.("current") : undefined} status={summary.status} waiting={summary.waiting} list={props.conversationList} getScrollTop={props.navigationScrollTop} open={!!props.conversationPopoverOpen} change={props.changeConversationPopover || (() => {})} />
        </div>
        {props.compactSidebar ? functions : <div className="floating-toolbar-group rail-activity">{run}{!minimal && assistantButton}</div>}
        {!minimal && <div className="floating-toolbar-group toolbar-utilities">{props.compactSidebar && usage}<Tooltip><TooltipTrigger asChild>{settingsButton}</TooltipTrigger><TooltipContent side="right" className="window-header-tooltip">{settingsLabel}</TooltipContent></Tooltip></div>}
        {!minimal && <div className="floating-toolbar-group rail-modes">{floatButton}</div>}
      </div>
    </div> : <div role="group" aria-label={uiText("主导航")} className="window-header-row">
      <div className="window-header-leading"><div ref={historySlot} className="history-slot" /><div className="sidebar-drag-space" />{actions}
        <nav className="window-destinations" aria-label={uiText("主导航")}>
          <div className="sidebar-bot-row" ref={botSlot} />
          {run}{functions}
          <div className="sidebar-list-divider">
            {props.groupAction && <button type="button" className="window-utility-button" title={groupLabel}
              aria-label={groupLabel} onClick={props.toggleAllGroups}><GroupIcon aria-hidden="true"/></button>}
          </div>
        </nav>
      </div>
      <div className="window-sidebar-footer">{settingsButton}{companionButton}{usage}{floatButton}</div>
    </div>}
  </TooltipProvider>
}
export function renderChrome(container: HTMLElement, props: WindowChromeProps) {
  let root = roots.get(container)
  if (!root) { root = createRoot(container); roots.set(container, root) }
  flushSync(() => root.render(hostCapabilities.compactNavigation ? <RemoteChrome {...props}/> : <WindowChrome {...props} />))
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
