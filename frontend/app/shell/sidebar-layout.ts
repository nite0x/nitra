export type SidebarMode = "docked" | "floating"
const anchors = ["top-left","middle-left","bottom-left","top-right","middle-right","bottom-right","top","bottom"] as const
type ToolbarAnchor = typeof anchors[number]
type Viewport = {width: number; height: number; top?: number}
export interface ToolbarPosition {x: number; y: number; anchor?: ToolbarAnchor}
export interface SidebarLayoutState {avoid?:boolean; mode: SidebarMode; dockedWidth: number; toolbarPosition: ToolbarPosition | null}
export const SIDEBAR_STORAGE_KEY = "workhub:sidebar-layout:v2"
export const SIDEBAR_LAYOUT = {
  expandedMinWidth: 220, expandedDefaultWidth: 260, expandedMaxWidth: 360,
  collapseThreshold: 150, dividerHitWidth: 8, toolbarWidth: 52, margin: 8,
}
export function effectiveSidebarMode(mode: SidebarMode, maximum: number): SidebarMode {
  return maximum < SIDEBAR_LAYOUT.expandedMinWidth ? "floating" : mode
}
export function sidebarDragWidth(raw: number, maximum: number) {
  const {expandedMinWidth, collapseThreshold} = SIDEBAR_LAYOUT
  return raw < collapseThreshold ? 0 : Math.round(Math.max(expandedMinWidth, Math.min(maximum, raw)))
}
// Choose the drop zone from the pointer, before the tall toolbar is clamped.
export function snapToolbar({x,y}: ToolbarPosition, {width,height}: Viewport, previous?: ToolbarAnchor): ToolbarAnchor {
  const buffer = 16
  const left = previous && Math.abs(x-width/2) <= buffer ? previous.endsWith("left") : x < width/2
  const band = y < height*.3 + (previous?.startsWith("top") ? buffer : -buffer) ? "top"
    : y > height*.7 + (previous?.startsWith("bottom") ? -buffer : buffer) ? "bottom" : "middle"
  if (band !== "middle" && Math.abs(x-width/2) < width*.2) return band
  return `${band}-${left ? "left" : "right"}`
}
export function toolbarTarget(anchor: ToolbarAnchor, viewport: Viewport, height: number, width = SIDEBAR_LAYOUT.toolbarWidth): ToolbarPosition {
  const inset = 12
  const x = anchor.endsWith("left") ? inset : anchor.endsWith("right") ? viewport.width - width - inset : (viewport.width-width)/2
  const space = viewport.height - height
  const y = anchor.startsWith("top") ? inset : anchor.startsWith("bottom") ? space - inset : space/2
  return {x,y}
}
export function fitToolbar(position: ToolbarPosition, viewport: Viewport, height: number, width = SIDEBAR_LAYOUT.toolbarWidth): ToolbarPosition {
  const {margin} = SIDEBAR_LAYOUT
  const x = Math.round(Math.max(margin, Math.min(position.x, viewport.width - width - margin)))
  const top = viewport.top ?? margin
  return {x, y: Math.round(Math.max(top, Math.min(position.y, viewport.height - height - margin)))}
}
export function readSidebarLayout(storage: Pick<Storage,"getItem" | "setItem" | "removeItem">): SidebarLayoutState {
  const state: SidebarLayoutState = {mode:"floating", dockedWidth:SIDEBAR_LAYOUT.expandedDefaultWidth, toolbarPosition:null}
  try {
    const raw = storage.getItem(SIDEBAR_STORAGE_KEY)
    let value = null
    try { value = JSON.parse(raw ?? "null") } catch { /* Normalize malformed layouts below. */ }
    if (raw === null) {
      const collapsed = storage.getItem("workhub:sidebar-collapsed:v1")
      const legacy = storage.getItem("workhub:collapsed-mode:v1")
      if (collapsed !== "true" && (legacy === "expanded" || (legacy === null && collapsed === "false"))) state.mode = "docked"
      for (const key of ["workhub:desktop-list-width:v1","workhub:conversation-list-width:v1"]) {
        const width = Number(storage.getItem(key))
        if (width >= 220 && width <= 520) { state.dockedWidth = Math.min(width,360); break }
      }
    } else {
      // Only an explicit wide preference survives. The old compact pin and lastFixed are retired.
      if (value?.mode === "docked" || value?.mode === "expanded") state.mode = "docked"
      if (typeof value?.avoid === "boolean") state.avoid = value.avoid
      const width = Number(value?.dockedWidth)
      if (Number.isFinite(width) && width >= SIDEBAR_LAYOUT.expandedMinWidth) state.dockedWidth = Math.min(SIDEBAR_LAYOUT.expandedMaxWidth,width)
      const pos = value?.toolbarPosition
      const anchor = anchors.find(item => item === pos?.anchor)
      if (Number.isFinite(pos?.x) && Number.isFinite(pos?.y)) state.toolbarPosition = {x:pos.x,y:pos.y,...(anchor && {anchor})}
    }
    const normalized = JSON.stringify(state)
    if (raw !== normalized) storage.setItem(SIDEBAR_STORAGE_KEY,normalized)
    if (raw === null) for (const key of ["workhub:sidebar-collapsed:v1","workhub:collapsed-mode:v1","workhub:sidebar-floating-bounds:v1"]) storage.removeItem(key)
  } catch { /* A failed write must not discard the loaded preference. */ }
  return state
}
