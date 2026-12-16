import { keyOf, phase, pending, projectKey, type Child, type Run } from "./model"

export function groupProjects(rows: Run[]) {
  const projects = new Map<string, Run[]>()
  for (const row of rows) {
    const key = projectKey(row)
    const children = projects.get(key)
    if (children) children.push(row)
    else projects.set(key, [row])
  }
  return Array.from(projects, ([id, runs]) => ({ id, runs }))
}

export function nextRun(rows: Run[], selected: string, direction: number, actionable: boolean) {
  const choices = actionable ? rows.filter((row) => pending(row) || phase(row) === "review") : rows
  const index = choices.findIndex((row) => keyOf(row) === selected)
  return choices[index < 0 ? 0 : (index + direction + choices.length) % choices.length]
}

type Tip =
  | { type: "request" }
  | { type: "child"; child: Child }
  | { type: "port"; port: number }

function tipsFor(row: Run) {
  const tips: Tip[] = []
  if (pending(row)) tips.push({ type: "request" })
  for (const child of row.children || []) tips.push({ type: "child", child })
  for (const port of row.ports || []) tips.push({ type: "port", port })
  return tips
}

type Project = ReturnType<typeof groupProjects>[number]

export const zoomLevel = (scale: number) => Math.min(1.6, Math.max(0.35, Math.round(scale * 100) / 100))

// Keep a single logical coordinate system for edges, nodes and scroll targets.
// Each run owns enough vertical space for all actual children *and* requests,
// so an approval appearing during delegation never hides a running child.
export function layoutCanvas(
  projects: Project[],
  folded: ReadonlySet<string>,
  viewport: { width: number; height: number },
  scale: number,
) {
  const width = Math.max(620, viewport.width / scale)
  const height = viewport.height / scale
  const margin = Math.max(width < 700 ? 10 : 20, (width - 1040) / 2)
  const usable = width - 2 * margin
  const project = { left: margin, width: 138 }
  const run = {
    left: margin + 171 + (usable - 660) * 0.23,
    width: Math.min(338, 300 + (usable - 660) / 3),
  }
  const tipWidth = 150 + (usable - 660) * 0.15
  const tip = { left: width - margin - tipWidth, width: tipWidth }

  const groups = projects.map(({ id, runs }) => ({
    id,
    runs,
    collapsed: folded.has(id),
    nodes: folded.has(id) ? [] : runs.map((row) => {
      const tips = tipsFor(row)
      return { row, units: Math.max(1, tips.length * 0.66), tips }
    }),
  }))
  const total = groups.reduce((sum, group) => sum + (group.collapsed ? 1 :
    group.nodes.reduce((n, node) => n + node.units, 0)), 0)
  const gaps = Math.max(0, projects.length - 1) * 16
  const step = Math.max(62, Math.min(94, (height - gaps - 88) / Math.max(1, total)))
  const content = total * step + gaps
  const planeHeight = Math.max(height, content + 88)
  let cursor = (planeHeight - content) / 2 - 14
  const hubs = groups.map(({ id, runs, collapsed, nodes }) => {
    const start = cursor
    if (collapsed) cursor += step
    const leaves = nodes.map(({ row, units, tips }) => {
      const y = cursor + units * step / 2
      cursor += units * step
      return {
        row,
        y,
        tips: tips.map((item, i) => ({
          ...item,
          y: y + (i - (tips.length - 1) / 2) * step * 0.62,
          key: item.type === "request" ? item.type : item.type === "child" ? `child:${item.child.id}` : `port:${item.port}`,
        })),
      }
    })
    const y = (start + cursor) / 2
    cursor += 16
    return { id, runs, collapsed, y, leaves }
  })
  return { width, height: planeHeight, hubs, project, run, tip }
}
