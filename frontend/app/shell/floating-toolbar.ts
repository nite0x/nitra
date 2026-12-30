import {createResizeFrame} from "@/shared/lib/resize-frame"
import {fitToolbar, SIDEBAR_LAYOUT, snapToolbar, toolbarTarget, type ToolbarPosition} from "./sidebar-layout"

/** Geometry belongs to the toolbar; the retained list has no independent geometry. */
export function setupFloatingToolbar(toolbar: HTMLElement, handle: HTMLElement, saved: ToolbarPosition | null, save: (position: ToolbarPosition) => void, close: () => void) {
  const win = toolbar.ownerDocument.defaultView!
  const viewport = () => ({
    width:win.innerWidth, height:win.innerHeight,
    top:(parseFloat(win.getComputedStyle(toolbar).getPropertyValue("--panel-header-height")) || 0) + 12,
  })
  // Older layouts stored the top-left corner within the toolbar's travel range.
  let anchor = saved?.anchor ?? (saved ? snapToolbar(saved, {
    width:win.innerWidth-SIDEBAR_LAYOUT.toolbarWidth, height:win.innerHeight-toolbar.offsetHeight,
  }) : "top-left")
  let drag: {id:number; x:number; y:number; start:ToolbarPosition; pending:ToolbarPosition} | undefined
  const fit = (p: ToolbarPosition) => {
    const area = viewport()
    const top = area.top
    const maximum = `${Math.max(0,area.height - top - SIDEBAR_LAYOUT.margin)}px`
    if (toolbar.style.maxHeight !== maximum) toolbar.style.maxHeight = maximum
    return fitToolbar(p,area,toolbar.offsetHeight,toolbar.offsetWidth)
  }
  const paint = (p: ToolbarPosition) => {
    toolbar.dataset.edge = anchor.split("-").pop()
    toolbar.style.left = `${p.x}px`
    toolbar.style.top = `${p.y}px`
  }
  const placement = () => {
    toolbar.toggleAttribute("data-horizontal",anchor === "top" || anchor === "bottom")
    return fit(toolbarTarget(anchor,viewport(),toolbar.offsetHeight,toolbar.offsetWidth))
  }
  const update = () => { if (!drag) paint(placement()) }
  const frame = createResizeFrame(win, () => {
    if (!drag) return
    toolbar.dataset.dragging = ""
    paint(fit(drag.pending))
  })
  const finish = (event?: PointerEvent) => {
    if (!drag) return
    const current = drag
    frame.cancel()
    drag = undefined
    if (handle.hasPointerCapture?.(current.id)) handle.releasePointerCapture(current.id)
    delete toolbar.dataset.dragging
    if (!event || Math.hypot(event.clientX-current.x,event.clientY-current.y) < 4) {
      update()
      return
    }
    anchor = snapToolbar({x:event.clientX,y:event.clientY},viewport(),anchor)
    const position = placement()
    paint(position)
    save({...position,anchor})
  }
  const down = (event: PointerEvent) => {
    if (event.button !== 0 || drag) return
    event.preventDefault()
    close()
    const box = toolbar.getBoundingClientRect()
    const start = {x:box.left,y:box.top}
    drag = {id:event.pointerId,x:event.clientX,y:event.clientY,start,pending:start}
    handle.setPointerCapture?.(event.pointerId)
  }
  const move = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId) return
    drag.pending = {x:drag.start.x+event.clientX-drag.x,y:drag.start.y+event.clientY-drag.y}
    frame.set(event.clientX)
  }
  const up = (event: PointerEvent) => { if (drag?.id === event.pointerId) finish(event) }
  const cancel = () => finish()
  const key = (event: KeyboardEvent) => { if (drag && event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); cancel() } }
  const resize = () => { cancel(); update() }
  handle.addEventListener("pointerdown",down)
  handle.addEventListener("pointermove",move)
  handle.addEventListener("pointerup",up)
  handle.addEventListener("pointercancel",cancel)
  handle.addEventListener("lostpointercapture",cancel)
  win.addEventListener("keydown",key,true)
  win.addEventListener("blur",cancel)
  win.addEventListener("resize",resize)
  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update)
  observer?.observe(toolbar)
  update()
  if (saved && !saved.anchor) save({...placement(),anchor})
  return () => {
    cancel(); observer?.disconnect()
    delete toolbar.dataset.dragging
    handle.removeEventListener("pointerdown",down)
    handle.removeEventListener("pointermove",move)
    handle.removeEventListener("pointerup",up)
    handle.removeEventListener("pointercancel",cancel)
    handle.removeEventListener("lostpointercapture",cancel)
    win.removeEventListener("keydown",key,true)
    win.removeEventListener("blur",cancel)
    win.removeEventListener("resize",resize)
  }
}
