import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { boardRows, keyOf, phase, type Run } from "./model"
import { parentManaged } from "./relations"

// One wake-up for the entire board. Keep the absolute server deadline even
// while a menu, keyboard user, drag or inspector still owns the card.
export function nextExpiry(rows: Run[], now: number) {
  let next = Infinity
  for (const row of rows) {
    if (row.visible_until && row.visible_until > now && !row.pinned_at && phase(row) === "ended")
      next = Math.min(next, row.visible_until)
  }
  return next
}

function interactions() {
  const cards = document.querySelectorAll<HTMLElement>([
    ".rc-card:is(:hover,:focus-within,[data-dragging],:has([aria-expanded=true])) > .rc-row",
    ".rc-grid[data-reordering] > .rc-card > .rc-row",
    ".rc-batch:has(h3 [aria-haspopup][aria-expanded=true]) .rc-row",
  ].join(","))
  return new Set(Array.from(cards,node => node.dataset.key))
}

export function useBoardRows(feed: Run[], detail: string, selected: string) {
  const [,invalidate] = useState(0)
  const prior = useRef<Run[]>([])
  const now = Date.now()/1000
  const rows = boardRows(feed.filter(row => !row.historical), now)
  const next = nextExpiry(rows,now)
  const ids = new Set(rows.map(keyOf))
  let held = false
  let active: ReturnType<typeof interactions> | undefined
  for (const row of prior.current) {
    if (!row.visible_until || row.visible_until > now || row.pinned_at || ids.has(keyOf(row))) continue
    active ??= interactions()
    const reading = selected === keyOf(row) && Array.from(document.querySelectorAll<HTMLElement>("[data-turn-summary]"))
      .some(el => el.dataset.runId === row.id && el.getClientRects().length && !el.closest('[inert],[aria-hidden=true]'))
    if (reading || detail === keyOf(row) || active.has(keyOf(row))) {
      rows.push(row)
      held = true
    }
  }
  useLayoutEffect(() => { prior.current = rows })
  useEffect(() => {
    const wake = () => invalidate(n => n+1)
    const timer = Number.isFinite(next) ? window.setTimeout(wake,Math.max(0,next*1000-Date.now())) : undefined
    const controller = new AbortController()
    const opts = {signal:controller.signal}
    document.addEventListener("visibilitychange",wake,opts)
    window.addEventListener("focus",wake,opts)
    window.addEventListener("pageshow",wake,opts)
    let frame = 0
    if (held) {
      const check = () => {
        if (!frame) frame = requestAnimationFrame(() => {frame = 0; wake()})
      }
      for (const event of ["pointerout","focusout","pointerup","pointercancel","keydown","click"])
        document.addEventListener(event,check,{...opts,capture:true})
    }
    return () => { clearTimeout(timer); cancelAnimationFrame(frame); controller.abort() }
  },[next,held])
  return parentManaged(rows)
}

export function pinTarget(key:string) {
  try {
    const parsed = JSON.parse(key)
    if (!Array.isArray(parsed) || parsed.length !== 4 || parsed[1] !== "agent" ||
      !parsed.every(part => typeof part === "string" && part)) return
    const [environment,,session,id] = parsed
    return {environment,session,id}
  } catch { return }
}
