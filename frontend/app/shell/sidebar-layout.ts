// "compact" is the persisted left pin of the same toolbar (v2 layouts).
export type SidebarMode = "docked" | "compact" | "floating"
const anchors = ["top-left","middle-left","bottom-left","top-right","middle-right","bottom-right"] as const
type ToolbarAnchor = typeof anchors[number]
type Viewport = {width: number; height: number}
export interface ToolbarPosition {x: number; y: number; anchor?: ToolbarAnchor}
export interface SidebarLayoutState {avoid?:boolean; mode: SidebarMode; lastFixed?: "compact" | "docked"; dockedWidth: number; toolbarPosition: ToolbarPosition | null}
export const SIDEBAR_STORAGE_KEY = "workhub:sidebar-layout:v2"
export const SIDEBAR_LAYOUT = {
  expandedMinWidth: 220, expandedDefaultWidth: 260, expandedMaxWidth: 360,
  compactWidth: 56, collapseThreshold: 150, dividerHitWidth: 8, toolbarWidth: 52, margin: 8, toolbarTop: 48,
}
export function effectiveSidebarMode(mode: SidebarMode, maximum: number): SidebarMode {
  if (mode === "floating" || maximum < SIDEBAR_LAYOUT.compactWidth) return "floating"
  return mode === "compact" || maximum < SIDEBAR_LAYOUT.expandedMinWidth ? "compact" : "docked"
}
export function sidebarDragWidth(raw: number, maximum: number, restoreWidth?: number) {
  const {expandedMinWidth, collapseThreshold, compactWidth} = SIDEBAR_LAYOUT
  if (raw < collapseThreshold) return compactWidth
  const target = restoreWidth !== undefined && raw < expandedMinWidth ? restoreWidth : raw
  return Math.round(Math.max(expandedMinWidth, Math.min(maximum, target)))
}
// Choose the drop zone from the pointer, before the tall toolbar is clamped.
export function snapToolbar({x,y}: ToolbarPosition, {width,height}: Viewport, previous?: ToolbarAnchor): ToolbarAnchor {
  const buffer = 16
  const left = previous && Math.abs(x-width/2) <= buffer ? previous.endsWith("left") : x < width/2
  const band = y < height*.3 + (previous?.startsWith("top") ? buffer : -buffer) ? "top"
    : y > height*.7 + (previous?.startsWith("bottom") ? -buffer : buffer) ? "bottom" : "middle"
  return `${band}-${left ? "left" : "right"}`
}
export function toolbarTarget(anchor: ToolbarAnchor, viewport: Viewport, height: number): ToolbarPosition {
  const inset = 12
  const x = anchor.endsWith("left") ? inset : viewport.width - SIDEBAR_LAYOUT.toolbarWidth - inset
  const space = viewport.height - height
  const y = anchor.startsWith("top") ? inset : anchor.startsWith("bottom") ? space - inset : space/2
  return {x,y}
}
export function fitToolbar(position: ToolbarPosition, viewport: Viewport, height: number): ToolbarPosition {
  const {margin,toolbarWidth} = SIDEBAR_LAYOUT
  const x = Math.round(Math.max(margin, Math.min(position.x, viewport.width - toolbarWidth - margin)))
  const top = SIDEBAR_LAYOUT.toolbarTop
  return {x, y: Math.round(Math.max(top, Math.min(position.y, viewport.height - height - margin)))}
}
export function readSidebarLayout(storage: Pick<Storage,"getItem" | "setItem" | "removeItem">): SidebarLayoutState {
  const defaults: SidebarLayoutState = {mode:"docked", dockedWidth:260, toolbarPosition:null}
  try {
    const value = JSON.parse(storage.getItem(SIDEBAR_STORAGE_KEY) || "null")
    if (value && (value.mode === "docked" || value.mode === "compact" || value.mode === "floating")) {
      const width = Number(value.dockedWidth)
      const pos = value.toolbarPosition
      const anchor = anchors.find(item => item === pos?.anchor)
      return {mode:value.mode, ...(value.avoid===false && {avoid:false}),
        ...(value.lastFixed === "compact" || value.lastFixed === "docked" ? {lastFixed:value.lastFixed} : {}),
        dockedWidth:Number.isFinite(width) && width >= 220 ? Math.min(360,width) : 260,
        toolbarPosition:pos && Number.isFinite(pos.x) && Number.isFinite(pos.y) ? {x:pos.x,y:pos.y,...(anchor && {anchor})} : null}
    }
    const collapsed = storage.getItem("workhub:sidebar-collapsed:v1")
    const legacyMode = storage.getItem("workhub:collapsed-mode:v1")
    defaults.mode = collapsed === "true" || legacyMode === "floating" || legacyMode === "collapsed" ? "floating" : "docked"
    for (const key of ["workhub:desktop-list-width:v1","workhub:conversation-list-width:v1"]) {
      const width = Number(storage.getItem(key))
      if (width >= 220 && width <= 520) { defaults.dockedWidth = Math.min(width,360); break }
    }
    storage.setItem(SIDEBAR_STORAGE_KEY,JSON.stringify(defaults))
    for (const key of ["workhub:sidebar-collapsed:v1","workhub:collapsed-mode:v1","workhub:sidebar-floating-bounds:v1"]) storage.removeItem(key)
  } catch { /* Unavailable storage keeps an in-memory layout. */ }
  return defaults
}
