import {useId, useState} from "react"
import {Check, ChevronDown} from "lucide-react"
import {Popover} from "radix-ui"
import type {Project} from "@/entities/projects/model"
import {uiText} from "@/shared/i18n"
import {ListSearch} from "@/shared/ui/list-controls"
import {Button} from "@/shared/ui/primitives/button"
import {ProjectIcon} from "@/shared/ui/resource-icons"

export type ProjectSwitcherOptions = {projects: Project[]; onSelect: (id: string) => void}

export function ProjectSwitcher({project, options}: {project: Project; options?: ProjectSwitcherOptions}) {
  const searchId = useId()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const term = query.trim().toLowerCase()
  const matches = open && options
    ? options.projects.filter((p) => !term || `${p.name} ${p.path}`.toLowerCase().includes(term))
    : []
  const label = uiText("切换项目")
  function toggle(next: boolean) {
    setOpen(next)
    if (!next) setQuery("")
  }

  return <Popover.Root open={open} onOpenChange={toggle}>
    <h2 title={project.name}>
      <Popover.Trigger asChild>
        <Button variant="ghost" className="project-switcher-trigger" disabled={!options} aria-label={`${label} · ${project.name}`}>
          <ProjectIcon active size={18} />
          <span>{project.name}</span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </Popover.Trigger>
    </h2>
    <Popover.Portal>
      <Popover.Content className="shadcn-scope project-switcher" aria-label={label} align="start"
        sideOffset={6} collisionPadding={8}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return
          if (!["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) return
          const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("input, .project-switcher-results button"))
          const index = controls.indexOf(event.target as HTMLElement)
          if (index < 0) return
          if (event.key === "Enter") {
            if (index === 0) {
              event.preventDefault()
              controls[1]?.click()
            }
            return
          }
          event.preventDefault()
          const step = event.key === "ArrowDown" ? 1 : -1
          controls[(index + step + controls.length) % controls.length]?.focus()
        }}>
        <ListSearch variant="plain" input={searchId} label={uiText("搜索项目")} placeholder={uiText("搜索项目名称、目录…")}
          value={query} onChange={setQuery} filter={null}
          clear={{onClick: (event) => {
            setQuery("")
            event.currentTarget.ownerDocument.getElementById(searchId)?.focus()
          }}} />
        <div className="project-switcher-results">
          {matches.map((p) => (
            <button key={p.id} type="button" title={p.path} aria-current={p.id === project.id || undefined}
              onClick={() => {
                toggle(false)
                if (p.id !== project.id) options?.onSelect(p.id)
              }}>
              <ProjectIcon active={p.id === project.id} />
              <strong>{p.name}</strong>
              <span className="project-switcher-path"><bdi dir="ltr">{p.path}</bdi></span>
              {p.id === project.id && <Check size={16} aria-hidden="true" />}
            </button>
          ))}
          {!matches.length && <p role="status">{uiText("没有匹配的结果")}</p>}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}
