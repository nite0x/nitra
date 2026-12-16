import type {SidebarMode} from "./sidebar-layout"
import {useEffect, useRef, useState} from "react"
import {DropdownMenu} from "radix-ui"
import {FolderGit2, LayoutGrid, ListTodo, Ticket} from "lucide-react"
import {uiText} from "@/shared/i18n"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"

const destinations = [
  { view: "projects", label: "项目", Icon: FolderGit2 },
  { view: "issues", label: "Issues", Icon: Ticket },
  { view: "tasks", label: "任务", Icon: ListTodo },
] as const
export type MenuDestination = typeof destinations[number]["view"]
export interface FunctionsMenuProps {
  sidebarMode?: SidebarMode
  setSidebarMode?: (mode: SidebarMode) => void
  canDock?: boolean
  canCompact?: boolean
  side: "left" | "right" | "bottom" | "top"
  align: "start" | "end"
  activeView?: string
  activeTaskCount?: number
  ready: boolean
  navigate: (view: MenuDestination | "settings") => void
}

function SidebarModeMenu({sidebarMode, setSidebarMode, canDock, canCompact}: FunctionsMenuProps) {
  const [point, setPoint] = useState<{x:number; y:number} | null>(null)
  useEffect(() => {
    const show = (event: MouseEvent) => {
      const target = event.target
      if (event.defaultPrevented || !(target instanceof Element)) return
      if (!target.closest(".sidebar-mode-button")) {
        if (!target.closest("#workspaceSharedList,.workhub-window-drag,.workspace-shared-list-resize")) return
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
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>
}

function FunctionsMenu(props: FunctionsMenuProps) {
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

  function leave() {
    cancelTimer()
    // Allow the pointer to cross the gap to the portaled menu.
    if (hovering.current) timer.current = window.setTimeout(() => setOpen(false), 200)
  }

  // Radix forwards the mount focus hook but omits it from DropdownMenu.Content types.
  function preserveHoverFocus(event: {preventDefault: () => void}) {
    if (hovering.current) event.preventDefault()
  }
  const focusHandlers = {onOpenAutoFocus: preserveHoverFocus, onCloseAutoFocus: preserveHoverFocus}

  return <>
    <DropdownMenu.Root modal={false} open={open} onOpenChange={changeOpen}>
      <DropdownMenu.Trigger className="window-utility-button window-functions" disabled={!props.ready} aria-label={uiText("全部功能")}
        onPointerEnter={event => {
          if (event.pointerType !== "mouse" || event.buttons || !props.ready) return
          cancelTimer()
          if (!open) timer.current = window.setTimeout(() => {
            hovering.current = true
            setOpen(true)
          }, 120)
        }}
        onPointerLeave={leave}
        onPointerDown={event => {
          if (open && hovering.current && event.button === 0 && !event.ctrlKey) {
            event.preventDefault()
            changeOpen(true)
          }
        }}>
        <LayoutGrid aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="shadcn-scope ui-menu-content window-functions-menu" side={props.side} align={props.align} sideOffset={props.side === "bottom" ? 5 : 10} collisionPadding={6} loop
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
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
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
