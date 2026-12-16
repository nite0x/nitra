import { useSyncExternalStore } from "react"
import { Server, SquareTerminal } from "lucide-react"
import { createAPIClient } from "@/core/api-client"
import type { PageSnapshot } from "@/core/page-protocol"
import { AgentIcon } from "@/entities/conversations/agent-icon"
import { uiText as t } from "@/shared/i18n"
import { active, elapsed, pending, failed, phaseName, type Run } from "./model"

export type Panel = "overview" | "log" | "files" | "steps" | "topology" | "plan" | "review" | "handle" |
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
    <span className="rc-mark">
      {row.kind === "terminal" ? <SquareTerminal /> : row.kind === "process" ? <Server /> : (
        <AgentIcon agent={provider === "agy" || provider === "cursor" || provider === "opencode" ||
          provider === "pi" || provider === "codex-cloud" ? provider : "codex"} size={18} />
      )}
    </span>
  )
}

// One clock per mounted workspace. Only visible live time labels subscribe.
const listeners = new Set<() => void>()
let timer: number | undefined
const subscribe = (notify: () => void) => {
  listeners.add(notify)
  if (timer === undefined) timer = window.setInterval(() => {
    if (!document.hidden) for (const listener of listeners) listener()
  }, 1000)
  return () => {
    listeners.delete(notify)
    if (!listeners.size) {
      window.clearInterval(timer)
      timer = undefined
    }
  }
}
const idle = () => () => {}
const seconds = () => Math.floor(Date.now() / 1000)
export function RunTime({ row }: { row: Run }) {
  const waiting = pending(row) && !failed(row.status)
  const live = waiting ? !!row.waiting_since : active(row.status) && !row.ended
  const now = useSyncExternalStore(live ? subscribe : idle, seconds, seconds)
  const text = elapsed(row, now)
  const start = waiting ? row.waiting_since : row.started
  const title = [phaseName(row), start && new Date(start * 1000).toLocaleString(),
    row.ended && new Date(row.ended * 1000).toLocaleString()].filter(Boolean).join(" · ")
  return text ? <time title={title}>{text}</time> : null
}
