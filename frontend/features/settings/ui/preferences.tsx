import {useEffect, useRef, useState, useSyncExternalStore} from "react"
import {flushSync} from "react-dom"
import {uiText} from "@/shared/i18n"
import {Feedback} from "@/shared/ui/feedback/message"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"
import {Check} from "@/shared/ui/forms/check"
import {Field} from "@/shared/ui/forms/field"
import {HelpTip} from "@/shared/ui/help-tip"
import {Button} from "@/shared/ui/primitives/button"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import type {SettingsHost} from "../model/contracts"
import type {createSettingsSaveQueue} from "../runtime/save-queue"

import {AppearanceFields} from "./appearance"
import {control} from "./controls"

type Queue = ReturnType<typeof createSettingsSaveQueue>
type Props = {host: SettingsHost; saves: Queue}
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function LanguageFields({
  value = "system",
  saved = "system",
  onChange,
  onCancel,
  onSave,
  pending = false,
  status = "",
}: {
  value?: string
  saved?: string
  onChange?: (value: string) => void
  onCancel?: () => void
  onSave?: () => void
  pending?: boolean
  status?: string
}) {
  const dirty = value !== saved
  return (
    <>
      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-label">
            <h3 id="languageTitle">{uiText("界面语言")}</h3>
            <HelpTip id="languageHelp" label={uiText("界面语言")}>
              {uiText("语言设置应用于所有项目和执行环境。应用时会重新加载界面，后台工作继续。")}
            </HelpTip>
          </div>
        </div>
        <div className="settings-row-control">
          <Field id="languageSelect" label={uiText("界面语言")} className="settings-inline-field">
            <NativeSelect
              id="languageSelect"
              name="language"
              size="sm"
              value={value}
              onChange={(event) => onChange?.(event.target.value)}
            >
              <Option value="system">{uiText("跟随系统")}</Option>
              <Option value="en">English</Option>
              <Option value="zh-CN">简体中文</Option>
            </NativeSelect>
          </Field>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            id="cancelLanguage"
            hidden={!dirty}
            disabled={pending}
            onClick={onCancel}
          >
            {uiText("取消")}
          </Button>
          <Button
            type="button"
            size="sm"
            id="saveLanguage"
            hidden={!dirty}
            disabled={pending}
            onClick={onSave}
          >
            {uiText("应用并重新加载")}
          </Button>
        </div>
      </div>
      <p id="languageStatus" role="status" className="settings-help">
        {status}
      </p>
    </>
  )
}

export function ShortcutFields({
  value = "enter",
  onChange,
  status = "",
  error = "",
}: {
  value?: string
  onChange?: (value: string) => void
  status?: string
  error?: string
}) {
  return (
    <>
      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-label">
            <h3 id="chatInputHeading">{uiText("发送快捷键")}</h3>
            <HelpTip id="chatInputHelp" label={uiText("发送快捷键")}>
              <span id="sendShortcutHelp">
                {value === "ctrlEnter" ? uiText("Enter 换行。") : uiText("Shift + Enter 换行。")}
              </span>{" "}
              {uiText("应用于所有项目和执行环境，包括已打开的对话。")}
            </HelpTip>
          </div>
        </div>
        <div className="settings-row-control">
          <fieldset
            id="sendShortcutGroup"
            className="settings-segments settings-compact-segments"
            aria-label={uiText("发送快捷键")}
          >
            {["enter", "ctrlEnter"].map((shortcut) => (
              <label key={shortcut}>
                <input
                  type="radio"
                  className="sr-only"
                  name="send_shortcut"
                  value={shortcut}
                  checked={value === shortcut}
                  readOnly={!onChange}
                  onChange={() => onChange?.(shortcut)}
                />
                <span>{shortcut === "enter" ? uiText("Enter 发送") : "Ctrl / ⌘ + Enter"}</span>
              </label>
            ))}
          </fieldset>
        </div>
      </div>
      <p id="chatInputStatus" role="status" className="settings-help">
        {status}
      </p>
      <Feedback id="chatInputError" tone="error" className="mt-3" hidden={!error}>
        {error}
      </Feedback>
    </>
  )
}

function usePreference<T>(
  {host, saves}: Props,
  kind: "appearance" | "chat-input",
  field: "appearance" | "send_shortcut",
  adapter: {current(): T; apply(value: T): void; update?(value: T): void},
) {
  const [value, setValue] = useState(() => adapter.current())
  const [status, setStatus] = useState("")
  const [error, setError] = useState("")
  const saved = useRef(value)
  const revision = useRef(0)
  useEffect(() => {
    const sync = () => {
      const next = adapter.current()
      if (!revision.current) saved.current = next
      setValue(next)
    }
    const event = `nitra:${kind}`
    window.addEventListener(event, sync)
    return () => window.removeEventListener(event, sync)
  }, [adapter, kind])
  const onChange = async (choice: T) => {
    const observed = ++revision.current
    setValue(choice)
    setError("")
    setStatus(uiText("保存中…"))
    adapter.update?.(choice)
    try {
      const result = await saves.enqueue(kind, () =>
        host.request<Record<string, T>>(`/api/settings/${kind}`, {
          method: "PUT",
          environment: "local",
          body: JSON.stringify({[field]: choice}),
        }),
      )
      saved.current = result[field] ?? choice
      if (observed !== revision.current) return
      setStatus(uiText(kind === "appearance" ? "已保存" : "已保存并应用"))
    } catch (cause) {
      if (observed !== revision.current) return
      setStatus("")
      setError(message(cause))
    }
    revision.current = 0
    adapter.apply(saved.current)
    setValue(saved.current)
  }
  return {value, onChange, status, error}
}

function AppearancePreference(props: Props) {
  const theme = props.host.preferences.theme
  const fields = usePreference(props, "appearance", "appearance", theme)
  return (
    <form id="appearanceForm" onSubmit={(event) => event.preventDefault()}>
      <AppearanceFields {...fields} onReset={() => void fields.onChange(theme.defaults())} />
    </form>
  )
}

function ShortcutPreference(props: Props) {
  const fields = usePreference(props, "chat-input", "send_shortcut", props.host.preferences.shortcut)
  return (
    <form id="chatInputForm" onSubmit={(event) => event.preventDefault()}>
      <ShortcutFields {...fields} />
    </form>
  )
}

function ResourcePanelPreference({
  adapter,
}: {
  adapter: NonNullable<SettingsHost["preferences"]["resourcePanel"]>
}) {
  const docked = useSyncExternalStore(adapter.subscribe, adapter.current)
  return (
    <>
      <h3>{uiText("布局与导航")}</h3>
      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-label">
            <h3 id="resourcePanelTitle">{uiText("右侧资源栏")}</h3>
            <HelpTip id="resourcePanelHelp" label={uiText("右侧资源栏")}>
              {uiText("抽屉覆盖在对话上方。固定后，资源栏与对话并排显示，窗口较窄时仍以抽屉打开。")}
            </HelpTip>
          </div>
        </div>
        <div className="settings-row-control">
          <fieldset
            className="settings-segments settings-compact-segments"
            aria-labelledby="resourcePanelTitle"
          >
            {[false, true].map((choice) => (
              <label key={String(choice)}>
                <input
                  type="radio"
                  className="sr-only"
                  name="resource_panel_docked"
                  checked={docked === choice}
                  onChange={() => adapter.apply(choice)}
                />
                <span>{choice ? uiText("固定在右侧") : uiText("抽屉")}</span>
              </label>
            ))}
          </fieldset>
        </div>
      </div>
    </>
  )
}

function SidebarListPreference({
  adapter,
}: {
  adapter: NonNullable<SettingsHost["preferences"]["sidebarList"]>
}) {
  const value = useSyncExternalStore(adapter.subscribe, adapter.current)
  const grouped = value.mode !== "recent"
  return (
    <>
      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-label">
            <h3 id="sidebarListTitle">{uiText("侧栏对话列表")}</h3>
            <HelpTip id="sidebarListHelp" label={uiText("侧栏对话列表")}>
              {uiText("按项目分组展示对话，或按最近活动时间平铺显示。")}
            </HelpTip>
          </div>
        </div>
        <div className="settings-row-control">
          <fieldset
            id="sidebarListModeGroup"
            className="settings-segments settings-compact-segments"
            aria-labelledby="sidebarListTitle"
          >
            {(["grouped", "recent"] as const).map((mode) => (
              <label key={mode}>
                <input
                  type="radio"
                  className="sr-only"
                  name="sidebar_list_mode"
                  value={mode}
                  checked={value.mode === mode}
                  onChange={() => adapter.apply({...value, mode})}
                />
                <span>{mode === "grouped" ? uiText("分组") : uiText("按时间")}</span>
              </label>
            ))}
          </fieldset>
        </div>
      </div>
      {grouped && (
        // biome-ignore lint/a11y/useSemanticElements: Preserves the shared settings subpanel layout for display checkboxes.
        <div
          id="sidebarProjectDisplayOptions"
          className="settings-subpanel settings-checkbox-group"
          role="group"
          aria-label={uiText("项目分组显示")}
        >
          <Check
            name="icons"
            checked={value.icons}
            label={uiText("显示项目图标")}
            onChange={(event) => adapter.apply({...value, icons: event.currentTarget.checked})}
          />
          <Check
            name="counts"
            checked={value.counts}
            label={uiText("显示项目对话数量")}
            onChange={(event) => adapter.apply({...value, counts: event.currentTarget.checked})}
          />
        </div>
      )}
    </>
  )
}

function LanguagePreference({host}: Props) {
  const saved = host.preferences.language
  const [value, setValue] = useState(saved)
  const [pending, setPending] = useState(false)
  const [status, setStatus] = useState("")
  const save = async () => {
    if (pending) return
    setPending(true)
    try {
      if (!(await host.preferences.flushDrafts()))
        throw new Error(uiText("草稿尚未保存，暂不重新加载。请保持页面打开后重试。"))
      await host.request("/api/settings/language", {
        method: "PUT",
        environment: "local",
        body: JSON.stringify({language: value}),
      })
      host.preferences.reload()
    } catch (cause) {
      setStatus(message(cause))
      setPending(false)
    }
  }
  return (
    <form
      id="languageForm"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <LanguageFields
        value={value}
        saved={saved}
        onChange={(next) => {
          setValue(next)
          setStatus("")
        }}
        onCancel={() => {
          setValue(saved)
          setStatus("")
        }}
        onSave={() => {
          void save()
        }}
        pending={pending}
        status={status}
      />
    </form>
  )
}

export function mountPreferences(host: SettingsHost, saves: Queue) {
  const entries = [
    [
      "#resourcePanelPreferenceMount",
      host.preferences.resourcePanel && (
        <ResourcePanelPreference key="resource-panel" adapter={host.preferences.resourcePanel} />
      ),
    ],
    [
      "#sidebarListPreferenceMount",
      host.preferences.sidebarList && (
        <SidebarListPreference key="sidebar-list" adapter={host.preferences.sidebarList} />
      ),
    ],
    ["#appearanceForm", <AppearancePreference key="appearance" host={host} saves={saves} />],
    ["#chatInputForm", <ShortcutPreference key="chat-input" host={host} saves={saves} />],
    ["#languageForm", <LanguagePreference key="language" host={host} saves={saves} />],
  ] as const
  const roots = entries.map(([selector, content]) => {
    const container = control(selector).parentElement
    if (!container) throw new Error(`Missing preference card: ${selector}`)
    const root = createRecoverableRoot(container)
    flushSync(() => root.render(content))
    return root
  })
  // The legacy shell mounts preferences at startup. Share the on-demand settings
  // bundle with the direct page without loading it for every conversation.
  const activity = document.getElementById("composerActivityMount")
  const prompts = document.getElementById("agentInstructionsMount")
  let disposed = false
  const cleanup: Array<() => void> = []
  const observer =
    window.IntersectionObserver &&
    new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting || disposed) continue
        const container = entry.target as HTMLElement
        observer.unobserve(container)
        const path = "/ui/settings-page.js"
        void import(/* @vite-ignore */ path)
          .then((module: typeof import("./composer-activity") & typeof import("./agent-prompts")) => {
            if (disposed) return
            cleanup.push(
              container === activity
                ? module.mountActivityFields(container, host, saves)
                : module.mountPromptSettings(container, host),
            )
          })
          .catch(() => {
            if (!disposed) container.textContent = uiText("资源加载失败，请重试或关闭此标签页。")
          })
      }
    })
  if (activity) observer?.observe(activity)
  if (prompts) observer?.observe(prompts)
  return () => {
    disposed = true
    observer?.disconnect()
    for (const unmount of cleanup) unmount()
    for (const root of roots) root.unmount()
  }
}
