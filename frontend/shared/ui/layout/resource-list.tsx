import type {ReactNode} from "react"
import {cn} from "../../lib/utils"

export function ResourceListHeader({
  id,
  title,
  children,
  className,
  headerId,
  actionsClass,
}: {
  id: string
  title: string
  children: ReactNode
  className?: string
  headerId?: string
  actionsClass?: string
}) {
  return (
    <header id={headerId} className={cn("ui-resource-header", className)}>
      <h1 id={id} tabIndex={-1}>
        {title}
      </h1>
      <div className={cn("ui-resource-actions", actionsClass)}>{children}</div>
    </header>
  )
}

export function ResourceFilters({children}: {children: ReactNode}) {
  return <div className="ui-resource-filters">{children}</div>
}

export function ResourceRow({
  title,
  status,
  description,
  metadata,
  children,
  onOpen,
}: {
  title: string
  status: ReactNode
  description?: string
  metadata: ReactNode
  children?: ReactNode
  onOpen: () => void
}) {
  return (
    <button type="button" className="ui-resource-row" onClick={onOpen}>
      <span className="ui-resource-title">
        <strong>{title}</strong>
        {status}
      </span>
      {description && <span className="ui-resource-description">{description}</span>}
      <span className="ui-detail-meta">{metadata}</span>
      {children}
    </button>
  )
}
