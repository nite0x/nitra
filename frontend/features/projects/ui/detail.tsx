import type {ReactNode} from "react"
import {ChevronDown, ChevronRight, Folder, ListTodo, GitBranchPlus, Maximize2, MoreHorizontal, Plus, RefreshCw, SquarePen, Trash2} from "lucide-react"
import {uiText} from "@/shared/i18n"
import {NativeSelect, NativeSelectOption} from "@/shared/ui/primitives/native-select"
import {Action} from "@/shared/ui/actions/button"
import {Feedback} from "@/shared/ui/feedback/message"
import type {ProjectOpenTool} from "@/entities/projects/presentation"
import {ProjectIcon} from "@/shared/ui/resource-icons"
import {ResourceSwitcherTrigger} from "@/shared/ui/list-controls"
import {conversationPathKey} from "@/shared/lib/workspace-identity"
import {conversationStatusMatches} from "@/entities/conversations/status"
import {ConversationList} from "@/features/conversations/list/browser"
import {ProjectConversationFeedback, WorkingDirectoryCard, directoryHasIssue, directoryNames, directoryNeedsAttention, directoryUsable, directoryBranch, type DirectoryCardState, type ProjectConversations} from "./working-directories"
import type {Project} from "@/entities/projects/model"
import type {Session} from "@/entities/conversations/catalog"

import type {DirectoryTable} from "./directory-table"

export type DirectoryFilter = "all" | "dirty" | "active" | "clean" | "issues"
export type DirectorySort = "recent" | "name" | "changes"
export type ProjectDetailView = {
  switcher?: import("./project-switcher").ProjectSwitcherOptions
  files?: ReactNode; filesExpanded?: boolean
  interactive?: typeof DirectoryTable; filter: DirectoryFilter; sort: DirectorySort; cards: Map<string, DirectoryCardState>
  conversations: ProjectConversations; directory?: string; readOnly?: boolean; selectedDirectory?: string; missingExpanded?: boolean
}

export function ProjectDetail({project, tool, view,environment}: {environment?:string;project: Project; tool: ProjectOpenTool; view: ProjectDetailView}) {
  const {filter, sort, cards, conversations, directory, readOnly = false} = view
  const sessions = conversations.sessions.filter(session => !session.archived).sort((a, b) => sessionTimestamp(b) - sessionTimestamp(a))
  const sessionsByPath = new Map<string, Session[]>()
  for (const session of sessions) {
    const paths = new Set((session.project_directories ?? [session.cwd]).filter(Boolean).map(conversationPathKey))
    for (const path of paths) {
      const related = sessionsByPath.get(path) ?? []
      related.push(session)
      sessionsByPath.set(path, related)
    }
  }
  const mainKey = conversationPathKey(project.path)
  const resolvedNames = directoryNames(project.worktrees, mainKey, project.folder)
  const items = project.worktrees.map(tree => {
    const key = conversationPathKey(tree.path)
    const primary = key === mainKey
    const name = resolvedNames.get(key) ?? tree.path
    const related = sessionsByPath.get(key) ?? []
    return {tree, primary, name, related, state: cards.get(key) ?? {expanded:true}}
  })
  const main = items.find(item => item.primary)
  const selected = items.find(item => conversationPathKey(item.tree.path) === view.selectedDirectory)
    ?? items.find(item => conversationPathKey(item.tree.path) === directory) ?? (view.interactive && directory ? undefined : main ?? items[0])
  if (view.interactive) return <view.interactive switcher={view.switcher} files={view.files} filesExpanded={view.filesExpanded} key={JSON.stringify([environment,project.id])} {...{project,items,selected,tool,readOnly,conversations}} actions={<ProjectActions project={project} readOnly={readOnly} checkout={selected?.tree ?? null} />} />
  const visible = items.filter(({tree, related}) => {
    switch (filter) {
      case "dirty": return directoryUsable(tree) && !!tree.dirty
      case "active": return !!related.length
      case "clean": return directoryUsable(tree) && !tree.dirty
      case "issues": return directoryHasIssue(tree)
      default: return true
    }
  }).sort((a, b) => {
    if (a.primary !== b.primary) return a.primary ? -1 : 1
    if (sort === "name") return a.name.localeCompare(b.name)
    if (sort === "changes") return (b.tree.dirty || 0) - (a.tree.dirty || 0) || a.name.localeCompare(b.name)
    return sessionTimestamp(b.related[0]) - sessionTimestamp(a.related[0]) || Number(directoryNeedsAttention(b.tree)) - Number(directoryNeedsAttention(a.tree))
  })
  const issueCount = items.filter(({tree}) => directoryHasIssue(tree)).length
  const totalChanges = items.reduce((total, {tree}) => total + (directoryUsable(tree) ? tree.dirty || 0 : 0), 0)
  const totalRunning = sessions.filter(session => conversationStatusMatches(session, "running")).length
  const unknownSessions = !sessions.length && !!(conversations.loading || conversations.error)
  const unknownStatus = items.some(({tree}) => !tree.missing && !tree.prunable && !directoryUsable(tree))
  const missing = items.filter(({tree}) => tree.missing || tree.prunable)
  const groups = [
    {label: uiText("置顶"), entries: visible.filter(item => item.primary && !item.tree.missing && !item.tree.prunable)},
    {label: uiText("活跃 Worktree"), entries: visible.filter(item => !item.primary && !item.tree.missing && !item.tree.prunable)},
  ]

  const showWorktreeNav = items.length > 1 || missing.length > 0 || filter !== "all"
  const selectedSessions = selected?.related ?? []
  const selectedUsable = directoryUsable(selected?.tree)

  return <div className="resource-detail-content project-detail-content" data-project-id={project.id}>
    <header className="project-detail-heading desktop-pane-header">
      <div className="project-detail-identity">
        <a href="#/projects" className="resource-breadcrumb-link" data-action="project-list" data-detail-focus="project-list" aria-label={uiText("返回项目列表")}>{uiText("项目")}</a>
        <ChevronRight className="project-breadcrumb-sep" aria-hidden="true" />
        <ProjectIcon active size={24} />
        <h2 tabIndex={-1} data-detail-focus="project-title" title={project.name}>{project.name}</h2>
        <ResourceSwitcherTrigger kind="project" />
      </div>
      <ul className="project-detail-summary" aria-label={uiText("项目摘要")}>
        <li className="project-summary-stat">{uiText("{0} 个目录", items.length)}</li>
        <li className="project-summary-stat">{unknownStatus ? "—" : totalChanges}{uiText("项本地变更")}</li>
        <li><Action action="project-conversations" id={project.id} variant="ghost" className="project-summary-stat">{unknownSessions ? "—" : sessions.length}{uiText("条项目对话")}</Action></li>
        <li className="project-summary-stat">{unknownSessions ? "—" : totalRunning}{uiText("个运行中 Agent")}</li>
      </ul>
      <ProjectActions project={project} readOnly={readOnly} />
    </header>
    <div className="project-detail-workspace" id="projectDetailWorkspace">
      <div className="project-detail-body project-studio-layout">
        <div className="project-main-pane">
          {directory && project.status_updated_at && !project.refreshing && !items.some(item => conversationPathKey(item.tree.path) === directory) ? <Feedback tone="error">{uiText("此工作目录已不存在或不再属于该项目。")}</Feedback> : null}
          {project.error ? <Feedback tone="error">{project.error}<Action action="project-refresh" id={project.id}>{uiText("重新检查")}</Action></Feedback> : selected ? <>
            <WorkingDirectoryCard project={project.id} tree={selected.tree} name={selected.name} tool={tool} primary={selected.primary} readOnly={readOnly} />
            <aside id="projectFilesPane" className="project-files-pane" aria-label={uiText("文件与改动")} hidden={!selectedUsable}>
              <header className="project-files-heading">
                <h3>{uiText("文件与改动")}</h3>
                <span id="projectFilesDirectory" />
                <Action action="project-directory-files-expand" variant="ghost" size="icon-sm" title={uiText("全屏查看文件")} aria-label={uiText("全屏查看文件")} aria-pressed={false}><Maximize2 aria-hidden="true" /></Action>
              </header>
              <div id="projectFilesMount" />
            </aside>
          </> : <div className="project-detail-empty" role="status">{project.refreshing ? uiText("正在发现工作目录…") : uiText("尚未发现工作目录，请检查项目路径后重新扫描。")}<Action action="project-refresh" id={project.id}>{uiText("重新检查")}</Action></div>}
        </div>
        <aside className="project-right-rail" aria-label={uiText("工作目录与关联对话")}>
          {showWorktreeNav ? <nav className="project-worktree-nav" aria-label={uiText("项目工作目录")}>
            <div className="project-rail-heading">
              <h3>{uiText("工作目录")}<span>{items.length}</span></h3>
              <div className="project-directory-controls">
                <NativeSelect size="sm" defaultValue={filter} data-project-directory-filter aria-label={uiText("筛选工作目录")}>
                  <NativeSelectOption value="all">{uiText("全部目录")}</NativeSelectOption><NativeSelectOption value="dirty">{uiText("有改动")}</NativeSelectOption><NativeSelectOption value="active">{uiText("有对话")}</NativeSelectOption><NativeSelectOption value="clean">{uiText("干净")}</NativeSelectOption><NativeSelectOption value="issues">{uiText("需要处理 ·")} {issueCount}</NativeSelectOption>
                </NativeSelect>
                <NativeSelect size="sm" defaultValue={sort} data-project-directory-sort aria-label={uiText("排序工作目录")}><NativeSelectOption value="recent">{uiText("最近使用")}</NativeSelectOption><NativeSelectOption value="name">{uiText("名称")}</NativeSelectOption><NativeSelectOption value="changes">{uiText("改动数量")}</NativeSelectOption></NativeSelect>
              </div>
            </div>
            <div className="project-worktree-scroll">
              {groups.filter(group => group.entries.length > 0).map(group => <section key={group.label} className="project-worktree-group"><h4>{group.label}<span>{group.entries.length}</span></h4>{group.entries.map(item => <Action key={item.tree.path} action="project-directory-select" id={project.id} data-path={item.tree.path} variant="ghost" className="project-worktree-row justify-start h-auto" aria-pressed={selected === item}>
                <Folder aria-hidden="true" /><span><strong title={item.name}>{item.name}</strong><small title={item.tree.path}>{directoryBranch(item.tree)}</small></span>{item.tree.error ? <span className="project-worktree-badge" title={item.tree.error}>{uiText("读取失败")}</span> : item.tree.dirty ? <span className="project-worktree-badge">{item.tree.dirty}</span> : null}
              </Action>)}</section>)}
              {missing.length ? <section className="project-worktree-group project-missing-group">
                <Action action="project-directory-missing-toggle" id={project.id} variant="ghost" aria-expanded={!!view.missingExpanded} aria-controls="projectMissingDirectories">{view.missingExpanded ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}{uiText("失效目录")}<span>{missing.length}</span></Action>
                <span title={uiText("失效目录清理接口暂不可用")}><Action action="project-directory-cleanup-missing" id={project.id} variant="ghost" disabled><Trash2 aria-hidden="true" />{uiText("一键清理")}</Action></span>
                <div id="projectMissingDirectories" hidden={!view.missingExpanded}>{missing.map(item => <div key={item.tree.path} className="project-missing-row"><Action action="project-directory-select" id={project.id} data-path={item.tree.path} variant="ghost" className="project-worktree-row justify-start h-auto" aria-pressed={selected === item}><span><strong title={item.name}>{item.name}</strong><small title={item.tree.path}>{uiText("目录丢失")}</small></span></Action><span title={uiText("失效目录清理接口暂不可用")}><Action action="project-directory-cleanup-missing" id={project.id} data-path={item.tree.path} variant="ghost" size="icon-sm" aria-label={uiText("清理失效目录")} disabled><Trash2 aria-hidden="true" /></Action></span></div>)}</div>
              </section> : null}
            </div>
          </nav> : null}
          <section className="project-conversations-pane" aria-label={uiText("关联对话")}>
            <div className="project-rail-heading">
              <h3>{uiText("关联对话")}<span>{selectedSessions.length}</span></h3>
              {selected ? <Action action="project-conversation-new" id={project.id} data-path={selected.tree.path} variant="ghost" size="icon-sm" disabled={!selectedUsable || readOnly} title={uiText("在此目录新建对话")} aria-label={uiText("在此目录新建对话")}><SquarePen aria-hidden="true" /></Action> : null}
            </div>
            <div className="project-conversations-scroll">
              {conversations.error && selectedSessions.length ? <ProjectConversationFeedback project={project.id} conversations={conversations} /> : null}
              <ConversationList sessions={selectedSessions} showDirectory={false} showContext={false} loading={conversations.loading && !selectedSessions.length} error={!!conversations.error && !selectedSessions.length} canCreate={false} projectAction={project.id} />
            </div>
          </section>
        </aside>
      </div>
    </div>
  </div>
}

function sessionTimestamp(session?: Session) { return session?.updated_at || session?.updatedAt || 0 }


export function ProjectActions({project,readOnly,checkout}:{project:Project;readOnly:boolean;checkout?:Project["worktrees"][number] | null}){
 const main=checkout !== undefined ? checkout : project.worktrees.find(tree=>conversationPathKey(tree.path)===conversationPathKey(project.path))
 return <div className="project-detail-actions">
        <Action action="new-worktree" id={project.id} variant={checkout !== undefined ? "outline" : "ghost"} size={checkout !== undefined?"sm":"icon-sm"} title={uiText("创建 Worktree")} aria-label={uiText("创建 Worktree")} disabled={!!project.error}><GitBranchPlus aria-hidden="true" />{checkout !== undefined&&<span>{uiText("新建目录")}</span>}</Action>
        <details className="workspace-project-details project-more"><summary title={uiText("更多项目操作")} aria-label={uiText("更多项目操作")}><MoreHorizontal aria-hidden="true" /></summary>
          <div className="workspace-project-details-body">
            <Action action="project-conversation-new" id={project.id} data-path={checkout?.path} variant="ghost" disabled={!!project.error || !directoryUsable(main ?? undefined) || readOnly}><Plus aria-hidden="true" />{uiText("新建对话")}</Action>
            <Action action="project-task-new" id={project.id} variant="ghost" disabled={readOnly}><ListTodo aria-hidden="true" />{uiText("创建任务")}</Action>
            <Action action="project-refresh" id={project.id} variant="ghost"><RefreshCw aria-hidden="true" />{uiText("刷新 Git 状态")}</Action>
            <Action action="git-open" id={project.id} data-path={checkout?.path} variant="ghost" disabled={!!project.error || checkout === null}>{uiText("Git 操作 · 分支管理")}</Action>
            <Action action="project-open-remote" id={project.id} data-path={project.path} variant="ghost" disabled={!!project.error}>{uiText("打开远端仓库")}</Action>
            <hr /><Action action="remove-project" id={project.id} variant="ghost" className="text-destructive">{uiText("移除登记")}</Action>
          </div>
        </details>
      </div>
    }
