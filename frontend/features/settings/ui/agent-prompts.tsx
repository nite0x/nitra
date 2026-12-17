import {useEffect, useRef, useState} from "react"
import {
  EnhancementCatalog,
  PromptCalls,
  type PromptCatalog,
  type UserInstructions,
} from "@/entities/conversations/agent-prompts"
import {uiText} from "@/shared/i18n"
import {Feedback} from "@/shared/ui/feedback/message"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"
import {Check} from "@/shared/ui/forms/check"
import {Field} from "@/shared/ui/forms/field"
import {HelpTip} from "@/shared/ui/help-tip"
import {SectionHeading} from "@/shared/ui/layout/section-heading"
import {Button} from "@/shared/ui/primitives/button"
import {Textarea} from "@/shared/ui/primitives/textarea"
import type {SettingsHost} from "../model/contracts"

const empty: UserInstructions = {enabled: false, text: "", revision: 0}
export function AgentPromptSettings({host}: {host: SettingsHost}) {
  const [saved, setSaved] = useState<UserInstructions>()
  const [draft, setDraft] = useState(empty)
  const [catalog, setCatalog] = useState<PromptCatalog>()
  const [error, setError] = useState("")
  const [status, setStatus] = useState("")
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    const abort = new AbortController()
    mounted.current = true
    void Promise.all([
      host.request<UserInstructions>("/api/settings/agent-instructions", {
        environment: "local",
        signal: abort.signal,
      }),
      host.request<PromptCatalog>("/api/agent-prompts", {environment: "local", signal: abort.signal}),
    ])
      .then(([user, content]) => {
        if (!abort.signal.aborted) {
          setSaved(user)
          setDraft(user)
          setCatalog(content)
        }
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(String(cause.message || cause))
      })
    return () => {
      mounted.current = false
      abort.abort()
    }
  }, [host])
  const save = async () => {
    if (!saved || pending.current) return
    pending.current = true
    setBusy(true)
    setError("")
    setStatus("")
    try {
      const user = await host.request<UserInstructions>("/api/settings/agent-instructions", {
        environment: "local",
        method: "PUT",
        body: JSON.stringify(draft),
      })
      if (mounted.current) {
        setSaved(user)
        setDraft(user)
        setStatus(uiText("已保存，下轮生效"))
      }
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      pending.current = false
      if (mounted.current) setBusy(false)
    }
  }
  const refresh = async () => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError("")
    try {
      const [user, content] = await Promise.all([
        host.request<UserInstructions>("/api/settings/agent-instructions", {environment: "local"}),
        host.request<PromptCatalog>("/api/agent-prompts", {environment: "local"}),
      ])
      if (mounted.current) {
        setSaved(user)
        setDraft((previous) => (saved ? {...previous, revision: user.revision} : user))
        setCatalog(content)
        setStatus(uiText("已读取最新版本，编辑内容已保留"))
      }
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      pending.current = false
      if (mounted.current) setBusy(false)
    }
  }
  const dirty = !!saved && (draft.enabled !== saved.enabled || draft.text !== saved.text)
  useEffect(() => {
    if (!dirty) return
    const protect = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener("beforeunload", protect)
    return () => window.removeEventListener("beforeunload", protect)
  }, [dirty])
  const bytes = new TextEncoder().encode(draft.text).length
  return (
    <>
      <SectionHeading
        id="agentPromptsHeading"
        title={uiText("Agent 提示词")}
        className="settings-card-heading"
        actions={
          <span role="status" className="settings-inline-status">
            {busy ? uiText("保存中…") : status || (dirty ? uiText("尚未保存") : "")}
          </span>
        }
      />
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <fieldset disabled={!saved || busy || host.context().readOnly} className="space-y-3">
          <Check
            label={uiText("启用用户提示词")}
            checked={draft.enabled}
            onChange={(event) => {
              setDraft({...draft, enabled: event.target.checked})
              setStatus("")
            }}
          />
          <Field
            id="userAgentInstructions"
            label={uiText("用户提示词")}
            help={uiText(
              "应用级配置，所有项目和执行环境共享。未配置或未启用时不添加；后台标题、消息建议和转写不使用此内容。目前仅受管 Codex 对话支持应用和更新。",
            )}
            helpDisplay="tooltip"
          >
            <Textarea
              id="userAgentInstructions"
              value={draft.text}
              onChange={(event) => {
                setDraft({...draft, text: event.target.value})
                setStatus("")
              }}
              rows={7}
              spellCheck={false}
              aria-invalid={bytes > 32768}
            />
          </Field>
          <div className="prompt-actions">
            <span>{bytes} / 32768 bytes</span>{" "}
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void refresh()}>
              {uiText("读取最新版本")}
            </Button>
            <Button type="submit" size="sm" disabled={!dirty || bytes > 32768}>
              {uiText("保存提示词")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!dirty}
              onClick={() => {
                if (saved) setDraft(saved)
                setError("")
                setStatus("")
              }}
            >
              {uiText("撤销修改")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={!draft.text && !draft.enabled}
              onClick={() => {
                setDraft({...draft, text: "", enabled: false})
                setStatus("")
              }}
            >
              {uiText("清空")}
            </Button>
          </div>
        </fieldset>
      </form>
      {error && (
        <Feedback tone="error" className="mt-3">
          {error}
        </Feedback>
      )}
      <div className="mt-5 space-y-3">
        <div className="flex items-center gap-2">
          <h3 className="font-semibold text-sm">{uiText("Nitra 增强说明")}</h3>
          <HelpTip id="agentEnhancementHelp" label={uiText("Nitra 增强说明")}>
            {uiText("内置说明只读，按工具能力和本次功能启用。展开可查看完整模板；%s 代表运行时数据。")}
          </HelpTip>
        </div>
        {catalog && <EnhancementCatalog features={catalog.catalog} />}
        <details>
          <summary className="cursor-pointer text-sm">{uiText("当前进程最近发送内容")}</summary>
          <div className="mt-3">
            <PromptCalls calls={catalog?.calls || []} />
          </div>
        </details>
      </div>
    </>
  )
}

export function mountPromptSettings(container: HTMLElement, host: SettingsHost) {
  const root = createRecoverableRoot(container)
  root.render(<AgentPromptSettings host={host} />)
  return () => root.unmount()
}
