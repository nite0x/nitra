// Avoid laying out distant Markdown tables and code blocks at every drag
// position. Keep their measured border boxes in the normal scrolling flow.
export function holdOffscreenMessages(viewport: HTMLElement, nodes: readonly HTMLElement[], heights?: WeakMap<Element, number>) {
  const win = viewport.ownerDocument.defaultView
  if (!win || nodes.length < 20 || typeof IntersectionObserver === "undefined") return
  const margin = Math.min(160, viewport.clientHeight / 3)
  const held = new Map<HTMLElement, {slot: Element, body: Element} | undefined>()
  const release = (node: HTMLElement) => {
    const parked = held.get(node)
    if (!held.delete(node)) return
    if (parked && node.contains(parked.slot)) parked.slot.append(parked.body)
    node.style.removeProperty("--chat-resize-block-size")
    node.removeAttribute("data-chat-resize-held")
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) {
      const node = entry.target as HTMLElement
      observer.unobserve(node)
      release(node)
    }
  }, {root: viewport, rootMargin: `${margin}px 0px`})
  const park = (nodes: readonly HTMLElement[]) => {
    const box = viewport.getBoundingClientRect()
    if (!box.height) return
    const selection = viewport.ownerDocument.getSelection()
    const ranges = selection && !selection.isCollapsed ? Array.from({length: selection.rangeCount}, (_, i) => selection.getRangeAt(i)) : []
    const sizes = new Map<HTMLElement, number>()
    // Message roots are ordered. Only probe the overscan boundaries and
    // rows without a measured size, leaving skipped content out of layout.
    const boundary = (edge: number, side: "top" | "bottom") => {
      let lo = 0, hi = nodes.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (nodes[mid].getBoundingClientRect()[side] <= edge) lo = mid + 1
        else hi = mid
      }
      return lo
    }
    const first = boundary(box.top - margin, "bottom")
    const end = boundary(box.bottom + margin, "top")
    const focused = viewport.ownerDocument.activeElement
    for (let i = 0; i < nodes.length; i++) {
      if (i >= first && i < end) continue
      const node = nodes[i]
      if (held.has(node) || node.contains(focused) || ranges.some(range => range.intersectsNode(node))) continue
      const height = heights?.get(node) || node.getBoundingClientRect().height
      if (height) sizes.set(node, height)
    }
    // Finish all geometry reads before changing styles.
    for (const [node, height] of sizes) {
      const slot = node.querySelector(":scope > [data-chat-body-slot]")
      const body = slot?.firstElementChild
      // Moving an iframe or a playing media element can interrupt its session.
      if (node.querySelector("iframe, audio, video, [popover], dialog[open]")) continue
      held.set(node, slot && body ? {slot, body} : undefined)
      body?.remove()
      node.style.setProperty("--chat-resize-block-size", `${height}px`)
      node.setAttribute("data-chat-resize-held", "")
      observer.observe(node)
    }
  }
  park(nodes)
  if (!held.size) { observer.disconnect(); return }
  let timer: number | undefined
  const pause = () => {
    win.clearTimeout(timer)
    timer = undefined
  }
  const flush = () => {
    pause()
    observer.disconnect()
    for (const node of held.keys()) release(node)
  }
  // Give the release frame to the divider. Restore distant Markdown in small
  // batches, leaving IntersectionObserver free to reveal any approaching row.
  const finish = (done: () => void) => {
    pause()
    const batch = () => {
      timer = undefined
      const deadline = win.performance.now() + 4
      let count = 0
      for (const node of held.keys()) {
        observer.unobserve(node)
        release(node)
        if (++count === 8 || win.performance.now() >= deadline) break
      }
      if (held.size) timer = win.setTimeout(batch, 16)
      else { observer.disconnect(); done() }
    }
    timer = win.setTimeout(batch, 32)
  }
  return {
    resume(nodes: readonly HTMLElement[]) { pause(); park(nodes) },
    finish,
    flush,
  }
}
