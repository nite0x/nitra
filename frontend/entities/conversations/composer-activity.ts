import {useSyncExternalStore} from "react"

export type ComposerActivityEffect = "flow" | "breathe" | "wave"
export interface ComposerActivitySettings {
  enabled: boolean
  effect: ComposerActivityEffect
  speed: number
  brightness: number
}

export const defaults: ComposerActivitySettings = {
  enabled: true,
  effect: "flow",
  speed: 0.7,
  brightness: 0.65,
}

function clamp(value: unknown, fallback: number, min: number, max: number, scale: number) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.round(Math.min(max, Math.max(min, value)) * scale) / scale
    : fallback
}

export function parseActivity(raw: string): ComposerActivitySettings {
  try {
    const v = JSON.parse(raw)
    return {
      enabled: typeof v.enabled === "boolean" ? v.enabled : defaults.enabled,
      effect: v.effect === "wave" || v.effect === "breathe" ? v.effect : defaults.effect,
      speed: clamp(v.speed, defaults.speed, 0.5, 2, 10),
      brightness: clamp(v.brightness, defaults.brightness, 0.1, 1, 20),
    }
  } catch {
    return defaults
  }
}

// Settings and conversation roots may be in separate frontend bundles.
const meta = () => document.querySelector<HTMLMetaElement>('meta[name="ui-composer-activity"]')
const event = "nitra:composer-activity"
function subscribe(listener: () => void) {
  window.addEventListener(event, listener)
  return () => window.removeEventListener(event, listener)
}
let last: string | undefined
let snapshot = defaults
function current() {
  const raw = meta()?.content ?? ""
  if (raw !== last) {
    last = raw
    snapshot = parseActivity(raw)
  }
  return snapshot
}
export function useComposerActivity() {
  return useSyncExternalStore(subscribe, current, () => defaults)
}
export function applyActivity(settings: ComposerActivitySettings) {
  const target = meta()
  if (target) target.content = JSON.stringify(settings)
  window.dispatchEvent(new Event(event))
}
