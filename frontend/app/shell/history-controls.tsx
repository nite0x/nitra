import {ProjectIcon} from "@/shared/ui/resource-icons"
import {useEffect,useRef,useState} from "react"
import {DropdownMenu} from "radix-ui"
import {Activity,Bot,ChevronLeft,ChevronRight,MessagesSquare,Settings,Ticket,ListTodo,Terminal} from "lucide-react"
import {IconButton} from "@/shared/ui/actions/button"
import {useNavigationOverlay} from "@/shared/lib/navigation-overlay"
import {uiText} from "@/shared/i18n"

const icons = {runs:Activity,assistant:Bot,projects:ProjectIcon,issues:Ticket,settings:Settings,tasks:ListTodo,terminals:Terminal,sessions:MessagesSquare}
type Item = {index:number; title:string; kind:keyof typeof icons; project?:string}
export interface HistoryProps {
  historyItems?:(direction:number)=>Item[]
  goTo?:(index:number)=>void
  canGoBack?:boolean
  canGoForward?:boolean
  back?:()=>void
  forward?:()=>void
}
export function HistoryControls(props:HistoryProps) {
  const [direction,setDirection] = useState(0)
  const timer = useRef<number>(undefined)
  const held = useRef(false)
  const cancel = () => clearTimeout(timer.current)
  useEffect(() => () => clearTimeout(timer.current),[])
  useNavigationOverlay("history",!!direction,() => {cancel(); setDirection(0)})
  return <div className="navigation-history" data-no-window-drag="">
    {([-1,1] as const).map(step => {
      const back = step < 0
      const Arrow = back ? ChevronLeft : ChevronRight
      const open = direction === step
      const show = () => {cancel(); setDirection(step)}
      return <DropdownMenu.Root key={step} modal={false} open={open} onOpenChange={next => setDirection(next ? step : 0)}>
        <DropdownMenu.Trigger asChild>
          <IconButton className="window-utility-button" label={back ? uiText("后退") : uiText("前进")}
            disabled={back ? !props.canGoBack : !props.canGoForward}
            onPointerDown={event => {
              if (event.button !== 0) return
              event.preventDefault()
              held.current = false
              cancel()
              timer.current = window.setTimeout(() => {held.current = true; show()},400)
            }}
            onPointerUp={cancel} onPointerLeave={cancel} onPointerCancel={cancel}
            onContextMenu={event => {event.preventDefault(); show()}}
            onKeyDown={event => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault()
                if (!event.repeat) (back ? props.back : props.forward)?.()
              }
            }}
            onClick={event => {
              if (!held.current && !event.ctrlKey) (back ? props.back : props.forward)?.()
              held.current = false
            }}><Arrow size={16}/></IconButton>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content loop align="start" sideOffset={5} collisionPadding={8} className="shadcn-scope ui-menu-content navigation-history-menu">
            {open && props.historyItems?.(step).map(item => {
              const Icon = icons[item.kind] || MessagesSquare
              return <DropdownMenu.Item key={item.index} className="ui-menu-item" onSelect={() => props.goTo?.(item.index)}>
                <Icon size={15}/><span className="window-nav-label">{item.title}</span>
                {item.project && <small>{item.project}</small>}
              </DropdownMenu.Item>
            })}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    })}
  </div>
}
