// Keep the native scroll container and draw the draggable thumb above its edge.
export function setupOverlayScrollbar(viewport: HTMLElement, pane?: {
  align: (track: HTMLElement) => void
  bind: (show: () => void, leave: () => void, signal: AbortSignal) => void
  inside: boolean
}) {
  const track = viewport.ownerDocument.createElement("div")
  const thumb = track.appendChild(viewport.ownerDocument.createElement("div"))
  track.className = "overlay-scrollbar"
  track.setAttribute("aria-hidden", "true")
  viewport.after(track)
  viewport.setAttribute("data-overlay-scroll-viewport", "")

  let hideTimer: ReturnType<typeof setTimeout> | undefined
  let dragOffset: number | undefined
  const hide = () => {
    track.removeAttribute("data-visible")
  }
  const hideLater = () => {
    clearTimeout(hideTimer)
    if (dragOffset === undefined && !thumb.matches(":hover") && !pane?.inside) hideTimer = setTimeout(hide, 800)
  }
  const measure = () => {
    const {clientHeight, scrollHeight, scrollTop} = viewport
    const range = scrollHeight - clientHeight
    const height = track.clientHeight
    const size = range > 0 ? Math.min(height, Math.max(22, height * clientHeight / scrollHeight)) : height
    return {range, size, travel: height - size, scrollTop}
  }
  const update = () => {
    pane?.align(track)
    const {range, size, travel, scrollTop} = measure()
    if (range <= 0 || travel <= 0) {
      hide()
      return false
    }
    thumb.style.height = `${size}px`
    thumb.style.transform = `translateY(${Math.min(1, Math.max(0, scrollTop / range)) * travel}px)`
    return true
  }
  const refresh = () => {
    if (track.hasAttribute("data-visible")) update()
  }
  const listeners = new AbortController()
  const {signal} = listeners
  const show = () => {
    if (!update()) return
    track.setAttribute("data-visible", "")
    hideLater()
  }
  pane?.bind(show, hideLater, signal)
  viewport.addEventListener("scroll", show, {passive: true, signal})
  thumb.addEventListener("pointerenter", () => clearTimeout(hideTimer), {signal})
  thumb.addEventListener("pointerleave", hideLater, {signal})
  thumb.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !event.isPrimary) return
    event.preventDefault()
    dragOffset = event.clientY - thumb.getBoundingClientRect().top
    thumb.setPointerCapture(event.pointerId)
    clearTimeout(hideTimer)
  }, {signal})
  thumb.addEventListener("pointermove", event => {
    if (dragOffset === undefined || !thumb.hasPointerCapture(event.pointerId)) return
    const {range, travel} = measure()
    if (travel > 0) viewport.scrollTo({top: (event.clientY - track.getBoundingClientRect().top - dragOffset) * range / travel, behavior: "instant"})
  }, {signal})
  thumb.addEventListener("lostpointercapture", () => {
    dragOffset = undefined
    hideLater()
  }, {signal})
  thumb.addEventListener("wheel", event => {
    event.preventDefault()
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? viewport.clientHeight : event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1
    viewport.scrollBy({top: event.deltaY * unit, behavior: "instant"})
  }, {passive: false, signal})
  const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(refresh)
  resize?.observe(pane ? viewport : track)
  const content = new MutationObserver(refresh)
  content.observe(viewport, {childList: true, subtree: true, characterData: true, attributes: !!pane})

  return () => {
    listeners.abort()
    clearTimeout(hideTimer)
    resize?.disconnect()
    content.disconnect()
    track.remove()
    viewport.removeAttribute("data-overlay-scroll-viewport")
  }
}

// Panes can share a parent with headers, filters or a commit form.
export function setupPaneScrollbar(viewport: HTMLElement | null) {
  if (!viewport) return
  return setupOverlayScrollbar(viewport, {
    inside: false,
    bind(show, leave, signal) {
      if (!viewport.matches(".browser-files,.resource-list-scroll,.task-resource-list,.project-worktree-scroll,.git-sections")) return
      viewport.addEventListener("pointerenter", event => {
        if (event.pointerType === "touch") return
        this.inside = true
        show()
      }, {signal})
      viewport.addEventListener("pointerleave", () => {
        this.inside = false
        leave()
      }, {signal})
    },
    align(track) {
      const top = viewport.offsetTop
      const left = viewport.offsetLeft + viewport.offsetWidth - track.offsetWidth
      const height = viewport.offsetHeight
      track.style.top = top + "px"
      track.style.left = left + "px"
      track.style.height = height + "px"
    },
  })
}
