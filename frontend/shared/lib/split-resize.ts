import {createResizeFrame, onResizeWindowBlur} from "./resize-frame"

interface SplitOptions {
  handle: HTMLElement; container: HTMLElement; panel: HTMLElement
  axis: "x" | "y"; direction?: number
  bounds: () => {min: number; max: number} | null
  measure?: () => number
  pointerSize?: (raw: number, previous: number, pointer: PointerEvent) => number
  keyboardSize?: (size: number, key: string) => number
  resize: (size: number) => void
  commitUnchanged?: () => boolean
  commit?: () => void
  cancelOnBlur?: boolean
  beforePointer?: (pointer: PointerEvent) => void
  before?: () => void
  after?: () => void
}

/** Native splitter for stable reading surfaces; pointer and keyboard share bounds. */
export function setupSplitResize(options: SplitOptions) {
  const {handle, container, panel, axis} = options
  const document = handle.ownerDocument
  const window = document.defaultView
  if (!window) return () => {}
  let drag: {pointer: PointerEvent; id: number; start: number; size: number; bounds: {min: number; max: number}; applied: number} | undefined
  const measure = options.measure ?? (() => panel.getBoundingClientRect()[axis === "x" ? "width" : "height"])
  const coordinate = (event: PointerEvent) => axis === "x" ? event.clientX : event.clientY
  function sync() {
    const bounds = options.bounds()
    if (!bounds && drag) finish(undefined, false)
    if (bounds && drag) { drag.bounds = bounds; return }
    if (!bounds) return
    handle.setAttribute("aria-valuemin", String(Math.round(bounds.min)))
    handle.setAttribute("aria-valuemax", String(Math.round(bounds.max)))
    handle.setAttribute("aria-valuenow", String(Math.round(measure())))
  }
  const paint = (size: number) => {
    options.resize(size)
    handle.setAttribute("aria-valuenow", String(size))
  }
  const frames = createResizeFrame(window, value => {
    if (!drag) return
    const next = options.pointerSize?.(value, drag.applied, drag.pointer) ?? Math.round(Math.max(drag.bounds.min, Math.min(drag.bounds.max, value)))
    if (drag.applied === next) return
    drag.applied = next
    paint(next)
  })
  function finish(event?: {pointerId?: number}, commit = true) {
    if (!drag || event?.pointerId != null && event.pointerId !== drag.id) return
    if (commit) frames.flush()
    else frames.cancel()
    const current = drag
    drag = undefined
    if (!commit && current.applied !== current.size) paint(current.size)
    container.removeAttribute("data-split-resizing")
    if (handle.hasPointerCapture?.(current.id)) handle.releasePointerCapture(current.id)
    if (commit && (current.applied !== current.size || options.commitUnchanged?.())) options.commit?.()
    options.after?.()
  }
  const down = (event: PointerEvent) => {
    const bounds = options.bounds()
    if (event.button !== 0 || drag || !bounds) return
    event.preventDefault(); options.before?.()
    const size = Math.round(measure())
    options.beforePointer?.(event)
    handle.focus({preventScroll:true})
    drag = {pointer:event, id:event.pointerId, start:coordinate(event), size, bounds, applied:size}
    container.dataset.splitResizing = axis
    handle.setPointerCapture?.(event.pointerId)
  }
  const move = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return
    drag.pointer = event
    frames.set(drag.size + (coordinate(event) - drag.start) * (options.direction || 1))
  }
  const keys = (event: KeyboardEvent) => {
    const previous = axis === "x" ? "ArrowLeft" : "ArrowUp"
    const next = axis === "x" ? "ArrowRight" : "ArrowDown"
    const bounds = options.bounds()
    if (drag || !bounds || ![previous,next,"Home","End"].includes(event.key)) return
    event.preventDefault(); options.before?.()
    const delta = (event.key === previous ? -1 : 1) * (options.direction || 1) * (event.shiftKey ? 40 : 10)
    const size = event.key === "Home" ? bounds.min : event.key === "End" ? bounds.max : measure() + delta
    paint(options.keyboardSize?.(size, event.key) ?? Math.round(Math.max(bounds.min, Math.min(bounds.max, size))))
    options.commit?.(); options.after?.()
  }
  const end = (event: Event) => {
    const pointer = event as PointerEvent
    if (event.type === "pointerup" && drag && drag.id === pointer.pointerId) move(pointer)
    finish(pointer, event.type === "pointerup")
  }
  const cancelOnEscape = (event: KeyboardEvent) => {
    if (drag && event.key === "Escape") {
      event.preventDefault()
      event.stopImmediatePropagation()
      finish(undefined, false)
    }
  }
  window.addEventListener("keydown", cancelOnEscape, true)
  const cancel = () => finish(undefined, false)
  const disposeBlur = onResizeWindowBlur(document, () => !!drag && !!handle.hasPointerCapture?.(drag.id), cancel)
  if (options.cancelOnBlur) {
    window.addEventListener("blur", cancel)
    window.addEventListener("resize", cancel)
  }
  handle.addEventListener("pointerdown", down)
  handle.addEventListener("keydown", keys)
  document.addEventListener("pointermove", move)
  for (const type of ["pointerup","pointercancel","lostpointercapture"]) document.addEventListener(type,end)
  window.addEventListener("resize",sync)
  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(sync)
  observer?.observe(container); observer?.observe(panel)
  sync()
  return () => {
    finish(undefined, false); observer?.disconnect()
    handle.removeEventListener("pointerdown",down); handle.removeEventListener("keydown",keys)
    document.removeEventListener("pointermove",move)
    for (const type of ["pointerup","pointercancel","lostpointercapture"]) document.removeEventListener(type,end)
    window.removeEventListener("keydown", cancelOnEscape, true)
    window.removeEventListener("blur", cancel)
    window.removeEventListener("resize", cancel)
    disposeBlur()
    window.removeEventListener("resize",sync)
  }
}
