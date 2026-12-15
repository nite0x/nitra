import {useCallback, useLayoutEffect, useRef, useState} from "react"
import {normalize, placement, restore, snap, type Area, type Preferences, type Point} from "./floating-geometry"
import {ChevronDown,ChevronUp,ChevronLeft,ChevronRight,GripHorizontal,GripVertical} from "lucide-react"
import {uiText} from "@/shared/i18n"
import {Tooltip,TooltipTrigger,TooltipContent} from "@/shared/ui/primitives/tooltip"

const storageKey = "workhub:floating-toolbar:v1"
const composerSelector = '[data-slot="aui_composer-shell"], .chat-question-composer'
const creationSelector = ".chat-creation-setup"
const headerSelector = ".chat-panel-header, .resource-list-header, .resource-detail-header, .desktop-pane-header, .task-page-header, .page-heading, .rc-page-header, .workhub-window-actions, #workspaceNarrowPanes"

function place(node: HTMLElement, point: Point) {
  node.style.transform = `translate3d(${point.x}px,${point.y}px,0)`
}

function size(node: HTMLElement, target: ReturnType<typeof placement>) {
  node.style.width = `${target.width}px`
  node.style.height = `${target.height}px`
  place(node,target)
}

function usePreferences() {
  const [pref,set] = useState(() => {
    try { return restore(localStorage.getItem(storageKey)) } catch { return normalize() }
  })
  const dock = useCallback((next: Preferences) => set(normalize(next)), [])
  useLayoutEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(pref)) } catch {}
  }, [pref])
  return {pref,dock}
}

export function useFloatingToolbar(enabled: boolean, local: boolean, pinned = false, setMode?: (mode: "docked" | "floating") => void) {
  const suppress = useRef(false)
  const ref = useRef<HTMLDivElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const ghost = useRef<HTMLDivElement>(null)
  const {pref,dock} = usePreferences()
  const [horizontal,setHorizontal] = useState(false)
  const [menu,setMenu] = useState(false)
  const mini = !pinned && pref.variant === "mini"
  useLayoutEffect(() => {
    const node = ref.current
    if (!enabled || !node) {
      setMenu(false)
      if (node) {
        delete node.dataset.positioned
        delete node.dataset.tight
        for (const key of ["width","height","transform"]) node.style.removeProperty(key)
      }
      return
    }
    let drag: {id:number; capture:Element; start:Point; origin:Point; active:boolean; next:Preferences} | undefined
    let pinTimer: number | undefined
    let pinPreview = false
    let area: Area
    const outline = preview.current
    const badge = ghost.current
    const showPin = (show: boolean) => {
      pinPreview = show
      outline?.toggleAttribute("data-pin",show)
    }
    const observed = new Set<Element>()
    const resize = new ResizeObserver(measure)
    function render(target: Preferences, element: HTMLElement) {
      const box = placement(target,area,local)
      size(element,box)
      if (element === node) {
        element.toggleAttribute("data-tight",box.tight)
        setHorizontal(box.horizontal)
      }
    }
    function measure() {
      let header = document.documentElement.hasAttribute("data-workhub-desktop") ? 36 : 0
      const obstacles: DOMRect[] = []
      for (const el of observed) {
        if (el.matches(".workspace-page")) continue
        const box = el.getBoundingClientRect()
        if (!box.width || !box.height || box.left >= innerWidth || box.right <= 0 || box.bottom <= 0 || box.top >= innerHeight) continue
        if (el.matches(headerSelector) && box.top < 36) header = Math.max(header,box.bottom)
        else if (el.matches(creationSelector)) {
          for (const control of el.querySelectorAll("button,input,[role=combobox]")) obstacles.push(control.getBoundingClientRect())
        } else obstacles.push(box)
      }
      area = {width:innerWidth,height:innerHeight,header,obstacles}
      if (drag?.active && outline) render(drag.next,outline)
      else if (node && !pinned) render(pref,node)
    }
    const watched = `${creationSelector}, ${composerSelector}, ${headerSelector}, .workspace-page`
    const watch = () => {
      const elements = new Set(document.querySelectorAll(watched))
      for (const el of observed) if (!elements.has(el)) { resize.unobserve(el); observed.delete(el) }
      for (const el of elements) if (!observed.has(el)) { resize.observe(el); observed.add(el) }
      measure()
    }
    if (pinned) {
      for (const key of ["width","height","transform"]) node.style.removeProperty(key)
      delete node.dataset.tight
      setHorizontal(false)
    }
    node.scrollLeft = 0
    node.scrollTop = 0
    watch()
    const frame = requestAnimationFrame(() => { node.dataset.positioned = "" })
    // Text streamed into a message does not change the set of panes or composers.
    const mutation = new MutationObserver(records => {
      if (records.some(record => record.type === "attributes" ? observed.has(record.target as Element) :
        [...record.addedNodes, ...record.removedNodes].some(el => el instanceof Element &&
          (el.matches(watched) || el.querySelector(watched))))) watch()
    })
    const pages = document.getElementById("workspacePages")
    if (pages) mutation.observe(pages, {subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"]})
    const down = (event: PointerEvent) => {
      suppress.current = false
      if (drag || event.button !== 0 || !event.isPrimary) return
      const target = event.target as Element
      if (target.closest("[role=dialog], [role=menu]")) return
      const button = target.closest("button")
      if (pinned && !button?.matches(".toolbar-grip")) return
      if (mini ? !button?.matches("[data-view=assistant]") : button && !button.matches(".toolbar-grip")) return
      const {x,y} = node.getBoundingClientRect()
      const capture = button ?? node
      capture.setPointerCapture(event.pointerId)
      drag = {
        id:event.pointerId, capture, origin:{x,y}, start:{x:event.clientX,y:event.clientY}, active:false,
        next:{...pref,orientation:node.hasAttribute("data-horizontal") ? "horizontal" : "vertical"},
      }
    }
    const move = (event: PointerEvent) => {
      if (!drag || drag.id !== event.pointerId) return
      const dx = event.clientX - drag.start.x
      const dy = event.clientY - drag.start.y
      if (!drag.active) {
        if (Math.hypot(dx,dy) < 4 || (pinned && event.clientX < drag.origin.x + node.offsetWidth + 24)) return
        drag.active = true
        suppress.current = true
        setMenu(false)
        node.dataset.dragging = ""
        document.body.setAttribute("data-toolbar-dragging", "")
      }
      if (!pinned) place(node,{x:drag.origin.x+dx,y:drag.origin.y+dy})
      // A quick left-edge drop still snaps. Only a deliberate dwell claims the rail.
      if (!pinned && setMode) {
        if (event.clientX > 12) {
          window.clearTimeout(pinTimer)
          pinTimer = undefined
          if (event.clientX >= 28) showPin(false)
        } else if (!pinPreview && pinTimer === undefined) {
          pinTimer = window.setTimeout(() => showPin(true),200)
        }
      }
      if (badge) {
        badge.hidden = event.clientX < drag.origin.x + node.offsetWidth + 24
        place(badge,{x:Math.min(innerWidth-46,event.clientX-20),y:Math.max(0,Math.min(innerHeight-76,event.clientY-16))})
      }
      drag.next = snap({x:event.clientX,y:event.clientY},area,drag.next)
      if (outline) {
        outline.hidden = pinned && event.clientX < drag.origin.x + node.offsetWidth + 24
        render(drag.next,outline)
      }
    }
    const finish = (commit: boolean) => {
      if (!drag) return
      const {id,active,next,capture} = drag
      const pin = pinPreview
      window.clearTimeout(pinTimer)
      pinTimer = undefined
      showPin(false)
      drag = undefined
      if (capture.hasPointerCapture(id)) capture.releasePointerCapture(id)
      if (!active) return
      if (pinned && outline?.hidden) commit = false
      if (outline) outline.hidden = true
      if (badge) badge.hidden = true
      delete node.dataset.dragging
      document.body.removeAttribute("data-toolbar-dragging")
      if (commit && pin) {
        setMode?.("docked")
        return
      }
      if (!pinned) render(commit ? next : pref,node)
      if (commit) {
        dock(next)
        if (pinned) setMode?.("floating")
      }
    }
    const blockClick = (event: MouseEvent) => {
      if (suppress.current && event.detail) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.deltaX || node.scrollWidth <= node.clientWidth || !node.hasAttribute("data-horizontal")) return
      if ((event.target as Element).closest("[role=dialog]")) return
      event.preventDefault()
      node.scrollLeft += event.deltaY * (node.hasAttribute("data-reverse") ? -1 : 1)
    }
    const cancel = () => finish(false)
    const up = (event: PointerEvent) => {
      if (drag?.id !== event.pointerId) return
      if (drag.active) move(event)
      finish(true)
    }
    const lost = (event: PointerEvent) => { if (drag?.id === event.pointerId) cancel() }
    const onEscape = (event: KeyboardEvent) => {
      if (drag && event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); cancel() }
    }
    node.addEventListener("wheel",wheel,{passive:false})
    node.addEventListener("click",blockClick,true)
    node.addEventListener("pointerdown", down)
    node.addEventListener("pointermove", move)
    node.addEventListener("pointerup", up)
    node.addEventListener("pointercancel", lost)
    node.addEventListener("lostpointercapture", lost)
    window.addEventListener("blur", cancel)
    window.addEventListener("keydown", onEscape, true)
    window.addEventListener("resize", measure)
    return () => {
      cancel()
      cancelAnimationFrame(frame)
      node.removeEventListener("wheel",wheel)
      node.removeEventListener("click",blockClick,true)
      resize.disconnect()
      mutation.disconnect()
      node.removeEventListener("pointerdown", down)
      node.removeEventListener("pointermove", move)
      node.removeEventListener("pointerup", up)
      node.removeEventListener("pointercancel", lost)
      node.removeEventListener("lostpointercapture", lost)
      window.removeEventListener("blur", cancel)
      window.removeEventListener("keydown", onEscape, true)
      window.removeEventListener("resize", measure)
    }
  }, [enabled, local, pref, dock, mini, pinned, setMode])
  const reverse = horizontal ? pref.position.endsWith("right") : pref.position.startsWith("bottom")
  const side = pinned ? "right" : horizontal ? pref.position.startsWith("top") ? "bottom" : "top" : pref.position.endsWith("left") ? "right" : "left"
  const align = !pinned && reverse ? "end" : "start"
  const Grip = horizontal ? GripVertical : GripHorizontal
  const grip = !mini && <button type="button" className="toolbar-grip" aria-label={uiText("停靠位置")} aria-haspopup="menu" aria-expanded={menu} onClick={event => { if (!event.detail) setMenu(true) }}><Grip size={16}/></button>
  function control(expand: boolean) {
    const label = expand ? uiText("展开工具栏") : uiText("收起工具栏")
    const forward = expand !== reverse
    const Icon = horizontal ? forward ? ChevronRight : ChevronLeft : forward ? ChevronDown : ChevronUp
    const variant = expand ? mini ? "compact" : "full" : pref.variant === "full" ? "compact" : "mini"
    return <Tooltip>
      <TooltipTrigger asChild><button type="button" className="window-utility-button toolbar-control" data-expand={expand}
        aria-label={label} onClick={() => dock({...pref,variant})}><Icon /></button></TooltipTrigger>
      <TooltipContent side={side} className="window-header-tooltip">{label}</TooltipContent>
    </Tooltip>
  }
  return {ref,preview,ghost,grip,control,mini,horizontal,reverse,variant:pref.variant,side,align,
    docking:enabled ? {menu,setMenu,pref,dock,pinned,setMode} : undefined,
    onContextMenu(event: React.MouseEvent) {
      if (!enabled || (event.target as Element).closest("[role=dialog]")) return
      event.preventDefault()
      setMenu(true)
    },
    onKeyDown(event: React.KeyboardEvent) {
      if (!enabled || event.defaultPrevented || (event.target as Element).closest("[role=dialog]")) return
      const keys = horizontal ? ["ArrowLeft","ArrowRight"] : ["ArrowUp","ArrowDown"]
      if (!keys.includes(event.key)) return
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")].filter(b => b.offsetWidth)
      const index = buttons.indexOf(event.target as HTMLButtonElement)
      if (index < 0) return
      event.preventDefault()
      buttons[index + ((event.key === keys[1]) !== reverse ? 1 : -1)]?.focus()
    },
  } as const
}
