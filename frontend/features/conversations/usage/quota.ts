import {createAPIClient} from "@/core/api-client"
import {uiText, uiLocale} from "@/shared/i18n"

interface LimitWindow { usedPercent?: number | null; windowDurationMins?: number | null; resetsAt?: number | null }
interface LimitSnapshot { limitId?: string; limitName?: string; planType?: string; primary?: LimitWindow | null; secondary?: LimitWindow | null }
export interface ResetCard { id: string; resetType: string; status: string; expiresAt?: number | null; title?: string | null }
export interface CodexRateLimits { rateLimits?: LimitSnapshot | null; rateLimitsByLimitId?: Record<string, LimitSnapshot>; rateLimitResetCredits?: {availableCount: number; credits?: ResetCard[] | null} | null; checkedAt?: number }

export function quotaWindows(data?: CodexRateLimits) {
  const buckets = Object.entries(data?.rateLimitsByLimitId || {})
  if (!buckets.length && data?.rateLimits) buckets.push([data.rateLimits.limitId || "codex", data.rateLimits])
  return buckets.flatMap(([id, bucket]) => (["primary", "secondary"] as const).flatMap(key => {
    const window = bucket[key]
    if (!window) return []
    const used = window.usedPercent
    const remaining = typeof used === "number" && Number.isFinite(used) ? Math.max(0, Math.min(100, 100 - used)) : null
    return [{ key: `${id}:${key}`, bucket: bucket.limitName || (id === "codex" ? "Codex" : id), id, plan: bucket.planType, ...window, remaining }]
  }))
}

export function quotaDuration(minutes?: number | null) {
  if (!minutes || minutes <= 0) return uiText("额度窗口")
  if (minutes === 10080) return uiText("每周额度")
  if (minutes % 1440 === 0) return uiText("{0} 天额度", minutes / 1440)
  if (minutes % 60 === 0) return uiText("{0} 小时额度", minutes / 60)
  return uiText("{0} 分钟额度", minutes)
}

export const percent = (value: number) => `${Number(value.toFixed(1))}%`
export const resetTime = (seconds?: number | null) => seconds && seconds > 0 ? new Date(seconds * 1000).toLocaleString(uiLocale(), { month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit", hour12:false }) : null

export async function quotaRequest<T>(path: string, environment: string, init: RequestInit = {}): Promise<T> {
  const token = document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content || ""
  const request = createAPIClient({
    token, context: () => ({environment, revision:0}),
    read: (url, options) => fetch(url, options), text:uiText,
  })
  return request<T>(path, {...init, environment})
}

export interface CursorUsage {
  windows: {id: string; used_percent: number | null; used_cents?: number; limit_cents?: number}[]
  reset_at?: number
  unlimited: boolean
  checked_at: number
}
export const cursorRemaining = (used: number | null) => typeof used === "number" && Number.isFinite(used) && used >= 0 ? Math.max(0, Math.min(100, 100 - used)) : null
