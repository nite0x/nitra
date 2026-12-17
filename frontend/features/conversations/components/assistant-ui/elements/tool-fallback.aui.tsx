"use client"

import type {ToolCallMessagePartComponent} from "@assistant-ui/react"
import {uiText} from "@/shared/i18n"

// Nitra handles permission requests and questions outside tool groups. A
// provider without a public execution record may only display its status.
export const ToolFallback: ToolCallMessagePartComponent = ({status}) => {
  const label = status?.type === "requires-action" ? uiText("待处理") : status?.type === "running" ? uiText("正在调用工具") :
    status?.type === "incomplete" ? uiText("调用工具失败") : uiText("调用工具")
  return <div className="text-xs text-muted-foreground">{label}</div>
}
