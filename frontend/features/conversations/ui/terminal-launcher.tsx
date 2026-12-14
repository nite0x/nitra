import {ArrowRight, Bot, Terminal} from "lucide-react"
import {useEffect, useState} from "react"
import {uiText} from "@/shared/i18n"
import {conversationDefaults} from "@/shared/lib/preferences"
import {Button} from "@/shared/ui/primitives/button"
import type {ChatController} from "../runtime/controller"

interface TerminalProfile {
  id: string
  name: string
  executable: string
  args: string[] | null
  available: boolean
}

interface TerminalInfo {
  id: string
  name: string
  project_id?: string
  cwd: string
}

export function TerminalCreationTools({
  controller,
  projectId,
  cwd,
  disabled,
  onBusyChange,
}: {
  controller: ChatController
  projectId?: string
  cwd?: string
  disabled?: boolean
  onBusyChange?: (busy: boolean) => void
}) {
  const [profiles, setProfiles] = useState<TerminalProfile[] | null>(null)
  const [loadError, setLoadError] = useState("")
  const [retry, setRetry] = useState(0)
  const [starting, setStarting] = useState<string | undefined>()
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState("")
  const [selectedCustom, setSelectedCustom] = useState("custom")
  const [customName, setCustomName] = useState("")
  const [customExecutable, setCustomExecutable] = useState("")
  const [customArgs, setCustomArgs] = useState("[]")
  const [customEnv, setCustomEnv] = useState("{}")

  const busy = !!starting || saving
  useEffect(() => {
    onBusyChange?.(busy)
    return () => onBusyChange?.(false)
  }, [busy, onBusyChange])

  // biome-ignore lint/correctness/useExhaustiveDependencies: retry explicitly triggers re-fetching profiles after failure.
  useEffect(() => {
    const abort = new AbortController()
    setLoadError("")
    void controller.options
      .request<TerminalProfile[]>("/api/terminal-profiles", {signal: abort.signal})
      .then((rows) => {
        if (!abort.signal.aborted) setProfiles(rows)
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setLoadError((cause as Error).message)
      })
    return () => abort.abort()
  }, [controller, retry])

  const allProfiles = profiles || []
  const customProfiles = allProfiles.filter((item) => item.id.startsWith("custom-"))
  const available = allProfiles.filter((item) => item.available)
  const unavailable = allProfiles.filter((item) => !item.available)
  const unavailableAction = !!disabled || busy || !profiles

  function parseArgs(): string[] {
    const value: unknown = JSON.parse(customArgs || "[]")
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
      throw new Error(uiText('参数需要填写 JSON 字符串数组，例如 ["--model", "my-model"]'))
    }
    return value as string[]
  }

  function parseEnv(): Record<string, string> {
    const value: unknown = JSON.parse(customEnv || "{}")
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.values(value).some((v) => typeof v !== "string")
    ) {
      throw new Error(uiText('环境变量需要填写 JSON 对象，例如 {"NAME":"value"}'))
    }
    return value as Record<string, string>
  }

  async function saveCustomProfile() {
    if (busy) return
    setSaving(true)
    setFeedback("")
    try {
      const executable = customExecutable.trim()
      if (!executable) throw new Error(uiText("请填写可执行文件"))
      const id = selectedCustom.startsWith("custom-")
        ? selectedCustom
        : `custom-${crypto.randomUUID()}`
      const payload: TerminalProfile = {
        id,
        name: customName.trim() || executable,
        executable,
        args: parseArgs(),
        available: true,
      }
      const saved = await controller.options.request<TerminalProfile>("/api/terminal-profiles", {
        method: "POST",
        body: JSON.stringify(payload),
      })
      setProfiles((prev) => [...(prev || []).filter((item) => item.id !== id), saved])
      setSelectedCustom(id)
      setFeedback(uiText("启动配置已保存；环境变量不会保存。"))
    } catch (cause) {
      setFeedback((cause as Error).message)
    } finally {
      setSaving(false)
    }
  }

  async function launch(id: string) {
    if (unavailableAction) return
    setStarting(id)
    setFeedback("")
    try {
      const preset = customProfiles.find((item) => item.id === id)
      const command =
        id === "custom"
          ? {
              name: customName.trim(),
              executable: customExecutable.trim(),
              args: parseArgs(),
              env: parseEnv(),
            }
          : preset
            ? {name: preset.name, executable: preset.executable, args: preset.args || []}
            : undefined
      if (command && !command.executable) throw new Error(uiText("请填写可执行文件"))
      const info = await controller.options.request<TerminalInfo>("/api/terminals", {
        method: "POST",
        body: JSON.stringify({
          project_id: projectId || undefined,
          cwd: cwd || undefined,
          profile_id: command ? "custom" : id,
          ...command,
          cols: 100,
          rows: 30,
        }),
      })
      if (info.cwd) conversationDefaults.set("terminal-directory", info.cwd)
      ;(controller.options.pane?.host || window).dispatchEvent(
        new CustomEvent("workhub:open-terminal", {
          detail: {
            id: info.id,
            name: info.name,
            projectID: info.project_id,
            cwd: info.cwd,
          },
        }),
      )
    } catch (cause) {
      setFeedback((cause as Error).message)
    } finally {
      setStarting(undefined)
    }
  }

  return (
    <div className="chat-terminal-launcher" aria-busy={busy || (!profiles && !loadError)}>
      <section className="chat-terminal-tools-section" aria-label={uiText("终端工具")}>
        <span className="chat-terminal-field-label">{uiText("终端工具")}</span>
        {loadError ? (
          <div className="flex items-center gap-2">
            <p role="alert" className="m-0 text-xs text-destructive">
              {loadError}
            </p>
            <Button type="button" size="xs" variant="outline" onClick={() => setRetry((n) => n + 1)}>
              {uiText("重试")}
            </Button>
          </div>
        ) : (
          <div className="chat-terminal-tool-list">
            {available.map((profile) => {
              const Icon = profile.id === "shell" ? Terminal : Bot
              const label =
                starting === profile.id
                  ? uiText("正在启动 {0}…", profile.name)
                  : uiText("启动 {0}", profile.name)
              return (
                <button
                  key={profile.id}
                  type="button"
                  className="chat-terminal-tool"
                  data-terminal-profile={profile.id}
                  disabled={unavailableAction}
                  aria-label={label}
                  onClick={() => void launch(profile.id)}
                >
                  <span className="chat-terminal-tool-icon">
                    <Icon aria-hidden="true" />
                  </span>
                  <span>{starting === profile.id ? label : profile.name}</span>
                  <ArrowRight className="chat-terminal-tool-arrow" aria-hidden="true" />
                </button>
              )
            })}
          </div>
        )}
        {unavailable.length > 0 && (
          <details className="chat-terminal-disclosure chat-terminal-unavailable">
            <summary>{uiText("未找到命令 · {0}", unavailable.length)}</summary>
            <ul>
              {unavailable.map((profile) => (
                <li key={profile.id}>
                  <span>{profile.name}</span>
                  <code>{profile.executable}</code>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      {profiles && (
        <details className="chat-terminal-disclosure">
          <summary>{uiText("自定义 Agent")}</summary>
          <form
            className="chat-terminal-custom-form"
            onSubmit={(event) => {
              event.preventDefault()
              void launch("custom")
            }}
          >
            <fieldset disabled={busy} className="chat-terminal-custom-fields">
              {customProfiles.length > 0 && (
                <label>
                  <span>{uiText("启动配置")}</span>
                  <select
                    value={selectedCustom}
                    onChange={(event) => {
                      const nextId = event.target.value
                      setSelectedCustom(nextId)
                      const found = customProfiles.find((item) => item.id === nextId)
                      setCustomName(found?.name || "")
                      setCustomExecutable(found?.executable || "")
                      setCustomArgs(JSON.stringify(found?.args || []))
                      setCustomEnv("{}")
                      setFeedback("")
                    }}
                  >
                    <option value="custom">{uiText("新建配置")}</option>
                    {customProfiles.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                <span>{uiText("名称")}</span>
                <input
                  value={customName}
                  maxLength={80}
                  placeholder={uiText("例如：我的 Agent")}
                  onChange={(event) => setCustomName(event.target.value)}
                />
              </label>
              <label>
                <span>{uiText("可执行文件")}</span>
                <input
                  value={customExecutable}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={uiText("命令名称或绝对路径")}
                  onChange={(event) => setCustomExecutable(event.target.value)}
                />
              </label>
              <label>
                <span>{uiText("参数（JSON 数组）")}</span>
                <textarea
                  rows={2}
                  spellCheck={false}
                  value={customArgs}
                  onChange={(event) => setCustomArgs(event.target.value)}
                />
              </label>
              <label>
                <span>{uiText("环境变量（JSON 对象，仅用于本次启动）")}</span>
                <textarea
                  rows={2}
                  spellCheck={false}
                  value={customEnv}
                  onChange={(event) => setCustomEnv(event.target.value)}
                />
              </label>
              <div className="chat-terminal-custom-footer">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void saveCustomProfile()}
                >
                  {saving ? uiText("保存中…") : uiText("保存启动配置")}
                </Button>
                <Button type="submit" size="sm" disabled={unavailableAction}>
                  {starting === "custom" ? uiText("正在启动…") : uiText("启动自定义 Agent")}
                </Button>
              </div>
            </fieldset>
          </form>
        </details>
      )}

      {feedback && (
        <p className="chat-terminal-feedback" role="status">
          {feedback}
        </p>
      )}
    </div>
  )
}
