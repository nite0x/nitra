export type SidebarMode = "collapsed" | "expanded" | "floating"
export interface Bounds { x: number; y: number; width: number; height: number }

export const SIDEBAR_LAYOUT = {
  collapsedWidth: 74, macWidth: 76,
  expandedMinWidth: 220, expandedDefaultWidth: 260, expandedMaxWidth: 360,
  collapseThreshold: 150, expandThreshold: 180,
  detachDistance: 40, snapDistance: 24, unsnapDistance: 36,
  floatingDefaultWidth: 320, floatingMinWidth: 240, floatingMaxWidth: 480,
  floatingMinHeight: 180, floatingHeightRatio: 0.86, margin: 8, dividerHitWidth: 8,
}
const layout = SIDEBAR_LAYOUT
const clamp = (value: number, min: number, max: number) => Math.round(Math.min(max, Math.max(min, value)))

export function effectiveSidebarMode(mode: SidebarMode, max: number): SidebarMode {
  return mode === "expanded" && max < layout.expandedMinWidth ? "floating" : mode
}

export function sidebarPreview(raw: number, rail: number, max: number, previous: number, detached: boolean) {
  const expanded = previous === rail ? raw > layout.expandThreshold : raw >= layout.collapseThreshold
  const fits = max >= layout.expandedMinWidth
  const detach = expanded && (!fits || (detached ? raw - max >= layout.snapDistance : raw - max > layout.detachDistance))
  return {
    width: expanded && fits ? clamp(raw, layout.expandedMinWidth, max) : rail,
    detach,
    limit: expanded && !detach && raw > max,
  }
}

export function shouldDock(distance: number, active: boolean) {
  return active ? Math.abs(distance) <= layout.unsnapDistance : Math.abs(distance) < layout.snapDistance
}

export function fitPanel(bounds: Bounds, viewport: {width:number; height:number}, railRight: number, top = layout.margin): Bounds {
  const left = Math.min(railRight + layout.dividerHitWidth, Math.max(layout.margin, viewport.width - layout.margin - 1))
  const width = clamp(bounds.width, layout.floatingMinWidth, Math.max(1, viewport.width - left - layout.margin))
  const height = clamp(bounds.height, layout.floatingMinHeight, Math.max(1, viewport.height - top - layout.margin))
  return {
    x: clamp(bounds.x, left, viewport.width - width - layout.margin),
    y: clamp(bounds.y, top, viewport.height - height - layout.margin),
    width, height,
  }
}
