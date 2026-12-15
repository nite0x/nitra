import {useRef} from "react"
import {DropdownMenu} from "radix-ui"
import {positions, variants, normalize, type Preferences} from "./floating-geometry"
import {Gauge, Settings, Check, FolderGit2, Grid3X3, ListTodo, Ticket} from "lucide-react"
import {uiText} from "@/shared/i18n"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from "@/shared/ui/primitives/tooltip"

const destinations = [
  { view: "projects", label: "项目", Icon: FolderGit2 },
  { view: "issues", label: "Issues", Icon: Ticket },
  { view: "tasks", label: "任务", Icon: ListTodo },
] as const
export type MenuDestination = typeof destinations[number]["view"]
export interface FunctionsMenuProps {
  side: "left" | "right" | "bottom" | "top"
  align: "start" | "end"
  docking?: {
    pref: Preferences
    pinned: boolean
    setMode?: (mode: "docked" | "floating") => void
    expand?: () => void
    usage: (button: HTMLButtonElement) => void
    menu: boolean
    setMenu: (open: boolean) => void
    dock: (next: Preferences) => void
  }
  activeView?: string
  activeTaskCount?: number
  ready: boolean
  navigate: (view: MenuDestination | "settings") => void
}

function DockMenu({docking,side,align,navigate}: FunctionsMenuProps) {
  if (!docking) return null
  const {menu,setMenu,pref,dock,expand} = docking
  const labels = [uiText("左上角"),uiText("左侧居中"),uiText("左下角"),uiText("右上角"),uiText("右侧居中"),uiText("右下角")]
  const modes = [uiText("极简模式 Mini"),uiText("精简模式 Compact"),uiText("完整模式 Full")]
  return <DropdownMenu.Root modal={false} open={menu} onOpenChange={setMenu}>
    <DropdownMenu.Trigger asChild><span className="toolbar-menu-anchor" aria-hidden="true" /></DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content side={side} align={align} sideOffset={8} collisionPadding={6} className="shadcn-scope ui-menu-content toolbar-dock-menu" loop>
        {!docking.pinned && <>
        <DropdownMenu.Label>{uiText("展示模式")}</DropdownMenu.Label>
        <DropdownMenu.RadioGroup value={pref.variant}>
          {variants.map((variant,i) => <DropdownMenu.RadioItem className="ui-menu-item" value={variant} key={variant} onSelect={() => dock({...pref,variant})}>
            {modes[i]}<DropdownMenu.ItemIndicator><Check size={14} /></DropdownMenu.ItemIndicator>
          </DropdownMenu.RadioItem>)}
        </DropdownMenu.RadioGroup>
        <DropdownMenu.Separator />
        <DropdownMenu.Label>{uiText("停靠位置")}</DropdownMenu.Label>
        <DropdownMenu.RadioGroup value={pref.position}>
          {positions.map((position,i) => <DropdownMenu.RadioItem className="ui-menu-item" value={position} key={position} onSelect={() => dock({...pref,position})}>
            {labels[i]}<DropdownMenu.ItemIndicator><Check size={14} /></DropdownMenu.ItemIndicator>
          </DropdownMenu.RadioItem>)}
        </DropdownMenu.RadioGroup>
        <DropdownMenu.Separator />
        </>}
        <DropdownMenu.Item className="ui-menu-item" onSelect={expand}>{uiText("展开侧栏")}</DropdownMenu.Item>
        {docking.setMode && <DropdownMenu.Item className="ui-menu-item" onSelect={() => docking.setMode?.(docking.pinned ? "floating" : "docked")}>
          {docking.pinned ? uiText("悬浮显示") : uiText("固定在左侧")}
        </DropdownMenu.Item>}
        <DropdownMenu.Item className="ui-menu-item" onSelect={() => navigate("settings")}>{uiText("设置")}</DropdownMenu.Item>
        {!docking.pinned && <DropdownMenu.Item className="ui-menu-item" onSelect={() => dock(normalize())}>{uiText("恢复默认状态")}</DropdownMenu.Item>}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>
}

function FunctionsMenu(props: FunctionsMenuProps) {
  const grid = useRef<HTMLButtonElement>(null)
  const variant = props.docking?.pinned ? undefined : props.docking?.pref.variant
  const returningFocus = useRef(false)
  const menuLabel = uiText("全部功能")
  return <TooltipProvider delayDuration={450}>
    <DockMenu {...props} />
    {variant === "full" && destinations.map(({view,label,Icon}) => <Tooltip key={view}>
      <TooltipTrigger asChild><button type="button" className="window-utility-button" data-view={view}
        aria-label={uiText(label)} aria-current={props.activeView === view ? "page" : undefined}
        disabled={!props.ready} onClick={() => props.navigate(view)}>
        <Icon />{view === "tasks" && !!props.activeTaskCount && <span className="window-nav-badge">{props.activeTaskCount}</span>}
      </button></TooltipTrigger>
      <TooltipContent side={props.side} className="window-header-tooltip">{uiText(label)}</TooltipContent>
    </Tooltip>)}
    {(!variant || variant === "compact") && <DropdownMenu.Root modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenu.Trigger ref={grid} onFocus={event => {
            if (returningFocus.current) event.preventDefault()
          }} className="window-utility-button window-functions" disabled={!props.ready} aria-label={menuLabel}>
            <Grid3X3 aria-hidden="true" />
          </DropdownMenu.Trigger>
        </TooltipTrigger>
        <TooltipContent side={props.side} className="window-header-tooltip">{menuLabel}</TooltipContent>
      </Tooltip>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="shadcn-scope ui-menu-content window-functions-menu" side={props.side} align={props.align} sideOffset={props.side === "bottom" ? 5 : 10} collisionPadding={6} loop
          onCloseAutoFocus={() => {
            returningFocus.current = true
            queueMicrotask(() => { returningFocus.current = false })
          }}>
          {destinations.map(({view, label, Icon}) => {
            const count = view === "tasks" ? props.activeTaskCount ?? 0 : 0
            return <DropdownMenu.Item key={view} className="ui-menu-item" data-view={view}
              aria-current={props.activeView === view ? "page" : undefined} onSelect={() => props.navigate(view)}>
              <Icon size={14} aria-hidden="true" />
              <span className="window-nav-label">{uiText(label)}</span>
              {count > 0 && <span className="window-nav-badge" title={uiText("{0} 个进行中", count)}>{count}</span>}
            </DropdownMenu.Item>
          })}
          {props.docking && !props.docking.pinned && <>
            <DropdownMenu.Separator />
            <DropdownMenu.Item className="ui-menu-item" onSelect={() => props.navigate("settings")}><Settings size={14}/>{uiText("设置")}</DropdownMenu.Item>
            <DropdownMenu.Item className="ui-menu-item" onSelect={() => grid.current && props.docking?.usage(grid.current)}><Gauge size={14}/>{uiText("Agent 使用量")}</DropdownMenu.Item>
          </>}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>}
  </TooltipProvider>
}

export function mountFunctionsMenu(container: HTMLElement) {
  const root = createRecoverableRoot(container)
  return {
    render: (props: FunctionsMenuProps) => root.render(<FunctionsMenu {...props} />),
    unmount: () => root.unmount(),
  }
}
