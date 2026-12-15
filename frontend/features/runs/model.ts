import { uiText as t } from "@/shared/i18n"

export interface Child {
  id: string
  path?: string
  model?: string
  status: string
}
export interface Step {
  id: string
  kind: string
  label: string
  status: string
  duration?: number
}
export interface Run {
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
export const keyOf = (r: Run) => JSON.stringify([r.kind, r.session, r.id])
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
  if (["interrupted", "canceled", "stopped"].includes(status)) return t("已停止")
  return done(status) ? t("已完成") : t("状态未知")
}
export function elapsed(r: Run, now: number) {
  const end = active(r.status) || r.status === "waiting" ? now : r.pulse?.at(-1)
  if (!end || !r.started) return ""
  const seconds = Math.max(0, end - r.started)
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
export const stepName = (step: Step) =>
  step.label || labels()[step.kind as keyof ReturnType<typeof labels>] || step.kind
export function totals(r: Run) {
  return r.files?.reduce((a, f) => [a[0] + f.additions, a[1] + f.deletions], [0, 0]) || [0, 0]
}
export function summarize(r: Run) {
  const [add, del] = totals(r)
  return [
    r.status,
    r.attention?.length,
    r.commands,
    r.failures,
    r.pulse?.at(-1),
    r.steps?.length,
    add,
    del,
    r.children?.map((c) => c.status).join(","),
  ].join("|")
}
