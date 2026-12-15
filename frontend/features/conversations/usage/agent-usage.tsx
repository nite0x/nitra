import {Tooltip, TooltipContent, TooltipTrigger} from "@/shared/ui/primitives/tooltip"
import type {mountUsageDetails} from "./usage-details"
import {uiText} from "@/shared/i18n"
import {Gauge} from "lucide-react"
import {useEffect, useId, useLayoutEffect, useRef, useState} from "react"
import "./agent-usage.css"

type Loader = () => Promise<{mountUsageDetails: typeof mountUsageDetails}>

function UsageDetails({environment,title,close,load}: {load:Loader; environment:string; title:string; close:()=>void}) {
  const host = useRef<HTMLDivElement>(null)
  const latest = useRef(close)
  latest.current = close
  useEffect(() => {
    let disposed = false
    let cleanup: (()=>void) | undefined
    void load().then(module => {
      if (!disposed && host.current) cleanup = module.mountUsageDetails(host.current,{environment,title,close:()=>latest.current()})
    }).catch(() => { if (host.current) host.current.textContent = uiText("暂不可用") })
    return () => { disposed = true; queueMicrotask(() => cleanup?.()) }
  },[environment,title,load])
  return <div ref={host} style={{display:"contents"}} />
}

export function AgentUsage({environment, expanded, side, align, anchorButton, dismiss, load}: {load: Loader; anchorButton?: HTMLButtonElement; dismiss?: (value:null) => void; side?: "left" | "right" | "top" | "bottom"; align?: "start" | "end"; environment: string; expanded: boolean}) {
  const title = useId()
  const [mode, setMode] = useState<"closed" | "preview" | "pinned">(anchorButton ? "pinned" : "closed")
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const open = mode !== "closed"
  useEffect(() => { if (!open) dismiss?.(null) },[open,dismiss])
  const clearTimer = () => clearTimeout(timer.current)
  useEffect(() => () => clearTimeout(timer.current), [])
  useLayoutEffect(() => {
    const anchor = anchorButton ?? trigger.current
    const dialog = panel.current
    if (!open || !anchor || !dialog) return
    const position = () => {
      const bounds = anchor.getBoundingClientRect()
      const vertical = side === "top" || side === "bottom"
      const above = bounds.top
      const below = innerHeight - bounds.bottom
      const up = side === "top" ? above >= dialog.offsetHeight+18 || above >= below : below < dialog.offsetHeight+18 && above > below
      const left = expanded ? bounds.right - dialog.offsetWidth : vertical ? align === "end" ? bounds.right-dialog.offsetWidth : bounds.left
        : side === "left" ? bounds.left - dialog.offsetWidth - 10 : bounds.right + 10
      dialog.style.left = `${Math.max(8, Math.min(left, innerWidth - dialog.offsetWidth - 8))}px`
      const bottom = expanded ? innerHeight - bounds.top + 6 : vertical ? up ? innerHeight-bounds.top+10 : below-dialog.offsetHeight-10 : align === "end" ? innerHeight - bounds.bottom : innerHeight - bounds.top - dialog.offsetHeight
      dialog.style.bottom = `${Math.max(8, Math.min(bottom, innerHeight - dialog.offsetHeight - 8))}px`
    }
    dialog.showPopover?.()
    position()
    const observer = new ResizeObserver(position)
    if (anchor.parentElement) observer.observe(anchor.parentElement)
    observer.observe(dialog)
    window.addEventListener("resize", position)
    const blur = () => setMode("closed")
    window.addEventListener("blur", blur)
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !dialog.contains(event.target) && !anchor.contains(event.target)) setMode("closed")
    }
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (dialog.contains(document.activeElement)) anchor.focus()
      setMode("closed")
    }
    document.addEventListener("pointerdown", outside, true)
    window.addEventListener("keydown", onEscape, true)
    return () => {
      observer.disconnect()
      window.removeEventListener("resize", position)
      window.removeEventListener("blur", blur)
      document.removeEventListener("pointerdown", outside, true)
      window.removeEventListener("keydown", onEscape, true)
    }
  }, [open, expanded, side, align, anchorButton])
  const leave = () => {
    clearTimer()
    timer.current = setTimeout(() => setMode(current => current === "preview" ? "closed" : current), 180)
  }
  return <>
    {!anchorButton && <Tooltip>
    <TooltipTrigger asChild><button type="button" ref={trigger} className="window-utility-button window-agent-usage" aria-label={uiText("Agent 使用量")}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? `${title}-panel` : undefined}
      onPointerEnter={event => {
        clearTimer()
        if (event.pointerType === "mouse" && !open) timer.current = setTimeout(() => setMode("preview"), 180)
      }} onPointerLeave={leave} onClick={() => {
        clearTimer(); setMode(mode === "pinned" ? "closed" : "pinned")
      }}><Gauge aria-hidden="true" /></button></TooltipTrigger>
    {!open && !expanded && <TooltipContent side={side} className="window-header-tooltip">{uiText("Agent 使用量")}</TooltipContent>}
    </Tooltip>}
    {open &&
      <div role="dialog" ref={panel} id={`${title}-panel`} className="agent-usage-popover" popover="manual" aria-labelledby={title}
      onPointerEnter={clearTimer} onPointerLeave={leave} onFocus={() => { clearTimer(); setMode("pinned") }}
      onPointerDownCapture={() => {clearTimer(); setMode("pinned")}}>
      <UsageDetails load={load} environment={environment} title={title} close={() => {setMode("closed"); (anchorButton ?? trigger.current)?.focus()}} />
    </div>}
  </>
}
