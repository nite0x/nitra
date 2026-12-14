import type {ReactNode} from "react"
import {cn} from "../../lib/utils"

export function DetailTabs<T extends string>({
  prefix,
  label,
  items,
  value,
  onChange,
  className,
  panelClassName,
  children,
}: {
  prefix: string
  label: string
  items: readonly {id: T; label: string}[]
  value: T
  onChange: (value: T) => void
  className?: string
  panelClassName?: string
  children: (id: T) => ReactNode
}) {
  return (
    <>
      <div
        className={cn("ui-detail-tabs", className)}
        role="tablist"
        aria-label={label}
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
          event.preventDefault()
          const index = items.findIndex((item) => item.id === value)
          const next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? items.length - 1
                : (index + (event.key === "ArrowRight" ? 1 : -1) + items.length) % items.length
          onChange(items[next].id)
          event.currentTarget.querySelectorAll("button")[next]?.focus()
        }}
      >
        {items.map((item) => (
          <button
            type="button"
            key={item.id}
            id={`${prefix}-view-${item.id}`}
            role="tab"
            aria-selected={value === item.id}
            aria-controls={`${prefix}-panel-${item.id}`}
            tabIndex={value === item.id ? 0 : -1}
            onClick={() => onChange(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      {items.map((item) => (
        <div
          key={item.id}
          role="tabpanel"
          id={`${prefix}-panel-${item.id}`}
          aria-labelledby={`${prefix}-view-${item.id}`}
          className={panelClassName}
          hidden={value !== item.id}
          inert={value !== item.id}
        >
          {children(item.id)}
        </div>
      ))}
    </>
  )
}
