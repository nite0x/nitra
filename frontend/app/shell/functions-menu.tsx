import {HistoryControls,type HistoryProps} from "./history-controls"
import {useNavigationOverlay} from "@/shared/lib/navigation-overlay"
import {setupToolbarOrder} from "./toolbar-order"
import {createPortal} from "react-dom"
import {AgentUsage} from "@/features/conversations/usage/agent-usage"
import {mountUsageDetails} from "@/features/conversations/usage/usage-details"
import {useRailDensity} from "./rail-density"
import type {ProjectRailState} from "@/features/conversations/list/sidebar-controller"
import type {SidebarMode} from "./sidebar-layout"
import {useEffect, useRef, useState} from "react"
import {DropdownMenu} from "radix-ui"
import {Bot, ChevronsDownUp, ChevronRight, FolderGit2, LayoutGrid, ListTodo, Ticket} from "lucide-react"
import {uiText} from "@/shared/i18n"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"

const destinations = [
  { view: "projects", label: "项目", Icon: FolderGit2 },
  { view: "issues", label: "Issues", Icon: Ticket },
  { view: "tasks", label: "任务", Icon: ListTodo },
] as const
export type MenuDestination = typeof destinations[number]["view"]
export interface FunctionsMenuProps {
  botSlot?: React.RefObject<HTMLDivElement | null>
  unread?: number
  collapseAll?:()=>void
  historySlot?: React.RefObject<HTMLDivElement | null>
  history?: HistoryProps
  destinationSlot?: React.RefObject<HTMLDivElement | null>
  rail?: ProjectRailState
  report?: (summary:{minimal:boolean; waiting:number; status:string|undefined})=>void
  environment?:string
  assistantLabel?:string
  search?:(trigger:HTMLButtonElement)=>void
  avoid?:boolean
  setAvoid?:(value:boolean)=>void
  canCreate?: boolean
  sidebarMode?: SidebarMode
  setSidebarMode?: (mode: SidebarMode) => void
  canDock?: boolean
  canCompact?: boolean
  side: "left" | "right" | "bottom" | "top"
  align: "start" | "end"
  activeView?: string
  activeTaskCount?: number
  ready: boolean
  navigate: (view: MenuDestination | "settings" | "assistant" | "sessions") => void
}

function SidebarModeMenu({sidebarMode, setSidebarMode, canDock, canCompact,avoid,setAvoid}: FunctionsMenuProps) {
  const [point, setPoint] = useState<{x:number; y:number} | null>(null)
  useEffect(() => {
    const show = (event: MouseEvent) => {
      const target = event.target
      if (event.defaultPrevented || !(target instanceof Element)) return
      if (!target.closest(".sidebar-float-button")) {
        if (!target.closest(".floating-toolbar,#workspaceSharedList,.workhub-window-drag,.workspace-shared-list-resize")) return
        if (target.closest("button,a,input,textarea,[contenteditable],[role=button],[data-conversation-session],.session-item-menu")) return
      }
      event.preventDefault()
      setPoint({x:event.clientX, y:event.clientY})
    }
    document.addEventListener("contextmenu", show)
    return () => document.removeEventListener("contextmenu", show)
  }, [])
  if (!point) return null
  const mac = navigator.platform.startsWith("Mac")
  const items = [
    ["docked", uiText("宽侧栏"), canDock],
    ["compact", uiText("窄侧栏"), canCompact],
    ["floating", uiText("悬浮工具栏"), true],
  ] as const
  return <DropdownMenu.Root open modal={false} onOpenChange={open => { if (!open) setPoint(null) }}>
    <DropdownMenu.Trigger tabIndex={-1} aria-hidden="true" style={{position:"fixed",left:point.x,top:point.y,width:0,height:0,padding:0,border:0,pointerEvents:"none"}} />
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="shadcn-scope ui-menu-content window-functions-menu" align="start" collisionPadding={6}
        onCloseAutoFocus={event => event.preventDefault()} loop>
        <DropdownMenu.RadioGroup value={sidebarMode} onValueChange={value => setSidebarMode?.(value as SidebarMode)}>
          {items.map(([mode,label,available]) => <DropdownMenu.RadioItem className="ui-menu-item" key={mode} value={mode} disabled={available === false}>
            <span style={{width:14}}><DropdownMenu.ItemIndicator>✓</DropdownMenu.ItemIndicator></span>
            <span className="window-nav-label">{label}</span>
            {mode === "floating" ? (mac ? "⌘⇧B" : "Ctrl+Shift+B") :
              mode === (sidebarMode === "docked" ? "compact" : "docked") ? (mac ? "⌘B" : "Ctrl+B") : null}
          </DropdownMenu.RadioItem>)}
        </DropdownMenu.RadioGroup>
        {sidebarMode==="floating" && <AvoidItem avoid={avoid} setAvoid={setAvoid}/>}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>
}

function AvoidItem({avoid,setAvoid}:Pick<FunctionsMenuProps,"avoid"|"setAvoid">) {
  return <DropdownMenu.CheckboxItem className="ui-menu-item" checked={avoid!==false} onCheckedChange={checked => setAvoid?.(checked===true)}>
    <span style={{width:14}}><DropdownMenu.ItemIndicator>✓</DropdownMenu.ItemIndicator></span>{uiText("智能避让内容")}
  </DropdownMenu.CheckboxItem>
}
const loadUsage = async () => ({mountUsageDetails})
function FunctionsMenu(props: FunctionsMenuProps) {
  useEffect(() => {
    if (props.sidebarMode !== "docked") return setupToolbarOrder()
  }, [props.sidebarMode])
  const density = useRailDensity(props.sidebarMode ?? "docked",props.rail)
  const {minimal,waiting,status} = density
  const report = props.report
  useEffect(() => report?.({minimal,waiting,status}),[report,minimal,waiting,status])
  const [usage,setUsage] = useState<HTMLButtonElement|null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const hovering = useRef(false)
  const timer = useRef<number | undefined>(undefined)
  const cancelTimer = () => window.clearTimeout(timer.current)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  function changeOpen(next: boolean) {
    cancelTimer()
    hovering.current = false
    setOpen(next)
  }

  useNavigationOverlay("apps",open,() => changeOpen(false))
  function leave() {
    cancelTimer()
    // Allow the pointer to cross the gap to the portaled menu.
    if (hovering.current) timer.current = window.setTimeout(() => setOpen(false), 250)
  }

  // Radix forwards the mount focus hook but omits it from DropdownMenu.Content types.
  function preserveHoverFocus(event: {preventDefault: () => void}) {
    if (hovering.current) event.preventDefault()
  }
  const destinationSlot = props.destinationSlot?.current
  const focusHandlers = {onOpenAutoFocus: preserveHoverFocus, onCloseAutoFocus: preserveHoverFocus}

  return <>
    {props.sidebarMode === "docked" && props.botSlot?.current && createPortal(<>
      <button type="button" className="window-utility-button window-nav-item" data-view="assistant"
        aria-label={props.assistantLabel} aria-current={props.activeView === "assistant" ? "page" : undefined}
        disabled={!props.ready} onClick={() => props.navigate("assistant")}>
        <Bot aria-hidden="true"/><span className="window-nav-label">Nitra Bot</span>
        {!!props.unread && <span className="window-nav-badge" aria-hidden="true">{props.unread}</span>}
      </button>
      {props.collapseAll && <button type="button" className="window-utility-button" title={uiText("全部收起")}
        aria-label={uiText("全部收起")} onClick={props.collapseAll}><ChevronsDownUp aria-hidden="true"/></button>}
    </>,props.botSlot.current)}
    {props.sidebarMode === "docked" && props.historySlot?.current && createPortal(<HistoryControls {...props.history}/>,props.historySlot.current)}
    {props.sidebarMode === "compact" ? destinationSlot && createPortal(<>
      {destinations.map(({view,label,Icon}) => <button type="button" key={view} className="window-utility-button"
        data-view={view} aria-current={props.activeView===view ? "page" : undefined}
        title={uiText(label)} aria-label={uiText(label)} disabled={!props.ready} onClick={() => props.navigate(view)}>
        <Icon aria-hidden="true"/>
        {view==="tasks" && !!props.activeTaskCount && <span className="window-nav-badge">{props.activeTaskCount}</span>}
      </button>)}
    </>, destinationSlot) : <DropdownMenu.Root modal={false} open={open} onOpenChange={changeOpen}>
      <DropdownMenu.Trigger ref={trigger} className="window-utility-button window-functions" disabled={!props.ready} aria-label={uiText("更多应用")} aria-current={destinations.some(item => item.view === props.activeView) ? "page" : undefined}
        onPointerEnter={event => {
          if (event.pointerType !== "mouse" || event.buttons || !props.ready) return
          cancelTimer()
          if (!open) timer.current = window.setTimeout(() => {
            hovering.current = true
            setOpen(true)
          }, 200)
        }}
        onPointerLeave={leave}
        onClick={() => {
          if (props.sidebarMode === "floating") changeOpen(hovering.current || !open)
        }}
        onPointerDown={event => {
          if (props.sidebarMode === "floating" && event.button === 0 && !event.ctrlKey) {
            cancelTimer()
            event.preventDefault()
          } else if (open && hovering.current && event.button === 0 && !event.ctrlKey) {
            event.preventDefault()
            changeOpen(true)
          }
        }}>
        <LayoutGrid aria-hidden="true" />
        {props.sidebarMode === "docked" && <><span className="window-nav-label">{uiText("更多应用")}</span><ChevronRight aria-hidden="true"/></>}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="shadcn-scope ui-menu-content window-functions-menu" side="right" align={props.align} sideOffset={props.side === "bottom" ? 5 : 10} collisionPadding={6} loop
          onPointerEnter={cancelTimer} onPointerLeave={leave}
          {...focusHandlers}>
          {destinations.map(({view, label, Icon}) => {
            const count = view === "tasks" ? props.activeTaskCount ?? 0 : 0
            return <DropdownMenu.Item key={view} className="ui-menu-item" data-view={view}
              onPointerMove={preserveHoverFocus} onPointerLeave={preserveHoverFocus}
              aria-current={props.activeView === view ? "page" : undefined} onSelect={() => props.navigate(view)}>
              <Icon size={14} aria-hidden="true" />
              <span className="window-nav-label">{uiText(label)}</span>
              {count > 0 && <span className="window-nav-badge" title={uiText("{0} 个进行中", count)}>{count}</span>}
            </DropdownMenu.Item>
          })}
          {minimal && <>
            <DropdownMenu.Item className="ui-menu-item" onSelect={() => trigger.current && props.search?.(trigger.current)}>{uiText("搜索")}</DropdownMenu.Item>
            <DropdownMenu.Item className="ui-menu-item" onSelect={() => props.navigate("assistant")}>{props.assistantLabel}</DropdownMenu.Item>
            <DropdownMenu.Item className="ui-menu-item" onSelect={() => props.navigate(props.activeView==="settings" ? "sessions" : "settings")}>{uiText("设置")}</DropdownMenu.Item>
            <DropdownMenu.Item className="ui-menu-item" disabled={props.canCompact===false} onSelect={() => props.setSidebarMode?.("compact")}>{uiText("固定到左侧")}</DropdownMenu.Item>
            <DropdownMenu.Item className="ui-menu-item" disabled={props.canDock===false} onSelect={() => props.setSidebarMode?.("docked")}>{uiText("展开侧栏")}</DropdownMenu.Item>
          </>}
          {props.sidebarMode==="floating" && <>
            <DropdownMenu.Item className="ui-menu-item" onSelect={() => setUsage(trigger.current)}>{uiText("Agent 使用量")}</DropdownMenu.Item>
            <DropdownMenu.CheckboxItem className="ui-menu-item" checked={density.focus} onCheckedChange={density.toggleFocus}>
              <span style={{width:14}}><DropdownMenu.ItemIndicator>✓</DropdownMenu.ItemIndicator></span>{uiText("极简悬浮栏")}
            </DropdownMenu.CheckboxItem>
            <AvoidItem {...props}/>
          </>}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>}
    {usage && <AgentUsage anchorButton={usage} dismiss={setUsage} load={loadUsage} environment={props.environment || "local"} expanded={false} side="right"/>}
    {props.setSidebarMode && <SidebarModeMenu {...props} />}
  </>
}

export function mountFunctionsMenu(container: HTMLElement) {
  const root = createRecoverableRoot(container)
  return {
    render: (props: FunctionsMenuProps) => root.render(<FunctionsMenu {...props} />),
    unmount: () => root.unmount(),
  }
}
