import {useRef, useState} from "react"
import {
  applyActivity,
  type ComposerActivitySettings,
  defaults,
  useComposerActivity,
} from "@/entities/conversations/composer-activity"
import {ComposerActivityBorder} from "@/entities/conversations/composer-activity-border"
import {uiText} from "@/shared/i18n"
import {Feedback} from "@/shared/ui/feedback/message"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"
import {Check} from "@/shared/ui/forms/check"
import {SectionHeading} from "@/shared/ui/layout/section-heading"
import {Button} from "@/shared/ui/primitives/button"
import {Input} from "@/shared/ui/primitives/input"
import type {SettingsHost} from "../model/contracts"
import type {createSettingsSaveQueue} from "../runtime/save-queue"

const effects = [
  ["flow", "渐变流光"],
  ["breathe", "呼吸边框"],
  ["wave", "顶部光带"],
] as const

export function mountActivityFields(
  container: HTMLElement,
  host: SettingsHost,
  saves: ReturnType<typeof createSettingsSaveQueue>,
) {
  const root = createRecoverableRoot(container)
  root.render(<ActivityFields host={host} saves={saves} />)
  return () => root.unmount()
}

function ActivityFields({
  host,
  saves,
}: {
  host: SettingsHost
  saves: ReturnType<typeof createSettingsSaveQueue>
}) {
  const value = useComposerActivity()
  const saved = useRef(value)
  const revision = useRef(0)
  const [status, setStatus] = useState("")
  const [error, setError] = useState("")
  function change(patch: Partial<ComposerActivitySettings>) {
    const next = {...value, ...patch}
    const observed = ++revision.current
    applyActivity(next)
    setError("")
    setStatus(uiText("保存中…"))
    void saves
      .enqueue("composer-activity", async () => {
        if (observed !== revision.current) return
        await host.request("/api/settings/appearance", {
          method: "PUT",
          environment: "local",
          body: JSON.stringify({composer_activity: next}),
        })
        saved.current = next
        window.dispatchEvent(new CustomEvent("nitra:save-activity", {detail: next}))
        if (observed === revision.current) setStatus(uiText("已保存"))
      })
      .catch((cause) => {
        if (observed !== revision.current) return
        applyActivity(saved.current)
        setStatus("")
        setError(cause instanceof Error ? cause.message : String(cause))
      })
  }
  return (
    <div className="settings-activity">
      <SectionHeading
        id="composerActivityTitle"
        title={uiText("输入框动效")}
        actions={
          <>
            <span role="status" className="settings-inline-status">
              {status}
            </span>
            <Button type="button" size="sm" variant="ghost" onClick={() => change(defaults)}>
              {uiText("恢复默认设置")}
            </Button>
          </>
        }
      />
      <Check
        role="switch"
        checked={value.enabled}
        onChange={(e) => change({enabled: e.target.checked})}
        label={uiText("运行状态动效")}
        aria-describedby="activity-description"
      />
      <p id="activity-description" className="text-muted-foreground text-xs">
        {uiText("Agent 运行时，在对话输入框边框显示动态效果。")}
      </p>
      {value.enabled && (
        <div className="activity-columns">
          <div className="activity-sample">
            <div className="settings-activity-preview">
              <ComposerActivityBorder active preview={value.effect} />
              {uiText("正在处理你的请求…")}
              <div>＋　Nitra　　 ↑</div>
            </div>
          </div>
          <div>
            <fieldset className="settings-segments activity-options">
              <legend>{uiText("动效样式")}</legend>
              {effects.map(([effect, label]) => (
                <label key={effect}>
                  <input
                    className="sr-only"
                    type="radio"
                    name="composer_effect"
                    value={effect}
                    checked={value.effect === effect}
                    onChange={() => change({effect})}
                  />

                  <span className="settings-theme-name">{uiText(label)}</span>
                </label>
              ))}
            </fieldset>
            {(["speed", "brightness"] as const).map((key) => {
              const speed = key === "speed"
              const label = uiText(speed ? "动画速度" : "动画亮度")
              const amount = speed ? value.speed : Math.round(value.brightness * 100)
              const min = speed ? 0.5 : 10
              const max = speed ? 2 : 100
              const formatted = speed ? `${amount.toFixed(1)}×` : `${amount}%`
              return (
                <label htmlFor={`activity-${key}`} key={key} className="settings-activity-slider">
                  {label}
                  <Input
                    id={`activity-${key}`}
                    type="range"
                    className="border-0 p-0 shadow-none accent-primary"
                    aria-label={label}
                    aria-valuetext={formatted}
                    min={min}
                    max={max}
                    style={{
                      background: `linear-gradient(to right,var(--nitra-primary) ${(100 * (amount - min)) / (max - min)}%,var(--nitra-border) 0)`,
                    }}
                    step={speed ? 0.1 : 5}
                    value={amount}
                    onChange={(e) => change({[key]: e.target.valueAsNumber / (speed ? 1 : 100)})}
                  />
                  <span>{formatted}</span>
                </label>
              )
            })}
          </div>
        </div>
      )}
      <Feedback tone="error" hidden={!error}>
        {error}
      </Feedback>
    </div>
  )
}
