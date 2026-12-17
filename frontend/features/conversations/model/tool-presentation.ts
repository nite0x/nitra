import {uiText} from "@/shared/i18n"
import {redactExecution, stepDuration, stepName, type Child, type Step} from "@/entities/conversations/execution"
import {conversationPathKey} from "@/shared/lib/workspace-identity"

export interface ToolRecord {
  type?: string
  toolName?: string
  toolCallId?: string
  args?: Record<string, unknown>
  result?: unknown
  artifact?: unknown
  isError?: boolean
  isPreliminary?: boolean
  status?: {type: string; reason?: string}
}
export interface ExecutionArtifact {
  step?: Step
  children?: Child[]
}
export type ToolKind = "read" | "explore" | "edit" | "command" | "search" | "image" | "tool"
const names = () => ({read:uiText("读取文件"), explore:uiText("浏览文件"), edit:uiText("编辑文件"), command:uiText("运行命令"), search:uiText("搜索"), image:uiText("查看图片"), tool:uiText("调用工具")})
const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) || path

export function toolPresentation(part: ToolRecord) {
  const args = part.args || {}
  const {step, children} = (part.artifact || {}) as ExecutionArtifact
  const result = part.result && typeof part.result === "object" ? part.result as Record<string, unknown> : {}
  const status = step?.status || result.status
  const state: "failed" | "cancelled" | "completed" | "running" | "unknown" = part.isError || status === "failed" || status === "errored" || typeof result.exit_code === "number" && result.exit_code !== 0 || part.status?.type === "incomplete" && part.status.reason !== "cancelled" ? "failed"
    : part.status?.reason === "cancelled" || status === "interrupted" || status === "canceled" || status === "cancelled" || status === "declined" || status === "stopped" ? "cancelled"
    : status === "completed" || status === "succeeded" ? "completed"
    : status === "inProgress" || status === "running" || part.isPreliminary || part.status?.type === "running" ? "running"
    : "unknown"
  let kind: ToolKind = "tool"
  let detail = ""
  const images = Array.isArray(args.images) ? args.images.filter((image): image is string => typeof image === "string") : []
  const actions = Array.isArray(args.actions) ? args.actions : []
  const paths = actions.flatMap(action => typeof action?.path === "string" && action.type === "read" ? [conversationPathKey(action.path)] : [])
  if (typeof args.changes === "string") {
    kind = "edit"
    const files = Array.isArray(args.files) ? args.files : []
    detail = files.flatMap(file => file && typeof file.path === "string" ? [fileName(file.path)] : []).join(" · ")
  } else if (typeof args.command === "string") {
    kind = "command"
    const categories = actions.map(action => action?.type)
    if (categories.length && categories.every(type => type === "read")) kind = "read"
    else if (categories.length && categories.every(type => ["read", "search", "listFiles"].includes(type))) kind = "explore"
    // Legacy hosts may have supplied only a command. Never display its arguments
    // as an action, and leave shell parsing to the provider projection.
    else if (!step && !categories.length && !/[;&|<>`\r\n]|\$\(/.test(args.command)) {
      const executable = args.command.trim().split(/\s/, 1)[0].split(/[\\/]/).at(-1)
      if (["cat", "head", "tail", "sed", "Get-Content"].includes(executable || "")) kind = "read"
      if (["ls", "find", "rg", "grep", "Get-ChildItem", "Select-String"].includes(executable || "")) kind = "explore"
    }
    detail = actions.flatMap(action => typeof action?.path === "string" ? [fileName(action.path)] : []).join(" · ")
  } else if (args.activity_type === "imageView" || /^(?:查看图片|imageView|(?:functions\.)?view_image)$/.test(part.toolName || "")) {
    kind = "image"
    detail = typeof args.activity === "string" ? fileName(args.activity) : ""
  } else if (args.activity_type === "webSearch" || part.toolName === "网页搜索") {
    kind = "search"
  }
  if (step?.action === "read" || step?.action === "search" || step?.action === "edit") kind = step.action
  else if (step?.action === "list") kind = "explore"
  const action = kind !== "tool" ? names()[kind] : args.activity_type === "plan" || part.toolName === "计划" ? uiText("更新计划")
    : args.activity_type === "contextCompaction" || part.toolName === "上下文整理" ? uiText("整理上下文")
    : part.toolName ? uiText("调用 {0}", redactExecution(part.toolName)) : names().tool
  const label = state === "running" ? uiText("正在{0}", action) : state === "completed" ? uiText("已{0}", action)
    : state === "failed" ? uiText("{0}失败", action) : state === "cancelled" ? uiText("已取消{0}", action) : action
  const title = step ? stepName(step) : label
  if (step) {
    const file = kind === "edit" && Array.isArray(args.files) && args.files.length === 1 ? args.files[0] : undefined
    detail = file && state === "completed" && !file.counts_unknown && Number.isSafeInteger(file.additions) && Number.isSafeInteger(file.deletions)
      ? `+${file.additions} −${file.deletions}` : ""
  }
  const duration = step ? stepDuration(step) : typeof result.duration_ms === "number" && result.duration_ms > 0 ? result.duration_ms : undefined
  return {kind, label, title, detail:redactExecution(detail), images, state, paths, children, step, duration}
}

export function toolGroupSummary(parts: readonly ToolRecord[]) {
  const counts = new Map<ToolKind, number>()
  let failed = 0
  for (const part of parts) {
    const summary = toolPresentation(part)
    counts.set(summary.kind, (counts.get(summary.kind) || 0) + 1)
    if (summary.state === "failed") failed++
  }
  const labels = names()
  const text = [...counts].map(([kind, count]) => uiText("{0} {1} 次", labels[kind], count))
  if (failed) text.push(uiText("{0} 项失败", failed))
  return text.join(" · ")
}

export interface ExecutionGroup {
  ids: string[]
  title: string
  uniqueFiles: number
}

// Group only within a single contiguous assistant-ui tool block. The original
// parts stay in the registry, so expansion preserves their IDs and details.
export function executionGroups(parts: readonly ToolRecord[]): ExecutionGroup[] {
  const items = parts.map(toolPresentation)
  const canMerge = (item: typeof items[number]) => item.state === "completed" && item.kind !== "edit" && item.kind !== "image" && !item.children?.length
  const groups: ExecutionGroup[] = []
  for (let start = 0; start < items.length;) {
    const first = items[start]
    let end = start + 1
    if (canMerge(first)) {
      const batch = first.kind === "read" || first.kind === "search"
      if (batch) while (end < items.length && canMerge(items[end]) && items[end].kind === first.kind) end++
      if (end - start < 3) {
        end = start + 1
        while (end < items.length && canMerge(items[end]) && items[end].kind === first.kind && items[end].title === first.title &&
          first.detail === items[end].detail && (first.step?.action && first.step.action !== "command" || first.detail) &&
          first.paths.join("\n") === items[end].paths.join("\n")) end++
      }
    }
    const members = items.slice(start,end)
    const uniqueFiles = new Set(members.flatMap(item => item.paths)).size
    const title = first.kind === "read" && members.every(item => item.paths.length)
      ? uiText("读取 {0} 个文件 · {1} 次",uniqueFiles,members.length)
      : uiText("{0} · {1} 次", first.kind === "search" ? uiText("搜索") : first.kind === "read" ? uiText("读取文件") : first.title, members.length)
    groups.push({ids:parts.slice(start,end).map(part=>part.toolCallId || ""), title, uniqueFiles})
    start = end
  }
  return groups
}

// Never add overlapping durations or infer zero from missing timestamps.
export function blockDuration(parts: readonly ToolRecord[], now?: number) {
  let start = Infinity, end = -Infinity
  for (const part of parts) {
    const {step, duration, state} = toolPresentation(part)
    if (parts.length === 1 && duration) return duration
    const from = step?.started_at_ms || (duration && step?.completed_at_ms ? step.completed_at_ms - duration : undefined)
    const to = from && duration ? from + duration : step?.completed_at_ms || (state === "running" ? now : undefined)
    if (!from || !to || from <= 0 || to <= from) return undefined
    start = Math.min(start,from)
    end = Math.max(end,to)
  }
  return end > start ? end - start : undefined
}

export function formatExecutionDuration(ms?: number) {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return ""
  if (ms < 100) return "<0.1s"
  if (ms < 60000) return `${Math.round(ms / 100) / 10}s`
  return `${Math.floor(ms / 60000)}m ${Math.floor(ms % 60000 / 1000)}s`
}
