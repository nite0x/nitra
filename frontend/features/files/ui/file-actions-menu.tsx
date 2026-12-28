import {MoreHorizontal} from "lucide-react"
import {useId, useRef, type ReactNode} from "react"
import {IconButton} from "@/shared/ui/actions/button"

const defaults = {
  type: "button", variant: "ghost", size: "sm", className: "justify-start font-normal", popoverTargetAction: "hide",
} as const

// Native popovers preserve delegated project actions inside the owning pane.
export function FileActionsMenu({label, className, children}: {
  label: string
  className?: string
  children: (item: typeof defaults & {popoverTarget: string}) => ReactNode
}) {
  const id = useId()
  const button = useRef<HTMLButtonElement>(null)
  return <>
    <IconButton ref={button} label={label} className={className} popoverTarget={id} size="icon-sm">
      <MoreHorizontal />
    </IconButton>
    <div id={id} popover="auto" className="viewer-menu ui-menu-content"
      onBeforeToggle={event => {
        if (event.newState !== "open" || !button.current) return
        const {top, right, bottom} = button.current.getBoundingClientRect()
        const below = window.innerHeight - bottom
        const above = below < 260 && top > below
        Object.assign(event.currentTarget.style, {
          right: `${Math.max(8, Math.min(window.innerWidth - right, window.innerWidth - 224))}px`,
          top: above ? "auto" : `${bottom + 4}px`,
          bottom: above ? `${window.innerHeight - top + 4}px` : "auto",
          maxHeight: `${Math.max(42, (above ? top : below) - 12)}px`,
        })
      }}>
      {children({...defaults, popoverTarget: id})}
    </div>
  </>
}
