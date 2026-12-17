import { uiText as t } from "@/shared/i18n"

import type { Approval, Entry as ConversationEntry } from "@/features/conversations/model/messages"

export interface Entry extends ConversationEntry {
  started_at_ms?: number
  completed_at_ms?: number
}
export type { Approval }

export interface Child {
  step_id?: string
  id: string
  path?: string
  model?: string
  status: string
}
export interface Step {
  action?: string
  started_at_ms?: number
  completed_at_ms?: number
  id: string
  kind: string
  label: string
  status: string
  duration?: number
}
export interface Run {
  environment: string
  environment_name?: string
  cloud_environment?: string
  project?: string
  project_id?: string
  branch?: string
  ended?: number
  updated?: number
  waiting_since?: number
  review?: "pending" | "accepted"
  request_kind?: "approval" | "question"
  request_id?: string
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
  files?: { path: string; additions: number; deletions: number }[]
  commands: number
  failures: number
  task?: string
  attached?: boolean
  has_log?: boolean
  log_error?: boolean
  output?: string
  exit_code?: number
}
export const keyOf = (r: Run) => JSON.stringify([r.environment, r.kind, r.session, r.id])
export const waiting = (r: Run) => !!r.attention?.length || ["waiting", "uncertain", "conflict"].includes(r.status)
export const active = (status: string) =>
  ["running", "inProgress", "starting", "reserved", "pendingInit", "stopping", "handoff"].includes(status)
export const failed = (status: string) => ["failed", "errored"].includes(status)
export const done = (status: string) =>
  ["completed", "succeeded", "exited", "shutdown", "interrupted", "canceled", "stopped"].includes(status) ||
  failed(status)
export const stateName = (status: string) => {
  if (active(status)) return t("运行中")
  if (failed(status)) return t("失败")
  if (["waiting", "uncertain", "conflict"].includes(status)) return t("待处理")
  if (["exited", "shutdown"].includes(status)) return t("已退出")
  if (status === "interrupted") return t("已中断")
  if (status === "canceled") return t("已取消")
  if (status === "stopped") return t("已停止")
  return done(status) ? t("已完成") : t("状态未知")
}
export function phase(r: Run) {
  if (failed(r.status)) return "failed"
  if (r.request_kind || waiting(r)) return r.request_kind || "approval"
  if (r.review === "pending") return "review"
  if (active(r.status)) return "running"
  return done(r.status) ? "ended" : "unknown"
}
export const pending = (r: Run) => failed(r.status) || !!r.request_kind || waiting(r)
export function phaseName(r: Run) {
  switch (phase(r)) {
    case "approval": return r.request_kind ? t("待授权") : t("待处理")
    case "question": return t("待回答")
    case "review": return t("待验收")
    case "ended": return r.review === "accepted" ? t("已验收") : stateName(r.status)
    default: return stateName(r.status)
  }
}
export function duration(r: Run, now: number) {
  const end = r.ended || (active(r.status) || r.status === "waiting" ? now : 0)
  return r.started > 0 && end >= r.started ? end - r.started : undefined
}
export function waitDuration(r: Run, now: number) {
  return r.waiting_since && r.waiting_since <= now && !failed(r.status) && pending(r)
    ? now - r.waiting_since : undefined
}
export function elapsed(r: Run, now: number) {
  const seconds = pending(r) && !failed(r.status) ? waitDuration(r, now) : duration(r, now)
  if (seconds === undefined) return ""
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
export function stepName(step: Step) {
  const target = step.label?.trim()
  switch (step.action) {
    case "git-stat": return t("查看变更统计")
    case "git-status": return t("查看工作区状态")
    case "read": return target ? t("读取 {0}", target) : t("读取文件")
    case "search": return target ? t("搜索 {0}", target) : t("搜索文件内容")
    case "list": return target ? t("列出 {0}", target) : t("列出文件")
    case "test": return target ? t("运行测试 {0}", target) : t("运行测试")
    case "go-test": return t("运行 Go 测试")
    case "build": return t("构建项目")
    case "edit": return target ? t("修改 {0}", target) : t("修改文件")
    case "command": return t("执行终端命令")
    case "tool": return target ? t("调用 {0}", target) : t("调用工具")
  }
  // Older hosts only sent the executable, with no arguments or action.
  if (step.kind === "command" && /^(?:.*[\\/])?(?:zsh|bash|sh|pwsh|powershell|cmd|fish)(?:\.exe)?$/i.test(target))
    return t("执行终端命令")
  return target || labels()[step.kind as keyof ReturnType<typeof labels>] || t("调用工具")
}

const finished = (step: Step) => !!step.completed_at_ms || done(step.status) || step.status === "declined"
export function recentSteps(row: Run) {
  const time = (step: Step) => step.completed_at_ms || step.started_at_ms || 0
  const steps = row.steps?.filter(finished).reverse().sort((a,b) => time(b) - time(a)) || []
  const result: Step[] = []
  for (const step of steps) {
    const last = result.at(-1)
    if (last && last.status === step.status && stepName(last) === stepName(step)) continue
    result.push(step)
    if (result.length === 3) break
  }
  return result
}

export const service = (row: Run) => row.kind === "process" || row.kind === "terminal"

export function boardRows(rows: Run[]) {
  const ports = new Map<string, number[]>()
  const key = (row: Run, id: string) => JSON.stringify([row.environment, row.session, id])
  for (const row of rows) {
    if (!row.historical && row.kind === "process" && row.status === "running" && row.ports?.length)
      ports.set(key(row, row.id), row.ports)
  }
  return rows.filter(row => !row.historical && !service(row)).map(row => {
    const linked = row.background_id && ports.get(key(row, row.background_id))
    return linked ? {...row, ports:linked} : row
  })
}

export function totals(r: Run) {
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
    r.steps?.length,
    add,
    del,
    r.children?.map((c) => c.status).join(","),
  ].join("|")
}
export const projectName = (r: Run) =>
  r.project || r.cwd?.split(/[\\/]/).filter(Boolean).at(-1) || t("未关联项目")
export const envName = (r: Run) =>
  r.cloud_environment || (r.environment === "local" ? t("本机") : r.environment_name || r.environment)
export function agentName(r: Run) {
  switch (r.provider) {
    case "codex": return "Codex"
    case "codex-cloud": return "Codex Cloud"
    case "agy": return "Antigravity"
    case "cursor": return "Cursor"
    case "pi": return "Pi"
    case "opencode": return "OpenCode"
    default: return r.provider || labels()[r.kind]
  }
}
export function activity(r: Run) {
  const step = r.steps?.at(-1)
  if (failed(r.status)) return r.error || (step && failed(step.status) ? stepName(step) : phaseName(r))
  if (pending(r)) return r.attention?.find(Boolean) || phaseName(r)
  if (active(r.status)) {
    const current = r.steps?.slice().reverse().find(item => !finished(item) && active(item.status))
    if (!current) return t("正在处理请求")
    const name = stepName(current)
    return name === t("执行终端命令") ? t("正在执行终端命令") :
      name === t("调用工具") ? t("正在调用工具") : name
  }
  return r.summary || phaseName(r)
}
export const envKey = (r: Run) => r.cloud_environment
  ? JSON.stringify([r.environment, r.cloud_environment]) : r.environment
export const projectKey = (r: Run) => JSON.stringify([envKey(r), r.project_id || r.project || r.cwd])
