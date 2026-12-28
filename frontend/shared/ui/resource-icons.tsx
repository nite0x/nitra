import {Cloud, Folder, FolderOpen, Inbox} from "lucide-react"

export type CollectionKind = "project" | "cloud" | "independent"

export type ProjectIconProps = {
  type?: CollectionKind
  active?: boolean
  size?: number
  className?: string
}

export function ProjectIcon({type = "project", active = false, size = 16, className}: ProjectIconProps) {
  const Icon = type === "cloud" ? Cloud : type === "independent" ? Inbox : active ? FolderOpen : Folder
  return (
    <span className={className ? `project-icon ${className}` : "project-icon"} data-active={active || undefined} aria-hidden="true">
      <Icon size={size} strokeWidth={1.6} />
    </span>
  )
}
