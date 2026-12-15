import {Pin} from "lucide-react"
import {createElement} from "react"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"
import {uiText} from "@/shared/i18n"
import {createResizeFrame} from "@/shared/lib/resize-frame"
import {setupSplitResize} from "@/shared/lib/split-resize"
import {type Bounds, fitPanel, panelMinimum, shouldDock, SIDEBAR_LAYOUT as layout} from "./sidebar-layout"

const storageKey = "workhub:sidebar-floating-bounds:v1"

function readBounds() {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) || "null")
    if (value && [value.x,value.y,value.width,value.height].every(Number.isFinite) && value.width > 0 && value.height > 0) {
      return {x:Number(value.x), y:Number(value.y), width:Number(value.width), height:Number(value.height)}
    }
  } catch {}
  return undefined
}

function place(node: HTMLElement, {x,y,width,height}: Bounds) {
  Object.assign(node.style, {left:`${x}px`,top:`${y}px`,width:`${width}px`,height:`${height}px`})
}

export function setupSidebarPanel(panel: HTMLElement, divider: HTMLElement, railWidth: () => number, preferredWidth: () => number, maximum: () => number, pin: () => void) {
  const events = new AbortController()
  const {signal} = events
  const title = document.createElement("div")
  title.className = "sidebar-panel-title"
  title.dataset.noWindowDrag = ""
  title.textContent = uiText("对话")
  const button = document.createElement("button")
  button.type = "button"
  button.className = "window-utility-button"
  button.title = uiText("固定到左侧")
  button.setAttribute("aria-label", button.title)
  const icon = createRecoverableRoot(button)
  icon.render(createElement(Pin, {size:16}))
  button.addEventListener("click", pin, {signal})
  title.append(button)
  panel.prepend(title)
  const ghost = document.createElement("div")
  const hint = document.createElement("span")
  ghost.append(hint)
  ghost.className = "sidebar-preview"
  ghost.hidden = true
  document.body.append(ghost)
  function showPreview(kind: "detach" | "dock", value: Bounds) {
    if (ghost.hidden || ghost.dataset.kind !== kind) {
      ghost.dataset.kind = kind
      hint.textContent = kind === "detach" ? uiText("松开以悬浮") : uiText("松开以固定")
      ghost.hidden = false
    }
    place(ghost,value)
  }
  // The list's own left changes while floating. Only fixed surfaces define the dock.
  let inset = 0
  const railRight = () => {
    const fixed = document.querySelector(".window-header-row[data-docked]") ?? (!panel.hasAttribute("data-floating") ? panel : null)
    if (fixed) inset = Number.parseFloat(getComputedStyle(fixed).left) || 0
    return inset + railWidth()
  }
  const minimum = () => panelMinimum(railWidth(), maximum())
  const fit = (value: Bounds, right = railRight()) => {
    const platform = document.documentElement.dataset.workhubPlatform
    const top = platform === "windows" ? 36 : platform === "macos" && innerWidth < right + layout.floatingMinWidth + 16 ? 44 : layout.margin
    return fitPanel(value, {width:innerWidth,height:innerHeight}, right, top, minimum())
  }
  let saved = readBounds()
  const current = () => {
    const height = Math.round(innerHeight * layout.floatingHeightRatio)
    const right = railRight()
    return fit(saved ?? {x:right+layout.margin,y:(innerHeight-height)/2,width:layout.floatingDefaultWidth,height}, right)
  }
  let bounds = current()
  function save(value: Bounds) {
    saved = bounds = value
    try { localStorage.setItem(storageKey,JSON.stringify(value)) } catch {}
  }
  let detach: Bounds | undefined
  let origin: {right:number; y:number; bounds:Bounds} | undefined
  function preview(raw: number, pointer: PointerEvent, detached: boolean, limit: boolean, width: number) {
    if (!origin) return
    panel.toggleAttribute("data-sidebar-limit",limit)
    divider.style.setProperty("--preview-offset", `${raw - width}px`)
    divider.toggleAttribute("data-preview",!detached && !limit && raw > railWidth() && raw < layout.expandedMinWidth)
    if (!detached) {
      if (detach) ghost.hidden = true
      detach = undefined
      return
    }
    const box = origin.bounds
    // At a constrained maximum the default width may not fit between the rail and pointer.
    const widthAtPointer = Math.min(box.width, Math.max(minimum(), raw - railWidth() - layout.dividerHitWidth))
    const x = origin.right - railWidth() + raw - widthAtPointer
    detach = fit({...box,width:widthAtPointer,x,y:box.y+pointer.clientY-origin.y},origin.right)
    showPreview("detach",detach)
  }
  function clear() {
    ghost.hidden = true
    panel.removeAttribute("data-sidebar-limit")
    divider.removeAttribute("data-preview")
    divider.removeAttribute("data-dragging")
    origin = detach = undefined
  }

  let move: {id:number; x:number; y:number; start:Bounds; right:number; furthestX:number; snap:boolean; moved:boolean} | undefined
  const frame = createResizeFrame(window, x => {
    if (!move) return
    bounds = fit({...move.start,x,y:pendingY},move.right)
    place(panel,bounds)
    // Measure intent before clamping so the user can pin even at the left limit.
    move.furthestX = Math.max(move.furthestX,x)
    move.snap = !button.disabled && shouldDock(bounds.x - move.right, move.snap, move.furthestX-x)
    if (move.snap) {
      showPreview("dock",{x:move.right-railWidth(),y:layout.margin,width:preferredWidth(),height:innerHeight-layout.margin*2})
    } else if (!ghost.hidden) ghost.hidden = true
  })
  let pendingY = 0
  function sample(event: PointerEvent) {
    if (!move || move.id !== event.pointerId) return
    const dx = event.clientX-move.x, dy = event.clientY-move.y
    if (!move.moved && Math.hypot(dx,dy)<3) return
    move.moved = true
    pendingY = move.start.y+dy
    frame.set(move.start.x+dx)
  }
  function finish(commit = false) {
    if (!move) return
    if (commit) frame.flush()
    else frame.cancel()
    const {id,start,snap,moved} = move
    move = undefined
    if (title.hasPointerCapture(id)) title.releasePointerCapture(id)
    delete document.body.dataset.sidebarMoving
    ghost.hidden = true
    if (!commit || !moved) { bounds = start; place(panel,bounds) }
    else if (snap) pin()
    else save(bounds)
  }
  const cancel = () => finish()
  title.addEventListener("pointerdown", event => {
    if (event.target !== title || event.button !== 0 || move || resizing) return
    event.preventDefault()
    title.setPointerCapture(event.pointerId)
    move = {id:event.pointerId,x:event.clientX,y:event.clientY,start:bounds,right:railRight(),furthestX:bounds.x,snap:false,moved:false}
    document.body.dataset.sidebarMoving = ""
  },{signal})
  title.addEventListener("pointermove",sample,{signal})
  title.addEventListener("pointerup",event => {
    if (move?.id === event.pointerId) { sample(event); finish(true) }
  },{signal})
  for (const name of ["pointercancel","lostpointercapture"]) title.addEventListener(name,cancel,{signal})
  for (const name of ["blur","resize","pagehide"]) window.addEventListener(name,cancel,{signal})
  window.addEventListener("keydown",event => {
    if (move && event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); cancel() }
  },{capture:true,signal})

  let resizing = false
  const disposers = (["x","y"] as const).map(axis => {
    const horizontal = axis === "x"
    const handle = document.createElement("div")
    handle.className = "sidebar-panel-resize"
    handle.dataset.axis = axis
    handle.tabIndex = 0
    handle.setAttribute("role","separator")
    handle.setAttribute("aria-controls",panel.id)
    handle.setAttribute("aria-orientation",horizontal ? "vertical" : "horizontal")
    handle.setAttribute("aria-label",horizontal ? uiText("侧栏宽度") : uiText("悬浮面板高度"))
    panel.append(handle)
    return setupSplitResize({
      handle,container:panel,panel,axis,cancelOnBlur:true,
      bounds: () => {
        if (!panel.hasAttribute("data-floating") || move) return null
        const max = horizontal ? Math.min(layout.floatingMaxWidth, innerWidth-bounds.x-layout.margin) : innerHeight-bounds.y-layout.margin
        return {min:Math.min(max,horizontal ? minimum() : layout.floatingMinHeight),max}
      },
      before: () => { resizing = true },
      resize: size => {
        bounds = {...bounds,[horizontal ? "width" : "height"]:size}
        place(panel,bounds)
      },
      commit: () => save(bounds),
      after: () => { resizing = false },
    })
  })
  return {
    begin(pointer: PointerEvent) {
      origin = {right:railRight(), y:pointer.clientY, bounds:current()}
    },
    preview,clear,
    commitDetach() {
      if (!detach) return false
      save(detach)
      return true
    },
    show(floating:boolean, canPin:boolean) {
      button.disabled = !canPin
      if (floating) {
        if (!panel.hasAttribute("data-floating")) panel.dataset.floating = ""
        if (!move && !resizing) { bounds = current(); place(panel,bounds) }
      } else if (panel.hasAttribute("data-floating")) {
        cancel()
        delete panel.dataset.floating
        for (const key of ["top","left","width","height"]) panel.style.removeProperty(key)
      }
    },
    dispose() {
      cancel()
      events.abort()
      for (const dispose of disposers) dispose()
      ghost.remove()
      icon.unmount()
      title.remove()
    },
  }
}
