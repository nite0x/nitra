import {useNavigationOverlay} from "@/shared/lib/navigation-overlay"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"
import {useCallback, useLayoutEffect, useRef} from "react"
import {Popover} from "radix-ui"
import {Input} from "@/shared/ui/primitives/input"
import {MessagesSquare, PanelLeftOpen, SquarePen} from "lucide-react"
import {uiText} from "@/shared/i18n"
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from "@/shared/ui/primitives/tooltip"

const nested = () => document.querySelector('body[data-pane-dragging],dialog[open],[role=menu][data-state=open],[role=listbox][data-state=open],.sidebar-conversation-popover details[open]')
const noScroll = () => 0
function RetainedList({list, getScrollTop}: {list: HTMLElement; getScrollTop: () => number}) {
  const slot = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const scroll = list.querySelector<HTMLElement>("#sessionBrowserList")
    const top = getScrollTop()
    slot.current?.append(list)
    list.hidden = false
    if (scroll) scroll.scrollTop = top
    return () => {
      const top = getScrollTop()
      // Move the existing controller and React islands out before the portal unmounts.
      list.hidden = document.body.dataset.sidebarMode !== "docked"
      list.ownerDocument.body.append(list)
      if (scroll) scroll.scrollTop = top
    }
  },[list,getScrollTop])
  return <div ref={slot} className="conversation-popover-list" />
}

export interface ConversationPopoverProps {filter?: (key?:string, query?:string)=>void; dock?:()=>void; create?:()=>void; status?:string; waiting?:number; list?: HTMLElement; getScrollTop?: () => number; open: boolean; change: (open:boolean) => void}
function ConversationPopover({filter,dock,create,status,waiting,list, open, change, getScrollTop = noScroll}: ConversationPopoverProps) {
  const trigger = useRef<HTMLButtonElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const timer = useRef<number>(undefined)
  const temporary = useRef(false)
  const restore = useRef(false)
  const dialog = useRef<HTMLDialogElement | null>(null)
  const cancel = useCallback(() => {clearTimeout(timer.current); timer.current = undefined},[])

  const close = useCallback(() => { cancel(); temporary.current = false; change(false) },[cancel,change])
  useNavigationOverlay("conversations",open,close)
  useLayoutEffect(() => cancel,[cancel])
  useLayoutEffect(() => {
    if (!open) return
    const blur = () => {if (!document.hasFocus() && !nested()) close()}
    window.addEventListener("blur",blur)
    const handleEscape = (event:KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || nested()) return
      event.preventDefault()
      event.stopPropagation()
      restore.current = true
      close()
    }
    window.addEventListener("keydown",handleEscape,true)
    return () => {
      window.removeEventListener("keydown",handleEscape,true)
      window.removeEventListener("blur",blur)
      dialog.current = null
      cancel()
      filter?.()
    }
  },[open,filter,close,cancel])
  const leave = () => {
    cancel()
    if (temporary.current) timer.current = window.setTimeout(() => {
      if (!nested() && !content.current?.matches(":hover") && !trigger.current?.matches(":hover")) close()
    },250)
  }
  return <Popover.Root modal={false} open={open} onOpenChange={next => {
    cancel()
    temporary.current = false
    change(next)
  }}>
    <Tooltip><TooltipTrigger asChild><Popover.Trigger ref={trigger}
      onPointerEnter={cancel}
      onPointerMove={event => {
        if (!open && timer.current === undefined && event.pointerType === "mouse" && !event.buttons)
          timer.current = window.setTimeout(() => { temporary.current = true; change(true) },200)
      }} onPointerLeave={leave}
      onClick={event => {
        cancel()
        if (open && temporary.current) {event.preventDefault(); temporary.current = false}
      }} className="window-utility-button window-conversations-trigger" aria-label={uiText("对话列表")}>
      <MessagesSquare aria-hidden="true" />
      {status && <span className="rail-status" data-status={status}>{waiting || null}</span>}
    </Popover.Trigger></TooltipTrigger>
    {!open && <TooltipContent side="right" className="window-header-tooltip">{uiText("对话列表")}</TooltipContent>}</Tooltip>
    <Popover.Portal><Popover.Content ref={content} className="sidebar-conversation-popover shadcn-scope" data-overlay-owner="sidebar" side="right" align="start" sideOffset={8} collisionPadding={{top:document.documentElement.dataset.workhubPlatform === "macos" ? 44 : 8,right:8,bottom:8,left:8}} aria-label={uiText("对话列表")}
      onPointerEnter={cancel} onPointerLeave={leave} onPointerDownCapture={() => {cancel(); temporary.current = false}}
      onOpenAutoFocus={event => { event.preventDefault(); if (!temporary.current) content.current?.focus({preventScroll:true}) }}
      onFocusOutside={event => event.preventDefault()}
      onInteractOutside={event => {
        const target = event.detail.originalEvent.target
        // Radix may deliver the outside event after a native dialog removes itself.
        dialog.current = document.querySelector<HTMLDialogElement>("dialog[open]") || dialog.current
        if (nested() || (target instanceof Node && dialog.current?.contains(target)) ||
            (target instanceof Element && target.closest("dialog,[role=menu],[role=listbox]"))) event.preventDefault()
      }}
      onEscapeKeyDown={event => {if (nested()) event.preventDefault()}}
      onCloseAutoFocus={event => { event.preventDefault(); if (restore.current) trigger.current?.focus({preventScroll:true}); restore.current = false }}>
      <div className="rail-heading">
        <Input type="search" aria-label={uiText("搜索对话")} placeholder={uiText("搜索对话…")} onChange={event => filter?.(event.target.value.trim() ? "*" : undefined,event.target.value)}/>
        <button type="button" disabled={!create} aria-label={uiText("新建对话")} onClick={() => {close(); create?.()}}><SquarePen/></button>
        <button type="button" disabled={!dock} aria-label={uiText("展开侧栏")} onClick={dock}><PanelLeftOpen/></button>
      </div>
      {list && <RetainedList list={list} getScrollTop={getScrollTop} />}
    </Popover.Content></Popover.Portal>
  </Popover.Root>
}

export function mountConversationPopover(container: HTMLElement) {
  const root = createRecoverableRoot(container)
  return {render: (props: ConversationPopoverProps) => root.render(<TooltipProvider delayDuration={450}><ConversationPopover {...props} /></TooltipProvider>),unmount: () => root.unmount()}
}
