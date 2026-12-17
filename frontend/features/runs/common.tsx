import { useMemo } from "react"
import { Bot, Server, SquareTerminal } from "lucide-react"
import { createAPIClient } from "@/core/api-client"
import type { PageSnapshot } from "@/core/page-protocol"
import { useClock } from "@/entities/conversations/use-clock"
import { AgentIcon } from "@/entities/conversations/agent-icon"
import { uiText as t } from "@/shared/i18n"
import { agentName, active, elapsed, pending, failed, phaseName, type Run } from "./model"

export type Panel = "conversation" | "overview" | "log" | "files" | "steps" | "topology" | "plan" | "review" | "handle" |
  "services" | "history" | "stop" | "retry"
export type SplitDirection = "left" | "right" | "top" | "bottom"
export type Controls = {
  split?: (row: Run, direction: SplitDirection) => void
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
        provider === "pi" || provider === "codex-cloud" || provider === "codex" || provider === "nitra-assistant" ?
          <AgentIcon agent={provider} size={18} /> : <Bot role="img" aria-label={agentName(row)} />}
    </span>
  )
}

export function RunTime({ row }: { row: Run }) {
  const waiting = pending(row) && !failed(row.status)
  const live = waiting ? !!row.waiting_since : !row.historical && active(row.status) && !row.ended
  const now = useClock(live)
  const text = elapsed(row, now)
  const start = waiting ? row.waiting_since : row.started
  const title = useMemo(() => [phaseName(row), start && new Date(start * 1000).toLocaleString(),
    row.ended && new Date(row.ended * 1000).toLocaleString()].filter(Boolean).join(" · "), [row,start])
  return text ? <time title={title}>{text}</time> : null
}
