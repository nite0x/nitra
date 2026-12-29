import {Activity, Check as CheckIcon} from "lucide-react"
import {uiText} from "@/shared/i18n"
import {Feedback} from "@/shared/ui/feedback/message"
import {Check} from "@/shared/ui/forms/check"
import {SectionHeading} from "@/shared/ui/layout/section-heading"
import {Button} from "@/shared/ui/primitives/button"
import {type AppearancePreferences, defaultAppearance} from "../model/contracts"

const modes = [
  ["light", "浅色"],
  ["dark", "深色"],
  ["system", "跟随系统"],
] as const
const accents = [
  ["graphite", "石墨灰"],
  ["blue", "经典蓝"],
  ["violet", "经典蓝紫"],
  ["mint", "Nitra 薄荷"],
] as const
const states = [
  ["default", "默认"],
  ["hover", "悬停"],
  ["pressed", "按下"],
  ["selected", "选中"],
  ["inactive", "未聚焦"],
] as const

function MiniWorkspace({scheme}: {scheme: "light" | "dark"}) {
  return (
    <span data-preview-scheme={scheme}>
      <span className="theme-mini-nav">
        <i />
        <i />
        <i />
      </span>
      <span className="theme-mini-content">
        <i />
        <i />
        <i />
        <span />
      </span>
    </span>
  )
}

export function AppearanceFields({
  value = defaultAppearance,
  onChange,
  onReset,
  status = "",
  error = "",
}: {
  value?: AppearancePreferences
  onChange?: (value: AppearancePreferences) => void
  onReset?: () => void
  status?: string
  error?: string
}) {
  return (
    <>
      <SectionHeading
        id="appearanceTitle"
        title={uiText("外观")}
        className="settings-card-heading"
        actions={
          <div className="appearance-actions">
            <span id="appearanceStatus" role="status" className="settings-inline-status">
              {status}
            </span>
            <Button type="button" variant="ghost" size="sm" id="resetAppearance" onClick={onReset}>
              {uiText("恢复默认")}
            </Button>
          </div>
        }
      />
      <div className="appearance-options">
        <fieldset id="colorThemeGroup" className="settings-theme-grid">
          <legend>{uiText("外观模式")}</legend>
          {modes.map(([mode, label]) => (
            <label key={mode} className="settings-theme-option">
              <input
                type="radio"
                className="sr-only"
                name="appearance_mode"
                value={mode}
                checked={value.mode === mode}
                readOnly={!onChange}
                onChange={() => onChange?.({...value, mode})}
              />
              <span className="theme-mini" aria-hidden="true">
                {mode !== "dark" && <MiniWorkspace scheme="light" />}
                {mode !== "light" && <MiniWorkspace scheme="dark" />}
              </span>
              <span>{uiText(label)}</span>
            </label>
          ))}
        </fieldset>
        <fieldset className="appearance-accents">
          <legend>{uiText("强调色")}</legend>
          {accents.map(([accent, label]) => (
            <label key={accent}>
              <input
                type="radio"
                className="sr-only"
                name="appearance_accent"
                value={accent}
                checked={value.accent === accent}
                readOnly={!onChange}
                onChange={() => onChange?.({...value, accent})}
              />
              <span className="accent-swatch" aria-hidden="true">
                {value.accent === accent && <CheckIcon size={13} strokeWidth={2.5} />}
              </span>
              {uiText(label)}
            </label>
          ))}
        </fieldset>
        <div className="settings-checkbox-group">
          <Check
            name="backgroundTint"
            role="switch"
            checked={value.backgroundTint}
            readOnly={!onChange}
            aria-label={uiText("侧边栏背景染色")}
            aria-describedby="tintDescription"
            label={
              <>
                {uiText("侧边栏背景染色")}
                <span id="tintDescription" className="settings-help">
                  {uiText("为侧边栏和次级工具区域添加淡淡的强调色。")}
                </span>
              </>
            }
            onChange={(event) => onChange?.({...value, backgroundTint: event.currentTarget.checked})}
          />
        </div>
        <figure className="appearance-states">
          <figcaption>{uiText("交互预览")}</figcaption>
          {states.map(([state, label]) => (
            <div key={state}>
              <Button asChild variant="ghost" size="sm">
                <span data-preview-state={state} aria-hidden="true">
                  <Activity />
                  <span>{uiText("运行中心")}</span>
                </span>
              </Button>
              {uiText(label)}
            </div>
          ))}
        </figure>
      </div>
      <Feedback id="appearanceError" tone="error" className="mt-3" hidden={!error}>
        {error}
      </Feedback>
    </>
  )
}
