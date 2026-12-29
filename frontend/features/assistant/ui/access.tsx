import type {BotRequest} from "../runtime/api"
import {useEffect, useState, useId} from "react"
import {uiText as t} from "@/shared/i18n"
import {Button} from "@/shared/ui/primitives/button"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {ModalFooter} from "@/shared/ui/layout/dialog"
import {DispatchSettings} from "./dispatch-settings"
import type {AccessResponse, AssistantAccess, AssistantProfile, DispatchState} from "../model/types"
import {requestJSON} from "../runtime/api"
import {Overlay} from "./delegation"

const accessPath = "/api/assistant/access"

export function AccessDialog({
  csrfToken,
  dispatch,
  setProfile,
  close,
  open,
  resume,
  reference,
  refresh,
}: {
  csrfToken: BotRequest
  dispatch?: AssistantProfile["dispatch"]
  setProfile: (value: AssistantProfile) => void
  close: () => void
  open: (link: DispatchState) => void
  resume: (link: DispatchState) => void
  reference: (link: DispatchState) => void
  refresh: () => void
}) {
  const id = useId()
  const [data, setData] = useState<AccessResponse>()
  const [error, setError] = useState("")
  const [pending, setPending] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    requestJSON<AccessResponse>(csrfToken, accessPath, {signal: controller.signal})
      .then(setData)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message)
      })
    return () => controller.abort()
  }, [csrfToken])
  const access = data?.access
  const update = (patch: Partial<AssistantAccess>) => {
    if (data) setData({...data, access: {...data.access, ...patch}})
  }
  const projects = (data?.projects || []).map((p) => ({
    value: p.environment_id + "/" + p.id,
    label: [p.name, p.environment_id, p.path].join(" · "),
  }))
  const allowed = (key: string) => access?.all_projects || access?.projects?.includes(key)
  async function save(unlink?: DispatchState) {
    if (!data) return
    setError("")
    setPending(true)
    try {
      if (unlink?.delegation_id) {
        await requestJSON(csrfToken, "/api/assistant/links/" + encodeURIComponent(unlink.delegation_id), {
          method: "DELETE",
        })
        setData({...data, links: data.links.filter((link) => link !== unlink)})
      } else {
        await requestJSON(csrfToken, accessPath, {method: "PUT", body: JSON.stringify(access)})
        close()
      }
      refresh()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  return (
    <Overlay title={t("Bot 权限与关联")} close={close}>
      {access && (
        <fieldset disabled={pending}>
          <div className="bot-options">
            {(
              [
                ["history", t("读取历史对话")],
                ["delegate", t("允许委派")],
                ["edit", t("允许申请修改")],
                ["memory", t("使用记忆")],
                ["auto_memory", t("自动保存项目事实")],
                ["all_projects", t("访问全部项目")],
              ] as const
            ).map(([key, label]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={access[key]}
                  onChange={(e) => {
                    if (key === "all_projects")
                      update({
                        all_projects: e.target.checked,
                        bound: "",
                        feedback: "",
                        projects: [],
                        once: [],
                      })
                    else update({[key]: e.target.checked})
                  }}
                />
                {label}
              </label>
            ))}
          </div>
          {!access.all_projects && (
            <div className="bot-options">
              {projects.map(({value, label}) => (
                <label key={value} htmlFor={id + value}>
                  {label}
                  <NativeSelect
                    id={id + value}
                    value={allowed(value) ? "always" : access.once?.includes(value) ? "once" : ""}
                    onChange={(e) => {
                      const projects = (access.projects || []).filter((k) => k !== value)
                      const once = (access.once || []).filter((k) => k !== value)
                      if (e.target.value === "always") projects.push(value)
                      if (e.target.value === "once") once.push(value)
                      update({
                        projects,
                        once,
                        ...(e.target.value !== "always"
                          ? {
                              bound: access.bound === value ? "" : access.bound,
                              feedback: access.feedback === value ? "" : access.feedback,
                            }
                          : {}),
                      })
                    }}
                  >
                    <Option value="">{t("不允许")}</Option>
                    <Option value="once">{t("仅下一条 Bot 消息")}</Option>
                    <Option value="always">{t("始终允许")}</Option>
                  </NativeSelect>
                </label>
              ))}
            </div>
          )}
          {(["bound", "feedback"] as const).map((key) => (
            <label key={key} htmlFor={id + key}>
              {key === "bound" ? t("当前绑定项目") : t("Nitra 反馈项目")}
              <NativeSelect
                id={id + key}
                value={access[key] || ""}
                onChange={(e) => update({[key]: e.target.value})}
              >
                <Option value="">{t("未设置")}</Option>
                {projects
                  .filter((p) => allowed(p.value))
                  .map((p) => (
                    <Option key={p.value} value={p.value}>
                      {p.label}
                    </Option>
                  ))}
              </NativeSelect>
            </label>
          ))}
          {!!access.active?.length && (
            <small>
              {t("保存将撤销已使用的单次授权")} ·{" "}
              {access.active.map((key) => projects.find((p) => p.value === key)?.label || key).join(" · ")}
            </small>
          )}
          <small>{t("撤销只影响后续请求，已发送的内容无法撤回。")}</small>
          {dispatch && <DispatchSettings csrfToken={csrfToken} value={dispatch} setProfile={setProfile} />}
          <strong>{t("已关联对话")}</strong>
          {!data.links?.length && <small>{t("在普通对话或运行中心的更多操作中关联到 Bot。")}</small>}
          {data.links?.map((link) => (
            <div key={link.delegation_id}>
              {[link.title, link.provider, link.project_name, link.environment_id, link.branch]
                .filter(Boolean)
                .join(" · ")}
              <div className="bot-options">
                <Button size="xs" variant="ghost" onClick={() => open(link)}>
                  {t("查看对话")}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => resume(link)}>
                  {t("继续")}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => reference(link)}>
                  {t("引用到新对话")}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => save(link)}>
                  {t("解除关联")}
                </Button>
              </div>
            </div>
          ))}
        </fieldset>
      )}
      {error && <div role="alert">{error}</div>}
      <ModalFooter closeButton={{onClick: close}}>
        <Button disabled={pending || !access} onClick={() => save()}>
          {t("保存")}
        </Button>
      </ModalFooter>
    </Overlay>
  )
}
