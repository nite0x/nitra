import {createRecoverableRoot} from "@/shared/ui/feedback/root"
import {useLayoutEffect, useRef} from "react"
import {Popover} from "radix-ui"
import {MessagesSquare} from "lucide-react"
import {uiText} from "@/shared/i18n"
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from "@/shared/ui/primitives/tooltip"

const noScroll = () => 0
function RetainedList({list, getScrollTop}: {list: HTMLElement; getScrollTop: () => number}) {
  const slot = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const scroll = list.querySelector<HTMLElement>("#sessionBrowserList")
    const top = getScrollTop()
    slot.current?.append(list)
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

export interface ConversationPopoverProps {list?: HTMLElement; getScrollTop?: () => number; open: boolean; change: (open:boolean) => void}
function ConversationPopover({list, open, change, getScrollTop = noScroll}: ConversationPopoverProps) {
  const trigger = useRef<HTMLButtonElement>(null)
  const keyboardDismiss = useRef(false)
  const content = useRef<HTMLDivElement>(null)
  const ownedDialog = useRef<HTMLDialogElement | null>(null)
  const focusFrame = useRef<number | undefined>(undefined)
  useLayoutEffect(() => () => { if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current) },[])
  useLayoutEffect(() => {
    if (!open) {
      if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current)
      ownedDialog.current = null
      return
    }
    const blur = () => { if (!document.hasFocus()) change(false) }
    window.addEventListener("blur",blur)
    return () => window.removeEventListener("blur",blur)
  },[open,change])
  const protectDialog = (event: {preventDefault: () => void; detail?: {originalEvent?: Event}}) => {
    // Native dialogs are outside the React tree. Their focus is still part of
    // the list operation; toolbar actions explicitly dismiss before opening one.
    const dialog = document.querySelector<HTMLDialogElement>("dialog[open]")
    const target = event.detail?.originalEvent?.target
    if (dialog) { ownedDialog.current = dialog; event.preventDefault() }
    else if (target instanceof Node && ownedDialog.current?.contains(target)) event.preventDefault()
  }
  return <Popover.Root modal={false} open={open} onOpenChange={change}>
    <Tooltip><TooltipTrigger asChild><Popover.Trigger ref={trigger} className="window-utility-button window-conversations-trigger" aria-label={uiText("对话列表")}>
      <MessagesSquare aria-hidden="true" />
    </Popover.Trigger></TooltipTrigger>
    {!open && <TooltipContent side="right" className="window-header-tooltip">{uiText("对话列表")}</TooltipContent>}</Tooltip>
    <Popover.Portal><Popover.Content ref={content} className="sidebar-conversation-popover shadcn-scope" data-overlay-owner="sidebar" side="right" align="start" sideOffset={8} collisionPadding={{top:document.documentElement.dataset.workhubPlatform === "macos" ? 44 : 8,right:8,bottom:8,left:8}} aria-label={uiText("对话列表")}
      onOpenAutoFocus={event => { event.preventDefault(); content.current?.focus({preventScroll:true}) }}
      onInteractOutside={protectDialog} onFocusOutside={event => {
        event.preventDefault()
        protectDialog(event)
        if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current)
        focusFrame.current = requestAnimationFrame(() => {
          const focused = document.activeElement
          if (document.querySelector("dialog[open]") || content.current?.contains(focused) || trigger.current?.contains(focused)) return
          if (ownedDialog.current && !ownedDialog.current.open && focused === document.body) {
            ownedDialog.current = null
            content.current?.focus({preventScroll:true})
            return
          }
          ownedDialog.current = null
          change(false)
        })
      }}
      onEscapeKeyDown={event => {
        const nested = content.current?.querySelector('[role="menu"][data-state="open"], [role="dialog"][data-state="open"], details[open], :popover-open')
        if (nested || document.querySelector("dialog[open]")) event.preventDefault()
        else keyboardDismiss.current = true
      }}
      onCloseAutoFocus={event => { event.preventDefault(); if (keyboardDismiss.current) trigger.current?.focus({preventScroll:true}); keyboardDismiss.current = false }}>
      {list && <RetainedList list={list} getScrollTop={getScrollTop} />}
    </Popover.Content></Popover.Portal>
  </Popover.Root>
}

export function mountConversationPopover(container: HTMLElement) {
  const root = createRecoverableRoot(container)
  return {render: (props: ConversationPopoverProps) => root.render(<TooltipProvider delayDuration={450}><ConversationPopover {...props} /></TooltipProvider>),unmount: () => root.unmount()}
}
