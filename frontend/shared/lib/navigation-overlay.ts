import {useLayoutEffect, useRef} from "react"

// Shell islands and Run Center live in separate bundles and React roots.
const eventName = "nitra:navigation-overlay"
export function dismissNavigationOverlays() {
  window.dispatchEvent(new CustomEvent(eventName))
}

export function useNavigationOverlay(name:string, open:boolean, dismiss:()=>void) {
  const latest = useRef(dismiss)
  latest.current = dismiss
  useLayoutEffect(() => {
    const receive = (event: Event) => {
      if ((event as CustomEvent).detail !== name) latest.current()
    }
    window.addEventListener(eventName,receive)
    return () => window.removeEventListener(eventName,receive)
  },[name])
  useLayoutEffect(() => {
    if (open) window.dispatchEvent(new CustomEvent(eventName,{detail:name}))
  },[name,open])
}

export function previewSide(button: HTMLElement | null): "left"|"right"|"top"|"bottom" {
  switch (button?.closest<HTMLElement>(".floating-toolbar")?.dataset.edge) {
    case "top": return "bottom"
    case "bottom": return "top"
    case "right": return "left"
    default: return "right"
  }
}

export function previewBusy() {
  return !!document.querySelector('body[data-pane-dragging],dialog[open],[role=menu][data-state=open]:not(.window-functions-menu),[role=listbox][data-state=open],.floating-toolbar:is([data-dragging],[data-sorting]),.sidebar-conversation-popover details[open],.rc-preview :is([data-dragging],.rc-card-tools [aria-expanded=true])')
}

export function previewInUse() {
  return previewBusy() || !!document.querySelector(".sidebar-conversation-popover:focus-within,.rc-preview:focus-within,.rc-preview .rc-card-decision:not(.rc-card-prompt)")
}
