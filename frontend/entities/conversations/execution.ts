import {uiText as t} from "@/shared/i18n"

// The history and monitor APIs use exactly the same public projection.
export interface Child {
  latest_step_id?: string
  summary?: string
  started_at_ms?: number
  step_id?: string
  id: string
  path?: string
  model?: string
  status: string
  duration?: number
}
export interface Step {
  program?: string
  exit_code?: number
  action?: string
  action_count?: number
  started_at_ms?: number
  completed_at_ms?: number
  id: string
  kind: string
  label: string
  status: string
  duration?: number
}

export function stepDuration(step: Step): number | undefined {
  if (typeof step.duration === "number" && Number.isFinite(step.duration) && step.duration > 0) return step.duration
  const start = step.started_at_ms, end = step.completed_at_ms
  return start && start > 0 && end && end > start && Number.isFinite(end) ? end - start : undefined
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: Remove ANSI terminal sequences and C0 controls before rendering or redacting untrusted output.
const terminalControls = /\x1b\][^\x07]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g
export const cleanExecutionText = (value?: string | null) => String(value ?? "").replace(terminalControls, "")

// Apply to legacy responses too, including snippets, titles and copy buffers.
// Path identities used to open an authorized file are separate from labels.
export function redactExecution(value: string): string {
  return cleanExecutionText(value)
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi, "•••")
    .replace(/([a-z][a-z\d+.-]*:\/\/)[^\s/@"']+@/gi, "$1•••@")
    .replace(/\b(?:proxy-)?(?:authorization|cookie|set-cookie)\s*[:=][^\r\n]*/gi, "•••")
    .replace(/\b(?:bearer|basic)\s+[^\s"',;]+/gi, "•••")
    .replace(/(?:--)?\b[\w.-]{0,128}(?:token|pass(?:word|wd)?|secret|credential|api[_-]?key|private[_-]?key|access[_-]?key|auth|session[_-]?id)[\w.-]*["']?\s*(?:[:=]\s*|\s+)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;"']+)/gi, "•••")
    .replace(/\b(?:sk-[\w-]{6,}|gh[pousr]_\w+|github_pat_\w+|AKIA\w{12,}|xox[baprs]-[\w-]+|eyJ[\w.-]{10,}|[A-Z0-9_]*_SECRET)\b/g, "•••")
    .replace(/(?:[a-z]:)?[\\/](?:Users|home)[\\/][^\\/\s"']+|\/(?:root|private\/var\/folders)\b/gi, "~")
    .replace(/(?:~[\\/])?(?:\.ssh|\.aws|\.gnupg|\.config[\\/]gcloud)[\\/][^\s"']+/gi, "•••")
}

function actionName(step: Step) {
  const target = redactExecution(step.label?.trim()).slice(0, 120)
  switch (step.action) {
    case "spawn-agent": return t("创建子 Agent")
    case "git-stat": return t("查看变更统计")
    case "git-status": return t("检查工作区状态")
    case "git-diff": return t("查看变更")
    case "git-fetch": return t("获取远程更新")
    case "git-remote": return t("查看远程仓库")
    case "read": return target ? t("读取 {0}", target) : t("读取文件")
    case "search": return target ? t("搜索 {0}", target) : t("搜索文件内容")
    case "list": return target ? t("列出 {0}", target) : t("列出文件")
    case "test-command": return t("运行测试")
    case "test": return target ? t("运行测试 {0}", target) : t("运行测试")
    case "go-test": return t("运行 Go 测试")
    case "desktop-prepare": return t("准备桌面构建")
    case "desktop-build": return t("构建桌面应用")
    case "desktop-package": return t("打包桌面应用")
    case "web-build": return t("构建前端")
    case "chat-build": return t("构建对话界面")
    case "install": return t("安装依赖")
    case "check": return t("检查代码")
    case "git-log": return t("查看提交历史")
    case "build": return t("构建项目")
    case "edit": return target ? t("修改 {0}", target) : t("修改文件")
    case "command": return step.program && /^[a-z][a-z0-9]{0,15}$/.test(step.program)
      ? t("运行 {0}", redactExecution(step.program)) : t("执行终端命令")
    case "tool": return target ? t("调用 {0}", target) : t("调用工具")
  }
  // Older hosts can send just an executable. Never display shell arguments.
  if (step.kind === "command") return t("执行终端命令")
  if (step.kind === "change") return t("修改文件")
  return target || t("调用工具")
}

export function stepName(step: Step) {
  const title = actionName(step)
  return step.action_count && Number.isSafeInteger(step.action_count) && step.action_count > 1
    ? t("{0}等 {1} 项",title,step.action_count) : title
}

export function formatExecutionDuration(ms?: number) {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return ""
  if (ms < 100) return "<0.1s"
  if (ms < 60000) return `${Math.round(ms / 100) / 10}s`
  return `${Math.floor(ms / 60000)}m ${Math.floor(ms % 60000 / 1000)}s`
}

// Conversations and cards use the same provider identity and public label.
export function executionChildren(agents: Child[], session?: string) {
  const unique = new Map<string,Child>()
  for (const agent of agents) {
    if (typeof agent?.id !== "string" || !agent.id.trim() || agent.id === session) continue
    const previous = unique.get(agent.id)
    if (!previous || ["running","unknown","waiting","pendingInit","retrying"].includes(previous.status)) unique.set(agent.id,agent)
  }
  return [...unique.values()].map(agent => ({
    agent, name:redactExecution(agent.path || agent.model || agent.id), duration:formatExecutionDuration(agent.duration),
  }))
}
