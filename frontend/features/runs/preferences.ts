import {hostCapabilities} from "@/shared/lib/host-capabilities"
import { useCallback, useEffect, useRef, useState } from "react"
import { uiText as t } from "@/shared/i18n"
import { request } from "./common"
import { agentName, boardPhase, priority, stepName, duration, envKey, envName, keyOf, pending, phase, projectKey, projectName,
  waitDuration, type Run } from "./model"

export const groups = {
  none: t("不分组"), state: t("按状态"), project: t("按项目"), env: t("按运行环境"), agent: t("按 Agent"),
}
export const sorts = {
  default: t("默认顺序"), priority: t("待处理优先"), recent: t("最近更新"),
  duration: t("运行时长"), waiting: t("等待时长"), manual: t("手动排序"),
}
export const sizes = { auto: t("自动"), small: t("小"), medium: t("中"), large: t("大") }
export const phases = {
  approval: t("待授权"), question: t("待回答"), failed: t("失败"), running: t("运行中"),
  verification:t("验证失败"), review: t("待验收"), ended: t("最近完成"), unknown: t("状态未知"),
}
export type Preferences = {
  group: keyof typeof groups
  sort: keyof typeof sorts
  size: keyof typeof sizes
  manual: string[]
  pins: string[]
  pinOrder?: string[]
  folded: string[]
  project: string
  env: string
  agent: string
  detail: string
}
export const noFilters = { project: "", env:"", agent:"", detail:"" }
export const defaults: Preferences = { group:"state", sort:"default", size:"large", manual:[], pins:[], folded:[], ...noFilters }
const key = "run-center.v1"
const url = "/api/settings/pane-layout?context=" + key
const validText = (v: unknown): v is string => typeof v === "string" && v.length < 4096
function keys(v: unknown) {
  return Array.isArray(v) ? [...new Set(v.filter(validText))] : []
}
export function parsePreferences(data: unknown): Preferences {
  if (!data || typeof data !== "object") return defaults
  const value = data as Partial<Preferences>
  return {
    group:validText(value.group) && Object.hasOwn(groups,value.group) ? value.group : defaults.group,
    sort:validText(value.sort) && Object.hasOwn(sorts,value.sort) ? value.sort : "default",
    size:validText(value.size) && Object.hasOwn(sizes,value.size) ? value.size : defaults.size,
    ...(value.pinOrder ? {pinOrder:keys(value.pinOrder)} : {}),
    manual:keys(value.manual), pins:keys(value.pins), folded:keys(value.folded),
    project:validText(value.project) ? value.project : "",
    agent:validText(value.agent) ? value.agent : "",
    env:validText(value.env) ? value.env : "",
    detail:validText(value.detail) && Object.hasOwn(phases,value.detail) ? value.detail : "",
  }
}
type RecordData = { layout: unknown; updatedAt?: number }
function cached(): RecordData {
  try { return JSON.parse(localStorage.getItem(key) || "null") || {layout:null} }
  catch { return {layout:null} }
}
// Use an independent layout context for the desktop's changing loopback port.
// The local copy covers immediate reload and offline/failed durable saves.
export function usePreferences() {
  const [prefs, set] = useState(() => parsePreferences(cached().layout))
  const [error, report] = useState("")
  const stamp = useRef(0)
  const current = useRef(prefs)
  useEffect(() => {
    if (!hostCapabilities.syncLayout) return
    const controller = new AbortController()
    request<RecordData>(url, {signal:controller.signal}).then(saved => {
      if (controller.signal.aborted || stamp.current || !saved.layout ||
        (saved.updatedAt || 0) < (cached().updatedAt || 0)) return
      current.current = parsePreferences(saved.layout)
      set(current.current)
    }).catch(() => {
      if (!controller.signal.aborted) report(t("无法读取已保存的显示选项"))
    })
    return () => controller.abort()
  }, [])
  const update = useCallback((patch: Partial<Preferences>) => {
    const layout = {...current.current, ...patch}
    current.current = layout
    set(layout)
    const updatedAt = Math.max(stamp.current+1,Date.now())
    stamp.current = updatedAt
    const body = JSON.stringify({version:1,context:key,updatedAt,layout})
    try { localStorage.setItem(key,body) } catch { /* The server is authoritative. */ }
    report("")
    if (!hostCapabilities.syncLayout) return
    void request(url, {method:"PUT", body}).catch(() => {
      if (stamp.current === updatedAt) report(t("显示选项未能同步"))
    })
  }, [])
  return [prefs, update, error] as const
}

export function ordered(rows: Run[], prefs: Preferences, now: number) {
  const manual = new Map(prefs.manual.map((v,i) => [v,i]))
  const pins = new Map(prefs.pins.map((v,i) => [v,i]))
  const score = (r: Run, id: string) => {
    switch (prefs.sort) {
      case "manual": return manual.get(id) ?? Infinity
      case "priority": return priority[boardPhase(r)]
      case "duration": return -(duration(r,now) ?? -1)
      case "waiting": return -(waitDuration(r,now) ?? -1)
      case "recent": return -(r.updated || r.pulse?.at(-1) || r.ended || r.started)
      default: return prefs.group === "state" ? priority[boardPhase(r)] : 0
    }
  }
  return rows.map(row => {
    const id = keyOf(row)
    return {row,id,pin:pins.get(id) ?? Infinity,score:score(row,id)}
  }).sort((a,b) => a.pin-b.pin || a.score-b.score ||
    (prefs.sort === "default" && boardPhase(a.row) === "ended" && boardPhase(b.row) === "ended"
      ? Number(!!b.row.unread)-Number(!!a.row.unread) || (b.row.ended || 0)-(a.row.ended || 0) : 0) ||
    (prefs.sort === "priority" ? (waitDuration(b.row,now) ?? -1)-(waitDuration(a.row,now) ?? -1) : 0) ||
    b.row.started-a.row.started || a.id.localeCompare(b.id)).map(item => item.row)
}

// Only rewrite slots occupied by the visible group. Preserve filtered, pinned
// and temporarily disconnected identities in their original relative order.
export function moved(order: string[], group: string[], from: string, to: string) {
  const visible = new Set(group)
  const slots = order.filter(id => visible.has(id))
  const a = slots.indexOf(from), b = slots.indexOf(to)
  if (a < 0 || b < 0 || a === b) return order
  slots.splice(b,0,...slots.splice(a,1))
  let i = 0
  return order.map(id => visible.has(id) ? slots[i++] : id)
}
export function matches(row: Run, prefs: Preferences, search: string) {
  return (!prefs.env || prefs.env === envKey(row)) && (!prefs.project || prefs.project === projectKey(row)) &&
    (!prefs.agent || prefs.agent === (row.provider || row.kind)) &&
    (!search || [row.title,row.delegation?.title,row.session_name,row.session,row.cwd,projectName(row),row.branch,row.provider,
      agentName(row),envName(row),row.pid,...(row.ports || []),...(row.attention || []),
      ...(row.files || []).map(f => f.path),...(row.steps || []).map(stepName)]
      .join(" ").toLowerCase().includes(search))
}
export type Scope = "all" | "running" | "pending" | "ended" | "away"
export function inScope(row: Run, scope: Scope, away: string[]) {
  switch (scope) {
    case "all": return true
    case "pending": return pending(row)
    case "away": return away.includes(keyOf(row))
    default: return phase(row) === scope
  }
}
