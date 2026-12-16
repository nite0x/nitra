import { useEffect, useLayoutEffect, useRef, type MouseEvent, type PointerEvent } from "react"
import { keyOf, type Run } from "./model"
import type { Batch } from "./board-model"
import type { Preferences } from "./preferences"

type Move = (from: Run, to: Run) => void

// Positions stay tied to run identities, never to the index of a filtered or refreshed list.
export function useCardDrag(groups: Batch[], pins: Preferences["pins"], move: Move) {
  const cancel = useRef<(() => void) | null>(null)
  const suppress = useRef(false)

  const commit = useRef(move)
  useLayoutEffect(() => { commit.current = move }, [move])
  useEffect(() => () => cancel.current?.(), [])

  function start(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || cancel.current) return
    suppress.current = false
    const button = event.currentTarget
    const source = button.closest<HTMLElement>(".rc-card")
    const grid = source?.parentElement
    const scroll = grid?.closest<HTMLElement>(".rc-scroll")
    if (!source || !grid || !scroll) return
    const group = groups.find(g => g.key === grid.dataset.group)
    if (!group) return
    const cards = Array.from(grid.querySelectorAll<HTMLElement>(".rc-card"))
    const from = cards.indexOf(source)
    const row = group.items[from]
    const fixed = pins.includes(keyOf(row))
    const id = event.pointerId
    const x = event.clientX, y = event.clientY
    let px = x, py = y, to = from, frame = 0
    let slots: DOMRect[] = []
    const top = scroll.scrollTop
    const listeners = new AbortController()
    const opts = { signal: listeners.signal }

    function clear() {
      cancelAnimationFrame(frame)
      listeners.abort()
      if (button.hasPointerCapture(id)) button.releasePointerCapture(id)
      if (slots.length) {
        grid?.removeAttribute("data-reordering")
        source?.removeAttribute("data-dragging")
        for (const card of cards) card.style.removeProperty("transform")
      }
      cancel.current = null
    }

    // A pointer capture also delivers pointerup outside the board. Test the actual
    // drop surface and current membership before accepting a reorder.
    const update = () => {
      if (!button.isConnected || grid.childElementCount !== cards.length) {
        clear()
        return
      }
      const area = scroll.getBoundingClientRect()
      const dy = scroll.scrollTop - top
      const surface = document.elementFromPoint(px, py)?.closest(".rc-grid")
      let index = from, distance = Infinity
      if (surface === grid) {
        slots.forEach((rect, i) => {
          const d = Math.hypot(rect.x + rect.width / 2 - px, rect.y + rect.height / 2 - py - dy)
          if (d < distance) {
            index = i
            distance = d
          }
        })
      }
      if (pins.includes(keyOf(group.items[index])) !== fixed) index = from
      source.style.transform = `translate3d(${px-x}px,${py-y+dy}px,0) rotate(-1deg)`
      if (index !== to) {
        to = index
        cards.forEach((card,i) => {
          if (i === from) return
          const dest = i > from && i <= to ? i - 1 : i < from && i >= to ? i + 1 : i
          card.style.transform = `translate(${slots[dest].x-slots[i].x}px,${slots[dest].y-slots[i].y}px)`
        })
      }
      if (px < area.left || px > area.right || py < area.top || py > area.bottom) return
      if (py < area.top + 30) scroll.scrollTop -= 9
      else if (py > area.bottom - 30) scroll.scrollTop += 9
    }
    const paint = () => {
      frame = 0
      const before = scroll.scrollTop
      update()
      if (cancel.current && before !== scroll.scrollTop) frame = requestAnimationFrame(paint)
    }
    const schedule = () => {
      if (!frame && slots.length) frame = requestAnimationFrame(paint)
    }
    button.setPointerCapture(id)
    cancel.current = clear
    window.addEventListener("pointermove", e => {
      if (e.pointerId !== id) return
      px = e.clientX
      py = e.clientY
      if (!slots.length) {
        if (Math.hypot(px - x, py - y) < 5) return
        slots = cards.map(card => card.getBoundingClientRect())
        grid.dataset.reordering = "true"
        source.dataset.dragging = "true"
        suppress.current = true
      }
      schedule()
    }, opts)
    window.addEventListener("pointerup", e => {
      if (e.pointerId !== id) return
      px = e.clientX
      py = e.clientY
      if (slots.length) update()
      if (!cancel.current) return
      clear()
      if (to === from || cards.some((card,i) => grid.children[i] !== card || card.dataset.pinned !== String(pins.includes(keyOf(group.items[i]))))) return
      commit.current(row,group.items[to])
    }, opts)
    window.addEventListener("pointercancel", clear, opts)
    button.addEventListener("lostpointercapture", clear, opts)
    scroll.addEventListener("scroll", schedule, opts)
    window.addEventListener("blur", clear, opts)
    window.addEventListener("resize", clear, opts)
    window.addEventListener("keydown", e => {
      if (e.key === "Escape") {
        e.preventDefault()
        clear()
      }
    }, {...opts, capture:true})
  }
  function clicked(event: MouseEvent<HTMLButtonElement>) {
    if (event.detail === 0 || !suppress.current) return true
    suppress.current = false
    return false
  }
  return { start, clicked }
}
