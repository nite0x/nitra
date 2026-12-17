type ProjectShortcut = {key:string; anchor:HTMLButtonElement; pinned:boolean; togglePin:()=>void; filter:ProjectRailState["filter"]}
import {Folder} from "lucide-react"
import {AgentIcon} from "@/entities/conversations/agent-icon"
import {ProjectIcon} from "@/shared/ui/resource-icons"
import {uiText} from "@/shared/i18n"
import type {useRailDensity} from "./rail-density"
import type {ProjectRailState} from "@/features/conversations/list/sidebar-controller"

export function ProjectRail({rail,density,openProject,activeProject}:{rail?:ProjectRailState; openProject?: (project:ProjectShortcut) => void; activeProject?:string; density: ReturnType<typeof useRailDensity>}) {
  if (!rail || !density?.projects.length) return null
  const {projects,pinned,togglePin} = density
  return <div className="floating-toolbar-group rail-projects">
    {projects.map(({group,appearance,waiting,focused},index) => {
      const {key,name} = group
      const project = group.collection === "project"
      const status = waiting ? "waiting" : group.failed ? "failed" : group.unread ? "unread" : group.running ? "running" : undefined
      const label = [name,group.environmentName,group.projectPath,waiting ? `${uiText("等待你的审批或回答")} ${waiting}` : group.failed ? uiText("失败") : group.unread ? uiText("有新消息") : group.running ? uiText("运行中") : ""].filter(Boolean).join(" · ")
      const open = (anchor:HTMLButtonElement) => openProject?.({key,anchor,pinned:pinned(key),togglePin:() => togglePin(key),filter:rail.filter})
      return <button type="button" key={key} aria-haspopup="dialog" aria-expanded={activeProject===key}
          onClick={event => open(event.currentTarget)} className="window-utility-button rail-project" title={label} aria-label={label}
          aria-pressed={focused} data-member={group.containsSelection || undefined} data-rail-key={key}
          data-collection={group.collection} data-project-icon-menu={project ? "" : undefined} data-resource-icon={group.identity||key} data-resource-name={name} data-environment={group.environment}
          onDragStart={event => event.preventDefault()}
          onPointerDown={event => project && rail.beginDrag(event.nativeEvent,event.currentTarget,projects[index],projects.filter(item => item.group.collection==="project" && pinned(item.group.key)===pinned(key)))}
          onKeyDown={event => {
            if (!project || !event.altKey || !["ArrowUp","ArrowDown"].includes(event.key)) return
            const down = event.key==="ArrowDown"
            const neighbor = projects[index+(down?1:-1)]?.group
            const target = neighbor?.collection==="project" && neighbor.key
            if (target && pinned(target)===pinned(key)) {event.preventDefault();rail.move(key,target,down)}
          }}>
          {group.collection==="cloud" ? <AgentIcon agent="codex-cloud" size={20} decorative/> :
            project ? <ProjectIcon identity={group.identity || key} name={name} environment={group.environment} appearance={appearance}/> :
            <Folder aria-hidden="true"/>}
          {status && <span className="rail-status" data-status={status}>{waiting || null}</span>}
        </button>
    })}
  </div>
}
