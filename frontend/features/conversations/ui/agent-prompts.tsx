import {useEffect, useState} from "react"
import {Dialog} from "radix-ui"
import {EnhancementCatalog, PromptBlocks, PromptCalls, type PromptCatalog, type PromptPreview} from "@/entities/conversations/agent-prompts"
import {uiText} from "@/shared/i18n"
import {Feedback} from "@/shared/ui/feedback/message"
import {Button} from "@/shared/ui/primitives/button"
import type {ChatController} from "../runtime/controller"

export function AgentPromptViewer({controller}: {controller: ChatController}) {
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState<PromptPreview>()
  const [catalog, setCatalog] = useState<PromptCatalog>()
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)
  /* biome-ignore lint/correctness/useExhaustiveDependencies: revision is the explicit refresh action for an already open dialog. */
  useEffect(() => {
    if (!open) return
    const abort = new AbortController()
    const state = controller.getSnapshot()
    const target = controller.options.target
    setError(""); setPreview(undefined); setCatalog(undefined)
    void Promise.allSettled([
      controller.options.readOnly ? Promise.resolve<PromptPreview>({plan:{user_revision:0,fragments:[]},supported:false,provider:state.provider,status:"preview",user_enabled:false}) : controller.options.request<PromptPreview>("/api/agent-prompts/preview", {method: "POST", signal: abort.signal, body: JSON.stringify({session: state.session?.id, provider: state.cloudEnvironment !== undefined ? "codex-cloud" : state.provider, cwd: target?.cwd, project_id: target?.project_id, access: target?.access, bindings: target?.bindings, yolu_assistant: controller.isNitraAssistant(), permission: state.settings.permission})}),
      controller.options.request<PromptCatalog>(`/api/agent-prompts${state.session ? `?session=${encodeURIComponent(state.session.id)}` : ""}`, {signal: abort.signal}),
    ]).then(([next, content]) => {
      if (abort.signal.aborted) return
      if (next.status === "fulfilled") setPreview(next.value)
      else setError(next.reason instanceof Error ? next.reason.message : String(next.reason))
      if (content.status === "fulfilled") setCatalog(content.value)
      else setError(content.reason instanceof Error ? content.reason.message : String(content.reason))
    }).catch(cause => {if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))})
    return () => abort.abort()
  }, [open, controller, revision])
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger asChild><Button type="button" variant="ghost" size="sm">{uiText("查看 Agent 提示词")}</Button></Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
      <Dialog.Content className="shadcn-scope fixed left-1/2 top-1/2 z-50 flex max-h-[90dvh] w-[min(48rem,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-hidden rounded-lg border border-border bg-background p-5 text-foreground shadow-lg">
        <div className="flex items-center justify-between gap-3"><Dialog.Title className="font-semibold">{uiText("Nitra 发给 Agent 的内容")}</Dialog.Title><Dialog.Close asChild><Button type="button" variant="ghost" size="sm">{uiText("关闭")}</Button></Dialog.Close></div>
        <Dialog.Description className="text-muted-foreground text-xs">{uiText("展示 Nitra 添加的内容，不包含 Agent 原生系统指令或自行读取的 AGENTS.md。预览会随设置变化，发送内容按调用时保留。")}</Dialog.Description>
        <div className="min-h-0 space-y-5 overflow-y-auto pr-1">
          {error && <Feedback tone="error">{error}</Feedback>}
          {!error && !preview && <p role="status">{uiText("正在读取…")}</p>}
          {preview && <>
            <h2 className="font-semibold text-sm">{uiText("下轮预览")}</h2>
            {!preview.supported && <p role="status" className="text-muted-foreground text-sm">{uiText("此入口不支持应用用户提示词；不会将其拼入普通消息。")}</p>}
            <PromptBlocks fragments={preview.plan.fragments} />
          </>}
          {catalog && <><details open><summary className="cursor-pointer font-semibold text-sm">{uiText("当前进程最近发送内容")}</summary><div className="mt-3"><PromptCalls calls={catalog.calls} /></div></details>
            <details><summary className="cursor-pointer font-semibold text-sm">{uiText("全部增强模板（只读）")}</summary><div className="mt-3"><EnhancementCatalog features={catalog.catalog} /></div></details></>}
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => setRevision(value => value + 1)}>{uiText("刷新")}</Button>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
