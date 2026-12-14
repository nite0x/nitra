import type {ReactNode} from "react"
import {cn} from "../../lib/utils"

export function WorkspaceLayout({
  header,
  list,
  detail,
  showDetail,
  children,
}: {
  header: ReactNode
  list: ReactNode
  detail?: ReactNode
  showDetail: boolean
  children?: ReactNode
}) {
  return (
    <div className="ui-workspace">
      {header}
      {children}
      <div className="ui-workspace-body" data-detail={!!detail} data-reading={showDetail && !!detail}>
        <div className="ui-workspace-list">{list}</div>
        {detail && <div className="ui-workspace-detail">{detail}</div>}
      </div>
    </div>
  )
}

export function DetailHeader({
  title,
  icon,
  status,
  metadata,
  actions,
  children,
}: {
  title: string
  icon?: ReactNode
  status?: ReactNode
  metadata?: ReactNode
  actions?: ReactNode
  children?: ReactNode
}) {
  return (
    <header className="ui-detail-header">
      <div className="ui-detail-title">
        {icon}
        <h2>{title}</h2>
        {status}
      </div>
      {metadata && <div className="ui-detail-meta">{metadata}</div>}
      {children}
      {actions && <div className="ui-resource-actions">{actions}</div>}
    </header>
  )
}

export function ResourceListItem({
  icon,
  title,
  description,
  trailing,
  selected,
  onSelect,
  className,
}: {
  icon: ReactNode
  title: string
  description: ReactNode
  trailing?: ReactNode
  selected: boolean
  onSelect: () => void
  className?: string
}) {
  return (
    <button
      type="button"
      className={cn("ui-resource-item", className)}
      title={title}
      aria-pressed={selected}
      onClick={onSelect}
    >
      {icon}
      <span className="ui-resource-copy">
        <strong>{title}</strong>
        <small>{description}</small>
      </span>
      {trailing}
    </button>
  )
}
