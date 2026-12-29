import {useEffect, useId, useState} from "react"
import {uiText as t} from "@/shared/i18n"
import {Check} from "@/shared/ui/forms/check"
import {Button} from "@/shared/ui/primitives/button"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {PROVIDERS, type AssistantProfile, type DispatchPreferences} from "../model/types"
import {delegationTool, updateAssistantProfile, type BotRequest} from "../runtime/api"

type Agent = {provider: string; available: boolean; read_only: boolean}

const defaults: DispatchPreferences = {
  default_agent: "",
  development_agent: "",
  review_agent: "",
  analysis_agent: "",
  use_current_directory: false,
  allow_fallback: false,
  confirm: false,
}

export function DispatchSettings({
  csrfToken,
  value: persisted,
  setProfile,
}: {
  csrfToken: BotRequest
  value: DispatchPreferences
  setProfile: (profile: AssistantProfile) => void
}) {
  const id = useId()
  const [agents, setAgents] = useState<Agent[]>()
  const [draft, setDraft] = useState<DispatchPreferences>()
  const value = draft ?? persisted
  const [error, setError] = useState("")
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    let disposed = false
    delegationTool<{agents: Agent[]}>(csrfToken, "agent_list", {environment_id: "local"})
      .then((data) => {
        if (!disposed) setAgents(data.agents)
      })
      .catch((e) => {
        if (!disposed) setError(e.message)
      })
    return () => { disposed = true }
  }, [csrfToken])

  async function save(dispatch: Partial<DispatchPreferences>) {
    setDraft({...persisted, ...dispatch})
    setError("")
    setSaved(false)
    try {
      const result = await updateAssistantProfile(csrfToken, {dispatch})
      setProfile(result.profile)
      setSaved(true)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setDraft(undefined)
    }
  }

  return (
    <fieldset disabled={!!draft} aria-labelledby={id}>
      <div className="flex items-center justify-between border-t border-border pt-3">
        <strong id={id}>{t("任务调度")}</strong>
        <Button size="xs" variant="ghost" onClick={() => save(defaults)}>
          {t("恢复默认设置")}
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {([
          ["default_agent", t("默认 Agent")],
          ["development_agent", t("开发任务")],
          ["review_agent", t("代码审查")],
          ["analysis_agent", t("代码分析")],
        ] as const).map(([key, label]) => (
          <label key={key} htmlFor={id + key}>
            {label}
            <NativeSelect
              size="sm"
              id={id + key}
              value={value[key]}
              disabled={!agents}
              onChange={(e) => save({[key]: e.target.value})}
            >
              <Option value="">{key === "default_agent" ? t("系统默认") : t("继承默认设置")}</Option>
              {value[key] && !agents?.some((a) => a.provider === value[key]) && (
                <Option value={value[key]} disabled>{value[key]}</Option>
              )}
              {agents?.map((a) => (
                <Option key={a.provider} value={a.provider}
                  disabled={!a.available || ((key === "review_agent" || key === "analysis_agent") && !a.read_only)}>
                  {PROVIDERS.find((p) => p.value === a.provider)?.label || a.provider}
                </Option>
              ))}
            </NativeSelect>
          </label>
        ))}
      </div>
      <div>
        {([
          ["use_current_directory", t("修改代码时创建独立 Worktree")],
          ["allow_fallback", t("Agent 不可用时允许自动替代")],
          ["confirm", t("执行前确认")],
        ] as const).map(([key, label]) => (
          <Check key={key} role="switch" label={label} checked={key === "use_current_directory" ? !value[key] : value[key]}
            onChange={() => save({[key]: !value[key]})} />
        ))}
      </div>
      {error ? <div role="alert">{error}</div> :
        <small role="status">{saved ? t("已保存") : t("调度设置自动保存")}</small>}
    </fieldset>
  )
}
