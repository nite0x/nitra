"use client"

import {useRef, type ComponentProps, type ReactNode} from "react"
import {ChevronRightIcon} from "lucide-react"
import {useScrollLock} from "@assistant-ui/react"
import {cn} from "@/shared/lib/utils"
import {uiText} from "@/shared/i18n"
import {CollapsibleRoot, CollapsibleContent, CollapsibleTrigger} from "./collapsible-root"

// A block and its individual tool disclosures share the same keyboard, focus
// and scroll-lock behavior. Retain the registry slots used by the host.
const animationDuration = 140
export function ToolGroupRoot({className, step, onOpenChange, ...props}: ComponentProps<typeof CollapsibleRoot> & {step?:boolean}) {
  const ref = useRef<HTMLDivElement>(null)
  const lock = useScrollLock(ref,animationDuration)
  return <CollapsibleRoot {...props} ref={ref}
    data-slot={step ? "tool-fallback-root" : "tool-group-root"}
    onOpenChange={open=>{lock();onOpenChange?.(open)}}
    className={cn(step ? "aui-tool-fallback-root w-full" : "aui-tool-group-root w-full my-2",className)}/>
}

export function ToolGroupTrigger({count, active, label, icon, duration, ...props}: ComponentProps<typeof CollapsibleTrigger> & {
  count?:number; active?:boolean; label?:ReactNode; icon?:ReactNode; duration?:ReactNode
}) {
  const slot = icon ? "tool-fallback-trigger" : "tool-group-trigger"
  return <CollapsibleTrigger {...props} data-slot={slot}
    className={cn("group/trigger chat-execution-trigger flex w-full items-center gap-2",icon ? "aui-tool-fallback-trigger" : "aui-tool-group-trigger")}>
    <ChevronRightIcon aria-hidden="true" data-slot={`${slot}-chevron`} className="size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none"/>
    {icon}
    <span data-slot={`${slot}-label`} className={cn("flex flex-1 min-w-0 items-center gap-2",active && "animate-pulse motion-reduce:animate-none")}>
      {label ?? uiText("{0} 项执行记录",count)}
    </span>
    {duration}
  </CollapsibleTrigger>
}

export function ToolGroupContent({children,step}: ComponentProps<typeof CollapsibleContent> & {step?:boolean}) {
  return <CollapsibleContent data-slot={step ? "tool-fallback-content" : "tool-group-content"}
    className={cn("relative overflow-hidden text-sm outline-none motion-reduce:animate-none data-closed:animate-collapsible-up data-open:animate-collapsible-down data-closed:pointer-events-none duration-150",step ? "aui-tool-fallback-content" : "aui-tool-group-content")}>
    <div className={step ? "flex flex-col gap-2 ps-6 pt-1 pb-2" : "flex flex-col"}>{children}</div>
  </CollapsibleContent>
}
