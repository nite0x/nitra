import {useRef} from "react"
import {DropdownMenu} from "radix-ui"
import {FolderGit2, Grid3X3, ListTodo, Ticket} from "lucide-react"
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
  activeView?: string
  activeTaskCount?: number
  ready: boolean
  navigate: (view: MenuDestination | "settings") => void
}

function FunctionsMenu(props: FunctionsMenuProps) {
  const grid = useRef<HTMLButtonElement>(null)
  const returningFocus = useRef(false)
  const menuLabel = uiText("全部功能")
  return <TooltipProvider delayDuration={450}>
    <DropdownMenu.Root modal={false}>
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
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  </TooltipProvider>
}

export function mountFunctionsMenu(container: HTMLElement) {
  const root = createRecoverableRoot(container)
  return {
    render: (props: FunctionsMenuProps) => root.render(<FunctionsMenu {...props} />),
    unmount: () => root.unmount(),
  }
}
