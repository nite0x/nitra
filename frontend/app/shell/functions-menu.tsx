import {HistoryControls,type HistoryProps} from "./history-controls"
import {previewInUse,previewSide,useNavigationOverlay} from "@/shared/lib/navigation-overlay"
import {setupToolbarOrder} from "./toolbar-order"
import {createPortal} from "react-dom"
import {AgentUsage} from "@/features/conversations/usage/agent-usage"
import {mountUsageDetails} from "@/features/conversations/usage/usage-details"
import type {useRailDensity} from "./rail-density"
import type {SidebarMode} from "./sidebar-layout"
import {useEffect, useRef, useState} from "react"
import {DropdownMenu} from "radix-ui"
import {Bot, ChevronRight, FolderGit2, LayoutGrid, Ticket} from "lucide-react"
import {uiText} from "@/shared/i18n"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"

const destinations = [
  { view: "projects", label: "项目", Icon: FolderGit2 },
  { view: "issues", label: "Issues", Icon: Ticket },
] as const
export type MenuDestination = typeof destinations[number]["view"]
export interface FunctionsMenuProps {
  botSlot?: React.RefObject<HTMLDivElement | null>
  unread?: number
  historySlot?: React.RefObject<HTMLDivElement | null>
  history?: HistoryProps
  density: ReturnType<typeof useRailDensity>
  environment?:string
  assistantLabel?:string
  search?:(trigger:HTMLButtonElement)=>void
  avoid?:boolean
  setAvoid?:(value:boolean)=>void
  sidebarMode: SidebarMode
  setSidebarMode?: (mode: SidebarMode) => void
  canDock?: boolean
  side: "left" | "right" | "bottom" | "top"
  align: "start" | "end"
  activeView?: string
  ready: boolean
  navigate: (view: MenuDestination | "settings" | "assistant" | "sessions") => void
}

function SidebarModeMenu({sidebarMode, setSidebarMode, canDock,avoid,setAvoid}: FunctionsMenuProps) {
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
    ["floating", uiText("悬浮工具栏"), true],
  ] as const
  return <DropdownMenu.Root open modal={false} onOpenChange={open => { if (!open) setPoint(null) }}>
    {createPortal(<DropdownMenu.Trigger tabIndex={-1} aria-hidden="true" style={{position:"fixed",left:point.x,top:point.y,width:0,height:0,padding:0,border:0,pointerEvents:"none"}} />,document.body)}
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="shadcn-scope ui-menu-content window-functions-menu" align="start" collisionPadding={6}
        onCloseAutoFocus={event => event.preventDefault()} loop>
        <DropdownMenu.RadioGroup value={sidebarMode} onValueChange={value => setSidebarMode?.(value as SidebarMode)}>
          {items.map(([mode,label,available]) => <DropdownMenu.RadioItem className="ui-menu-item" key={mode} value={mode} disabled={available === false}>
            <span style={{width:14}}><DropdownMenu.ItemIndicator>✓</DropdownMenu.ItemIndicator></span>
            <span className="window-nav-label">{label}</span>
            {mode !== sidebarMode && (mac ? "⌘B" : "Ctrl+B")}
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
  const {density} = props
  const {minimal} = density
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
  const focusHandlers = {onOpenAutoFocus: preserveHoverFocus, onCloseAutoFocus: preserveHoverFocus}

  return <>
    {props.sidebarMode === "docked" && props.botSlot?.current && createPortal(
      <button type="button" className="window-utility-button window-nav-item" data-view="assistant"
        aria-label={props.assistantLabel} aria-current={props.activeView === "assistant" ? "page" : undefined}
        disabled={!props.ready} onClick={() => props.navigate("assistant")}>
        <Bot aria-hidden="true"/><span className="window-nav-label">Nitra Bot</span>
        {!!props.unread && <span className="window-nav-badge" aria-hidden="true">{props.unread}</span>}
      </button>, props.botSlot.current)}
    {props.sidebarMode === "docked" && props.historySlot?.current && createPortal(<HistoryControls {...props.history}/>,props.historySlot.current)}
    <DropdownMenu.Root modal={false} open={open} onOpenChange={changeOpen}>
      <DropdownMenu.Trigger ref={trigger} title={uiText("更多应用")} className="window-utility-button window-functions" disabled={!props.ready} aria-label={uiText("更多应用")} aria-current={destinations.some(item => item.view === props.activeView) ? "page" : undefined}
        onPointerEnter={event => {
          if (event.pointerType !== "mouse" || event.buttons || !props.ready) return
          cancelTimer()
          if (!open) timer.current = window.setTimeout(() => {
            if (previewInUse()) return
            hovering.current = true
            setOpen(true)
          }, 200)
        }}
        onPointerLeave={leave}
        onClick={() => {
          if (props.sidebarMode !== "docked") changeOpen(hovering.current || !open)
        }}
        onPointerDown={event => {
          if (props.sidebarMode !== "docked" && event.button === 0 && !event.ctrlKey) {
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
        <DropdownMenu.Content className="shadcn-scope ui-menu-content window-functions-menu" side={previewSide(trigger.current)} align={props.align} sideOffset={props.side === "bottom" ? 5 : 10} collisionPadding={6} loop
          onPointerEnter={cancelTimer} onPointerLeave={leave}
          {...focusHandlers}>
          {destinations.map(({view, label, Icon}) => {
            return <DropdownMenu.Item key={view} className="ui-menu-item" data-view={view}
              onPointerMove={preserveHoverFocus} onPointerLeave={preserveHoverFocus}
              aria-current={props.activeView === view ? "page" : undefined} onSelect={() => props.navigate(view)}>
              <Icon size={14} aria-hidden="true" />
              <span className="window-nav-label">{uiText(label)}</span>
            </DropdownMenu.Item>
          })}
          {minimal && <>
            <DropdownMenu.Item className="ui-menu-item" onSelect={() => trigger.current && props.search?.(trigger.current)}>{uiText("搜索")}</DropdownMenu.Item>
            <DropdownMenu.Item className="ui-menu-item" onSelect={() => props.navigate("assistant")}>{props.assistantLabel}</DropdownMenu.Item>
            <DropdownMenu.Item className="ui-menu-item" onSelect={() => props.navigate(props.activeView==="settings" ? "sessions" : "settings")}>{uiText("设置")}</DropdownMenu.Item>
            <DropdownMenu.Item className="ui-menu-item" disabled={props.canDock===false} onSelect={() => props.setSidebarMode?.("docked")}>{uiText("固定侧边栏")}</DropdownMenu.Item>
          </>}
          {props.sidebarMode!=="docked" && <>
            <DropdownMenu.Item className="ui-menu-item" onSelect={() => setUsage(trigger.current)}>{uiText("Agent 使用量")}</DropdownMenu.Item>
            <DropdownMenu.CheckboxItem className="ui-menu-item" checked={density.focus} onCheckedChange={density.toggleFocus}>
              <span style={{width:14}}><DropdownMenu.ItemIndicator>✓</DropdownMenu.ItemIndicator></span>{uiText("极简悬浮栏")}
            </DropdownMenu.CheckboxItem>
            <AvoidItem {...props}/>
          </>}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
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
