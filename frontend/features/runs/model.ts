import { type Child, type Step, redactExecution, stepName } from "@/entities/conversations/execution"
import { uiText as t } from "@/shared/i18n"

import type { Approval, Entry as ConversationEntry } from "@/features/conversations/model/messages"

export interface Entry extends ConversationEntry {
  started_at_ms?: number
  completed_at_ms?: number
}
export type { Approval, Child, Step }
export { stepName }

// Only derived board anchors carry this symbol. Wire records cannot override
// the composite identity used by reconciliation or service requests.
export const batchKey = Symbol("delegation")
export const parentHandling = Symbol("parentHandling")
export const stackPhase = Symbol("stackPhase")
export interface Run {
  [parentHandling]?: boolean
  [stackPhase]?: ReturnType<typeof phase>
  [batchKey]?: string
  environment: string
  environment_name?: string
  cloud_environment?: string
  project?: string
  project_id?: string
  branch?: string
  ended?: number
  updated?: number
  waiting_since?: number
  wait_ms?: number
  duration_ms?: number
  tokens?: number
  step_count?: number
  change_scope_unknown?: boolean
  approval_note?: string
  superseded?: boolean
  review?: "pending" | "accepted" | "changes_requested" | "not_required"
  review_policy?: "manual" | "parent" | "auto"
  unread?: boolean
  unread_at?: number
  read_at?: number
  reviewed_at?: number
  pinned_at?: number
  dismissed_at?: number
  visible_until?: number
  verification?: string
  verification_failures?: string[]
  ignored?: string[]
  request_kind?: "approval" | "question"
  request_id?: string
  delegation?: {
    batch_id: string
    title: string
    source: string
    parent_session?: string
    parent_run?: string
    parent_environment?: string
  }
  can_steer?: boolean
  can_stop?: boolean
  can_retry?: boolean
  read_only?: boolean
  revision?: number
  turn_id?: string
  plan?: string
  error?: string
  summary?: string
  historical?: boolean
  approvals?: Approval[]
  entries?: Entry[]
  kind: "agent" | "task" | "terminal" | "process"
  id: string
  session: string
  session_name?: string
  can_untrack?: boolean
  cwd: string
  title: string
  status: string
  started: number
  provider?: string
  pid?: number
  background_id?: string
  ports?: number[]
  pulse?: number[]
  attention?: string[]
  steps?: Step[]
  children?: Child[]
  files?: { path: string; additions: number; deletions: number; counts_unknown?: boolean; binding_id?: string }[]
  commands: number
  failures: number
  task?: string
  attached?: boolean
  has_log?: boolean
  log_error?: boolean
  output?: string
  exit_code?: number
}
export const keyOf = (r: Run) => r[batchKey] ? JSON.stringify(["delegation",r[batchKey]]) : JSON.stringify([r.environment, r.kind, r.session, r.id])
export const waiting = (r: Run) => !r.historical && !r.superseded && r.status !== "stopping" && r.status !== "unknown" &&
  (!done(r.status) ? !!r.request_kind || !!r.attention?.length || ["waiting", "uncertain", "conflict"].includes(r.status)
    : (r.status === "completed" || r.status === "succeeded") && r.request_kind === "question")
export const active = (status: string) =>
  ["queued", "recovering", "running", "inProgress", "starting", "reserved", "pendingInit", "stopping", "handoff"].includes(status)
export const failed = (status: string) => ["failed", "errored"].includes(status)
export const done = (status: string) =>
  ["completed", "succeeded", "exited", "shutdown", "interrupted", "canceled", "cancelled", "stopped"].includes(status) ||
  failed(status)
export const stateName = (status: string) => {
  if (status === "stopping") return t("停止中")
  if (active(status)) return t("运行中")
  if (failed(status)) return t("失败")
  if (["waiting", "uncertain", "conflict"].includes(status)) return t("待处理")
  if (["exited", "shutdown"].includes(status)) return t("已退出")
  if (status === "interrupted") return t("已中断")
  if (status === "canceled" || status === "cancelled") return t("已取消")
  if (status === "stopped") return t("已停止")
  return done(status) ? t("已完成") : t("状态未知")
}
export function verificationFailed(r: Run) {
  return done(r.status) && (r.verification === "failed" || !!r.verification_failures?.length)
}
export function phase(r: Run) {
  if (r.historical || r.superseded) return "ended"
  if (waiting(r)) return r.request_kind || "approval"
  if (r[parentHandling]) return "ended"
  if (failed(r.status) && !r.ignored?.includes("execution_error")) return "failed"
  if (verificationFailed(r) && !r.ignored?.includes("verification_failed")) return "verification"
  if (r.review === "pending" && (r.status === "completed" || r.status === "succeeded")) return "review"
  if (active(r.status)) return "running"
  return done(r.status) ? "ended" : "unknown"
}
export const boardPhase = (row: Run) => row[stackPhase] || phase(row)
export const priority = {approval:0, question:1, failed:2, verification:3, review:4, running:5, unknown:6, ended:7}
export const pending = (r: Run) => ["approval","question","failed","verification","review"].includes(phase(r))
export function phaseName(r: Run) {
  switch (phase(r)) {
    case "unknown": return r.kind === "agent" && r.status === "unknown" ? t("连接中断，状态待确认") : stateName(r.status)
    case "approval": return r.request_kind ? t("待授权") : t("待处理")
    case "question": return t("待回答")
    case "review": return t("待验收")
    case "verification": return t("验证失败")
    case "ended": return r.review === "accepted" ? t("已验收") : r.superseded ? t("已由后续执行接替") : stateName(r.status)
    default: return stateName(r.status)
  }
}
export function duration(r: Run, now: number) {
  if (done(r.status) && r.duration_ms && r.duration_ms > 0 && Number.isFinite(r.duration_ms)) return r.duration_ms / 1000
  const end = r.ended || (active(r.status) || r.status === "waiting" ? now : 0)
  return Number.isFinite(end) && r.started > 0 && end > r.started ? end - r.started : undefined
}
export function waitDuration(r: Run, now: number) {
  return r.waiting_since && r.waiting_since > 0 && r.waiting_since <= now && !failed(r.status) && pending(r)
    ? now - r.waiting_since : undefined
}
export function elapsed(r: Run, now: number) {
  const value = waiting(r) ? waitDuration(r, now) : duration(r, now)
  if (value === undefined) return ""
  if (value < 1) return "<1s"
  const seconds = Math.floor(value)
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .slice(seconds >= 3600 ? 0 : 1)
    .map((n) => String(n).padStart(2, "0"))
    .join(":")
}
export const labels = () => ({
  agent: t("对话"),
  task: t("任务"),
  terminal: t("终端"),
  process: t("后台进程"),
  command: t("运行命令"),
  change: t("修改文件"),
  activity: t("调用工具"),
})
function validTime(value?: number) {
  return value && value > 0 && Number.isFinite(new Date(value).getTime()) ? value : undefined
}
export function stepTime(step: Step) {
  return validTime(step.started_at_ms) ?? validTime(step.completed_at_ms)
}

const finished = (step: Step) => !!validTime(step.completed_at_ms) || done(step.status) || step.status === "declined"

// The provider supplies one row per call in source order. Timestamps can be
// missing or skewed and distinct calls can share the exact same summary.
export function recentSteps(row: Run) {
  return row.steps?.filter(finished).slice(-3).reverse() || []
}
export function activeSteps(row: Run) {
  if (phase(row) !== "running" || row.status === "stopping") return []
  const live = row.steps?.filter(step => active(step.status) && !finished(step)).reverse() || []
  // Compare starts only when all are known. An undated call keeps its source position.
  if (live.length > 1 && live.every(step => validTime(step.started_at_ms))) {
    live.sort((a,b) => (b.started_at_ms ?? 0) - (a.started_at_ms ?? 0))
  }
  return live
}

export function stepCountLabel(row: Run) {
  const loaded = row.steps?.length || 0
  const count = row.step_count
  if (count && count > loaded && loaded) return t("最近 {0} 步 · 共 {1} 步", loaded, count)
  return count === 1 ? t("共 1 步") : count ? t("共 {0} 步", count) : ""
}

export const service = (row: Run) => row.kind === "process" || row.kind === "terminal"
// The server projects the absolute deadline, including review grace periods.
// A reader may hold an expired row briefly without changing that deadline.
export function destination(row: Run, now = Date.now()/1000) {
  if (row.kind === "agent" && phase(row) === "ended" && !row.dismissed_at && !row.historical &&
    (row.pinned_at || !row.superseded && (row.visible_until || 0) > now)) return "board"
  if (!service(row)) return phase(row) === "ended" ? "history" : "board"
  if (!row.historical && active(row.status)) return "services"
  return row.kind === "terminal" ? "terminalHistory" : "serviceHistory"
}

export function serviceRows(rows: Run[]) {
  const services = new Map<string, Run>()
  for (const row of rows) {
    if (!service(row)) continue
    const key = JSON.stringify([envKey(row), row.kind, row.id])
    const prior = services.get(key)
    if (!prior || (prior.revision ?? 0) < (row.revision ?? 0) ||
      ((prior.revision ?? 0) === (row.revision ?? 0) && !done(prior.status) && done(row.status))) services.set(key, row)
  }
  return [...services.values()]
}

export const activeServiceCount = (rows: Run[]) => serviceRows(rows).filter(row => destination(row) === "services").length

export function localPorts(row: Run) {
  if (row.historical || row.status !== "running" || envKey(row) !== "local" || row.provider === "codex-cloud") return []
  return [...new Set(row.ports?.filter(port => Number.isInteger(port) && port > 0 && port < 65536))]
}

export function boardRows(rows: Run[], now = Date.now()/1000) {
  const processes = new Map(serviceRows(rows).filter(row => row.kind === "process" && envKey(row) === "local")
    .map(row => [row.id, row]))
  return rows.filter(row => destination(row,now) === "board").map(row => {
    // An agent row itself is never sufficient proof of a local listener.
    const process = row.background_id && processes.get(row.background_id)
    const linked = process && row.kind === "agent" && envKey(row) === "local" && row.provider !== "codex-cloud" &&
      !!row.session && row.session === process.session && !!row.cwd && row.cwd === process.cwd &&
      (!row.project_id || !process.project_id || row.project_id === process.project_id)
    const ports = linked ? localPorts(process) : []
    if (ports.length) return {...row, ports}
    return row.ports ? {...row, ports: undefined} : row
  })
}

export function totals(r: Run) {
  if (r.files?.some(f => f.counts_unknown)) return [0, 0]
  return r.files?.reduce((a, f) => [a[0] + f.additions, a[1] + f.deletions], [0, 0]) || [0, 0]
}
export function summarize(r: Run) {
  const [add, del] = totals(r)
  return [
    r.status,
    r.attention?.length,
    r.request_id,
    r.review,
    r.commands,
    r.failures,
    r.pulse?.at(-1),
    r.step_count ?? r.steps?.length,
    r.steps?.at(-1)?.id,
    r.steps?.at(-1)?.status,
    add,
    del,
    r.children?.map((c) => c.status).join(","),
  ].join("|")
}
export const projectName = (r: Run) =>
  redactExecution(r.project || r.cwd?.split(/[\\/]/).filter(Boolean).at(-1) || t("未关联项目"))
export const envName = (r: Run) =>
  redactExecution(r.cloud_environment || (r.environment === "local" ? t("本机") : r.environment_name || r.environment))
export function agentName(r: Run) {
  switch (r.provider) {
    case "codex": return "Codex"
    case "codex-cloud": return "Codex Cloud"
    case "agy": return "Antigravity"
    case "cursor": return "Cursor"
    case "pi": return "Pi"
    case "opencode": return "OpenCode"
    case "nitra-assistant": return t("Bot")
    default: return redactExecution(r.provider || labels()[r.kind])
  }
}
export function activity(r: Run) {
  if (phase(r) === "failed") {
    return r.error ? redactExecution(r.error) : phaseName(r)
  }
  if (waiting(r)) {
    const label = redactExecution(r.attention?.find(Boolean) || "")
    return !label ? phaseName(r) : r.request_kind === "approval" ? t(label) : label
  }
  if (r.status === "stopping" || r.status === "unknown") return phaseName(r)
  if (phase(r) === "running") {
    const steps = activeSteps(r)
    if (!steps.length) return t("运行中")
    const name = stepName(steps[0])
    const title = name === t("执行终端命令") ? t("正在执行命令") :
      name === t("调用工具") ? t("正在调用工具") : name
    return steps.length > 1 ? t("{0} · 另有 {1} 项运行中", title, steps.length - 1) : title
  }
  if (phase(r) === "ended") {
    const note = verificationFailed(r) ? t("验证失败") : r.verification === "passed" ? t("验证通过") : ""
    return [phaseName(r),note].filter(Boolean).join(" · ")
  }
  return phaseName(r)
}
export const envKey = (r: Run) => r.cloud_environment
  ? JSON.stringify([r.environment, r.cloud_environment]) : r.environment
export const projectKey = (r: Run) => JSON.stringify([envKey(r), r.project_id || r.project || r.cwd])
