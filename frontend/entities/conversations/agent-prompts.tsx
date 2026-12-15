import {uiText} from "@/shared/i18n"
import {useCopyToClipboard} from "@/shared/hooks/use-copy-to-clipboard"
import {Button} from "@/shared/ui/primitives/button"

export interface UserInstructions {enabled: boolean; text: string; revision: number}
export interface PromptFragment {owner: "user" | "nitra"; feature: string; version: number; text: string; destination: string}
export interface PromptPlan {user_revision: number; fragments: PromptFragment[]}
export interface PromptFeature {id: string; version: number; condition: string; templates: string[]}
export interface PromptCall {id: number; session?: string; purpose: string; method: string; status: string; created_at: number; user_revision: number; fragments: PromptFragment[]; input?: string; configuration?: Record<string, unknown>}
export interface PromptCatalog {catalog: PromptFeature[]; calls: PromptCall[]}
export interface PromptPreview {plan: PromptPlan; supported: boolean; provider: string; status: string; user_enabled: boolean}

export function promptFeatureName(id: string) {
  return ({conversation: uiText("对话"), context: uiText("上下文"), questions: uiText("交互卡片"), directories: uiText("关联目录"), assistant: uiText("Nitra 助手"), memory: uiText("项目记忆"), attachment: uiText("文件附件"), merge: uiText("AI 合并"), title: uiText("标题生成"), prediction: uiText("消息建议"), voice: uiText("语音转写"), user: uiText("用户提示词")})[id.replace(/^nitra-/, "")] || id
}

function PromptText({text}: {text: string}) {
  const {copyToClipboard, isCopied, copyFailed} = useCopyToClipboard()
  return <div className="space-y-2">
    <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/40 p-3 font-mono text-xs leading-relaxed">{text}</pre>
    <Button type="button" size="sm" variant="ghost" onClick={() => {void copyToClipboard(text)}}>{isCopied ? uiText("已复制") : uiText("复制全文")}</Button>
    {copyFailed && <p role="alert" className="text-destructive text-xs">{uiText("复制失败，请选择文本手动复制")}</p>}
  </div>
}

export function PromptBlocks({fragments}: {fragments: PromptFragment[]}) {
  return <div className="space-y-5">{(["user", "nitra"] as const).map(owner => <section key={owner} className="space-y-2" aria-label={owner === "user" ? uiText("用户提示词") : uiText("Nitra 增强说明")}>
    <h3 className="font-semibold text-sm">{owner === "user" ? uiText("用户提示词") : uiText("Nitra 增强说明")}</h3>
    {!fragments.some(fragment => fragment.owner === owner) && <p className="text-muted-foreground text-sm">{uiText("本次未添加")}</p>}
    {fragments.filter(fragment => fragment.owner === owner).map(fragment => <details key={`${fragment.feature}:${fragment.destination}`} className="rounded-md border border-border p-3" open>
      <summary className="cursor-pointer text-sm">{promptFeatureName(fragment.feature)} <span className="text-muted-foreground text-xs">v{fragment.version} · {fragment.destination}</span></summary>
      <div className="mt-3"><PromptText text={fragment.text} /></div>
    </details>)}
  </section>)}</div>
}

export function EnhancementCatalog({features}: {features: PromptFeature[]}) {
  return <div className="space-y-2">{features.map(feature => <details key={feature.id} className="rounded-md border border-border p-3">
    <summary className="cursor-pointer text-sm">{promptFeatureName(feature.id)} <span className="text-muted-foreground text-xs">v{feature.version}</span></summary>
    <p className="my-3 text-muted-foreground text-xs">{uiText(feature.condition)}</p>
    {feature.templates.map(text => <PromptText key={`${feature.id}:${text}`} text={text} />)}
  </details>)}</div>
}

export function PromptCalls({calls}: {calls: PromptCall[]}) {
  const statuses: Record<string, string> = {sending: uiText("发送中"), accepted: uiText("服务端已接受"), failed: uiText("失败"), uncertain: uiText("结果未确认")}
  return <div className="space-y-3">{!calls.length && <p className="text-muted-foreground text-sm">{uiText("当前进程暂无发送内容；历史消息不会补造记录。")}</p>}{calls.map(call => <details key={call.id} className="rounded-md border border-border p-3">
    <summary className="cursor-pointer text-sm">{promptFeatureName(call.purpose)} · {call.method} · {statuses[call.status] || call.status} <span className="text-muted-foreground text-xs">{new Date(call.created_at).toLocaleTimeString()}</span></summary>
    <div className="mt-4 space-y-4"><PromptBlocks fragments={call.fragments} />
      {call.input && <details><summary className="cursor-pointer text-sm">{uiText("本次任务消息")}</summary><PromptText text={call.input} /></details>}
      {!!Object.keys(call.configuration || {}).length && <details><summary className="cursor-pointer text-sm">{uiText("请求的权限与工具配置")}</summary><PromptText text={JSON.stringify(call.configuration, null, 2)} /></details>}
    </div>
  </details>)}</div>
}
