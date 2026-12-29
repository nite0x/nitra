import type * as React from "react"
import {cn} from "../../lib/utils"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "m-0 flex field-sizing-content min-h-16 w-full rounded-md border border-input bg-transparent px-3 py-2 text-base outline-none hover:enabled:not-focus:border-[var(--nitra-muted-ink)] placeholder:text-muted-foreground focus:border-ring focus-visible:outline-1 focus-visible:outline-ring disabled:cursor-not-allowed aria-invalid:border-destructive aria-invalid:ring-destructive/20 md:text-sm dark:aria-invalid:ring-destructive/40",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
