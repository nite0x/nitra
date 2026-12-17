import { useMemo, useSyncExternalStore } from "react"
import { Bot, Server, SquareTerminal } from "lucide-react"
import { createAPIClient } from "@/core/api-client"
import type { PageSnapshot } from "@/core/page-protocol"
import { AgentIcon } from "@/entities/conversations/agent-icon"
import { uiText as t } from "@/shared/i18n"
import { agentName, active, elapsed, pending, failed, phaseName, type Run } from "./model"

export type Panel = "conversation" | "overview" | "log" | "files" | "steps" | "topology" | "plan" | "review" | "handle" |
  "services" | "history" | "stop" | "retry"
export type Controls = {
  select: (row: Run, panel?: Panel) => void
  go: (row: Run, snapshot: PageSnapshot) => void
  conversation: (row: Run) => void
  refresh: () => void
  preview: (row: Run, port: number) => void
}
export const token = typeof document === "undefined" ? "" :
  document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content || ""
export const request = createAPIClient({
  context: () => ({ environment: "local", revision: 0 }),
  token,
  read: (path, opts) => fetch(path, opts),
  text: t,
})

export function Mark({ row }: { row: Run }) {
  const provider = row.provider
  return (
    <span className="rc-mark" title={agentName(row)}>
      {row.kind === "terminal" ? <SquareTerminal /> : row.kind === "process" ? <Server /> :
        provider === "agy" || provider === "cursor" || provider === "opencode" ||
        provider === "pi" || provider === "codex-cloud" || provider === "codex" ?
          <AgentIcon agent={provider} size={18} /> : <Bot role="img" aria-label={agentName(row)} />}
    </span>
  )
}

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
const idle = () => () => {}
const seconds = () => Math.floor(Date.now() / 1000)
export function useClock(live = true) {
  return useSyncExternalStore(live ? subscribe : idle, seconds, seconds)
}
export function RunTime({ row }: { row: Run }) {
  const waiting = pending(row) && !failed(row.status)
  const live = waiting ? !!row.waiting_since : active(row.status) && !row.ended
  const now = useClock(live)
  const text = elapsed(row, now)
  const start = waiting ? row.waiting_since : row.started
  const title = useMemo(() => [phaseName(row), start && new Date(start * 1000).toLocaleString(),
    row.ended && new Date(row.ended * 1000).toLocaleString()].filter(Boolean).join(" · "), [row,start])
  return text ? <time title={title}>{text}</time> : null
}
