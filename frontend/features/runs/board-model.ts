import { uiText as t } from "@/shared/i18n"
import { agentName, envKey, envName, keyOf, boardPhase, projectKey, projectName, type Run } from "./model"
import type { Preferences } from "./preferences"

type Grouping = Pick<Preferences, "group" | "pins" | "folded">
type Density = Exclude<Preferences["size"], "auto">

export type Batch = { key: string; title: string; items: Run[]; folded: boolean }

function bucket(row: Run) {
  const state = boardPhase(row)
  return state === "ended" ? "ended" : state === "running" || state === "unknown" ? "running" : "pending"
}

export function groupKey(row: Run, { group, pins }: Pick<Grouping,"group"|"pins">) {
  // Always use one continuous grid without grouping, including pinned cards.
  if (group === "none") return ""
  if (group === "state") return `state:${bucket(row)}`
  if (pins.includes(keyOf(row))) return "pinned"
  if (group === "agent") return `agent:${row.provider || row.kind}`
  if (group === "env") return `env:${envKey(row)}`
  return `project:${projectKey(row)}`
}

function groupTitle(row: Run, key: string, group: Grouping["group"]) {
  if (key === "pinned") return t("已固定")
  if (group === "state") return bucket(row) === "pending" ? t("待处理") : bucket(row) === "ended" ? t("最近完成") : t("运行中")
  if (group === "agent") return agentName(row)
  if (group === "env") return envName(row)
  if (group === "project") return projectName(row)
  return ""
}

export function batches(rows: Run[], prefs: Grouping) {
  const groups = new Map<string, Batch>()
  for (const row of rows) {
    const key = groupKey(row, prefs)
    let batch = groups.get(key)
    if (!batch) {
      batch = { key, title: groupTitle(row, key, prefs.group), folded: !!key && prefs.folded.includes(key), items: [] }
      groups.set(key, batch)
    }
    batch.items.push(row)
  }
  const rank = ["state:pending", "state:running", "state:ended"]
  const result = Array.from(groups.values())
  return prefs.group === "state" ? result.sort((a,b) => rank.indexOf(a.key) - rank.indexOf(b.key)) : result
}

const sizes = {
  large: { pitch: 386, height: 254, gap: 12 },
  medium: { pitch: 298, height: 184, gap: 12 },
  small: { pitch: 260, height: 123, gap: 9 },
}

export function layout(groups: Batch[], { size, group }: Pick<Preferences, "size" | "group">, width: number, height: number, fullRows = false, singleColumn = false) {
  const count = groups.reduce((sum, batch) => sum + batch.items.length, 0)
  const fit = (density: Density) => {
    const spec = sizes[density]
    // Keep the five-column desktop arrangement with a docked or collapsed rail.
    const pitch = density === "medium" && width >= spec.pitch * 6 - spec.gap ? 310 : spec.pitch
    const columns = singleColumn ? 1 : Math.max(1, Math.floor((width + spec.gap) / pitch))
    let used = 0
    let consumed = 0
    let line = 0
    const spans = groups.map(batch => {
      const span = !fullRows && group === "project" && batch.key !== "pinned" ? Math.min(batch.items.length, columns) : columns
      if (used + span > columns) {
        consumed += line + 14
        used = line = 0
      }
      used += span
      const rows = batch.folded ? 0 : Math.ceil(batch.items.length / span)
      line = Math.max(line, rows * (spec.height + spec.gap) + (batch.title ? 36 : 0))
      return span
    })
    return { density, columns, spans, fits: consumed + line <= height }
  }
  if (size !== "auto") return fit(size)
  if (count <= 8) {
    const large = fit("large")
    if (large.fits) return large
  }
  if (count <= 12) {
    const medium = fit("medium")
    if (medium.fits) return medium
  }
  return fit("small")
}
