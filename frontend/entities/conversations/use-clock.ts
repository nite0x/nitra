import { useSyncExternalStore } from "react"
// One clock per mounted workspace. Only visible live time labels subscribe.
const listeners = new Set<() => void>()
let timer: number | undefined
function tick() {
  for (const notify of listeners) notify()
}
function clockVisibility() {
  if (document.hidden || !listeners.size) {
    window.clearInterval(timer)
    timer = undefined
  } else if (timer === undefined) {
    timer = window.setInterval(tick, 1000)
    tick()
  }
}
const subscribe = (notify: () => void) => {
  listeners.add(notify)
  if (listeners.size === 1) {
    document.addEventListener("visibilitychange", clockVisibility)
    clockVisibility()
  }
  return () => {
    listeners.delete(notify)
    if (!listeners.size) {
      document.removeEventListener("visibilitychange", clockVisibility)
      clockVisibility()
    }
  }
}
// The conversation and the lazily imported monitor are separate bundles.
// Share their subscription function on this document, never across windows.
const clock = Symbol.for("nitra.execution.clock")
type ClockDocument = Document & {[clock]?: typeof subscribe}
const shared = (notify: () => void) => {
  const host = document as ClockDocument
  host[clock] ??= subscribe
  return host[clock](notify)
}
const idle = () => () => {}
const seconds = () => Math.floor(Date.now() / 1000)
export function useClock(live = true) {
  return useSyncExternalStore(live ? shared : idle, seconds, seconds)
}
