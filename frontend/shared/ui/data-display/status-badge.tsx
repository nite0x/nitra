import type {ComponentProps, ReactNode} from "react"
import {cn} from "../../lib/utils"
import {Badge} from "../primitives/badge"

export type StatusTone = "neutral" | "success" | "warning" | "error" | "accent"
const tones: Record<StatusTone, string> = {
  neutral: "border-border bg-secondary text-secondary-foreground",
  success: "border-(--nitra-success-border) bg-(--nitra-success-soft) text-(color:--nitra-success)",
  warning: "border-(--nitra-warning-border) bg-(--nitra-warning-soft) text-(color:--nitra-warning)",
  error: "border-(--nitra-danger-border) bg-(--nitra-danger-soft) text-(color:--nitra-danger)",
  accent: "border-border bg-(--nitra-info-soft) text-(color:--nitra-info)",
}

/** Domain owners supply the label and map their own statuses to a presentation tone. */
export function StatusBadge({
  tone = "neutral",
  children,
  className,
  ...props
}: Omit<ComponentProps<typeof Badge>, "variant"> & {tone?: StatusTone; children: ReactNode}) {
  return (
    <Badge
      variant="outline"
      {...props}
      className={cn("shrink-0 rounded-md px-2 py-1 text-xs", tones[tone], className)}
    >
      {children}
    </Badge>
  )
}
