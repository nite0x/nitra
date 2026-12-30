import {setupPaneScrollbar} from "@/shared/lib/overlay-scrollbar"
import {uiText} from "@/shared/i18n"
import {FolderOpen, LayoutGrid, List, Plus} from "lucide-react"
import {Action} from "@/shared/ui/actions/button"
import {StatusBadge} from "@/shared/ui/data-display/status-badge"
import type {ProjectOpenTool} from "@/entities/projects/presentation"
import {ProjectIcon} from "@/shared/ui/resource-icons"
import type {Project} from "@/entities/projects/model"
import {ProjectDetail, type ProjectDetailView} from "./detail"
import type {ProjectConversations} from "./working-directories"
import {conversationPathKey} from "@/shared/lib/workspace-identity"
import {conversationStatusMatches} from "@/entities/conversations/status"
import {sessionTime} from "@/entities/conversations/presentation"
import {compactWorkspacePath} from "@/shared/lib/workspace-path"
import {directoryUsable, directoryHasIssue} from "./working-directories"

export type ProjectFilter = "all" | "dirty" | "error" | "running" | "missing"
const hasIssue = (p: Project) => !!p.error || p.worktrees.some(directoryHasIssue)
const hasChanges = (p: Project) => p.worktrees.some(t => (t.dirty || 0) > 0)

export function Projects({environment="local", projects, selectedID, openTool = "vscode", filter = "all", detailOpen = false, detailView, searching = false, status, listMode = "list", activity = {sessions:[], loading:true}}: {
  environment?: string; projects: Project[]; selectedID: string | null; openTool?: ProjectOpenTool; filter?: ProjectFilter; detailOpen?: boolean; detailView: ProjectDetailView; searching?: boolean; status?: "loading" | "empty"; listMode?: "list" | "card"; activity?: ProjectConversations
}) {
  const metrics = new Map(projects.map(project => {
    const paths = new Set([project.path, ...project.worktrees.map(tree => tree.path)].map(conversationPathKey))
    const sessions = [...new Map(activity.sessions.filter(session => !session.archived && (session.project_ids?.includes(project.id) || session.primary_project_id === project.id || (session.project_directories ?? [session.cwd]).some(path => paths.has(conversationPathKey(path))))).map(session => [session.id, session])).values()]
    return [project.id, {running:sessions.filter(session => conversationStatusMatches(session, "running")).length, updated:Math.max(0, ...sessions.map(session => session.updated_at || session.updatedAt || 0)), missing:project.worktrees.filter(tree => tree.missing || tree.prunable).length}]
  }))
  const matches = (project: Project, value: string) => value === "dirty" ? hasChanges(project) : value === "error" ? hasIssue(project) : value === "missing" ? !!metrics.get(project.id)?.missing : value === "running" ? !!metrics.get(project.id)?.running : true
  const visible = projects.filter(project => matches(project, filter))
  const p = detailOpen ? projects.find(p => p.id === selectedID) : undefined
  const filters = [{value:"all",label:uiText("全部")},{value:"running",label:uiText("运行中")},{value:"dirty",label:uiText("有改动")},{value:"missing",label:uiText("待清理")}]
  return <div className="project-workspace shadcn-scope" data-pane={detailOpen ? "detail" : "list"}>
    <section id="projectListPane" className="project-browser resource-list-page workspace-pane" aria-label={uiText("项目列表")} hidden={detailOpen}>
      <fieldset className="project-filters m-0 min-w-0 border-x-0 border-t-0" aria-label={uiText("筛选项目")} hidden={!!status}>{filters.map(f => <Action key={f.value} action="project-filter" data-filter={f.value} variant={filter === f.value ? "secondary" : "ghost"} aria-pressed={filter === f.value}>{f.label}<span>{f.value === "running" && (activity.loading || activity.error) ? "—" : projects.filter(project => matches(project, f.value)).length}</span></Action>)}<span className="project-view-switch">{(["list", "card"] as const).map(mode => { const label = mode === "list" ? uiText("对齐列表") : uiText("轻卡片"); return <Action key={mode} action="project-view-mode" data-mode={mode} variant="ghost" size="icon-sm" aria-label={label} title={label} aria-pressed={listMode === mode}>{mode === "list" ? <List aria-hidden="true" /> : <LayoutGrid aria-hidden="true" />}</Action>})}</span></fieldset>
      <div ref={setupPaneScrollbar} className="project-list-scroll resource-list-scroll">{activity.error ? <div role="alert" className="project-activity-feedback">{uiText("对话读取失败：")}{activity.error}<Action action="project-activity-refresh" variant="link">{uiText("重试")}</Action></div> : null}{visible.length ? <div className="project-list-group" data-view-mode={listMode}>{visible.map(project => {
        const metric = metrics.get(project.id)
        if (!metric) return null
        const dirty = project.worktrees.reduce((sum, tree) => sum + (tree.dirty || 0), 0)
        const usable = directoryUsable(project.worktrees.find(tree => conversationPathKey(tree.path) === conversationPathKey(project.path))) && !project.error
        return <article key={project.id} className="project-list-item" data-id={project.id}>
          <div className="project-list-identity">
            <span className="project-list-avatar"><ProjectIcon active={selectedID === project.id} size={listMode === "card" ? 24 : 20} /></span>
            <Action action="select-project" id={project.id} variant="ghost" className="project-list-open justify-start h-auto" aria-label={uiText("打开 {0} 的工作目录", project.name)}>
            <span><strong>{project.name}</strong><small title={project.path}>{compactWorkspacePath(project.path)}</small></span>
          </Action></div>
          <div className="project-list-activity"><span>{activity.loading || activity.error ? "—" : uiText("{0} 个运行中 Agent", metric.running)}</span><small>{activity.loading || activity.error ? uiText("暂不可用") : metric.updated ? sessionTime(metric.updated) : uiText("暂无关联对话")}</small></div>
          <div className="project-list-stats"><span>{uiText("{0} 个目录", project.worktrees.length)}</span><small>{uiText("{0} 项本地变更", dirty)}</small>{metric.missing ? <Action action="project-missing-open" id={project.id} variant="ghost" className="project-cleanup-tag">{uiText("{0} 个待清理", metric.missing)}</Action> : project.error ? <StatusBadge tone="error">{uiText("读取失败")}</StatusBadge> : hasIssue(project) ? <StatusBadge tone="error">{uiText("需要处理")}</StatusBadge> : null}</div>
          <div className="project-list-quick-actions"><Action action="project-conversation-new" id={project.id} data-path={project.path} variant="ghost" size="icon-sm" disabled={!usable || detailView.readOnly} aria-label={uiText("新建对话")} title={uiText("新建对话")}><Plus aria-hidden="true" /></Action><Action action="project-open-folder" id={project.id} data-path={project.path} variant="ghost" size="icon-sm" disabled={!usable} aria-label={uiText("打开目录")} title={uiText("打开目录")}><FolderOpen aria-hidden="true" /></Action></div>
        </article>
      })}</div> : null}{status ? <div className="project-list-empty" role="status">{status === "loading" ? uiText("正在读取当前环境的项目…") : uiText("当前环境没有已登记的项目")}</div> : !visible.length ? <div className="project-list-empty">{uiText("没有匹配的项目")}{searching ? <Action action="clear-project-search" variant="link">{uiText("清除搜索")}</Action> : null}{filter !== "all" ? <Action action="project-filter" data-filter="all" variant="link">{uiText("查看全部项目")}</Action> : null}</div> : null}</div>
    </section>
    <section id="projectDetail" className="project-detail workspace-pane" hidden={!detailOpen} aria-label={p ? uiText("{0} 项目详情", p.name) : uiText("项目详情")}>
      {p ? <ProjectDetail environment={environment} project={p} tool={openTool} view={detailView} /> : <div className="resource-detail-content">
        <div className="project-detail-empty" role="status">{status === "empty" ? uiText("登记本地 Git 仓库，或从 Git 克隆新项目。已有 Worktree 会自动发现。") : status === "loading" ? uiText("正在读取当前环境的项目…") : uiText("这个项目已不存在，请重新选择项目")}</div>
        {detailOpen ? <a href="#/projects" data-action="project-list" className="resource-breadcrumb-link">{uiText("返回项目列表")}</a> : null}
      </div>}
    </section>
  </div>
}
