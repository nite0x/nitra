import {ChevronRight, CircleAlert, CodeXml, Copy, Folder, FolderOpen, GitBranch, Layers, Maximize2, MessageSquare, MoreHorizontal, Plus, RefreshCw, Terminal} from "lucide-react"
import {uiLocale, uiText} from "@/shared/i18n"
import {Action} from "@/shared/ui/actions/button"
import {Feedback} from "@/shared/ui/feedback/message"
import {StatusBadge} from "@/shared/ui/data-display/status-badge"
import {Branch, projectOpenLabels, TreeStatus, type ProjectOpenTool} from "@/entities/projects/presentation"
import {conversationPathKey} from "@/shared/lib/workspace-identity"
import {conversationStatusMatches} from "@/entities/conversations/status"
import {sessionTime} from "@/entities/conversations/presentation"
import type {Session} from "@/entities/conversations/catalog"
import type {Worktree} from "@/entities/projects/model"
import {compactWorkspacePath} from "@/shared/lib/workspace-path"

export type DirectorySection = "changes" | "sessions" | "git"
export type DirectoryCardState = { expanded: boolean; section?: DirectorySection }
export type ProjectConversations = { sessions: Session[]; loading?: boolean; error?: string }

export const directoryHasIssue = (tree: Worktree) => !!(tree.missing || tree.prunable || tree.error)
export const directoryUsable = (tree?: Worktree) => !!tree && !tree.bare && !directoryHasIssue(tree) && !!tree.status_updated_at
export const directoryNeedsAttention = (tree: Worktree) => directoryHasIssue(tree) || !!(tree.dirty || tree.operation || tree.conflicts?.length ||
  (tree.upstream && !tree.detached && tree.sync_available && (tree.sync_ahead || tree.sync_behind)))
export function directoryName(tree: Worktree, primary: boolean, projectFolder?: string) {
  if (primary) return uiText("主工作目录")
  const segments = tree.path.split(/[\\/]/).filter(Boolean)
  const folder = segments.at(-1)
  return (folder === projectFolder && segments.at(-2)) || folder || tree.path
}
export function directoryNames(trees: Worktree[], mainKey: string, projectFolder?: string) {
  const entries = trees.map(tree => {
    const key = conversationPathKey(tree.path)
    const primary = key === mainKey
    const segments = tree.path.split(/[\\/]/).filter(Boolean)
    return { key, primary, segments, name: directoryName(tree, primary, projectFolder) }
  })
  const counts = new Map<string, number>()
  for (const entry of entries) if (!entry.primary) counts.set(entry.name, (counts.get(entry.name) ?? 0) + 1)
  for (let depth = 2; depth <= 3; depth++) {
    const colliding = new Set([...counts.entries()].filter(([, count]) => count > 1).map(([name]) => name))
    if (!colliding.size) break
    counts.clear()
    for (const entry of entries) {
      if (!entry.primary && colliding.has(entry.name) && entry.segments.length >= depth) {
        const tail = entry.segments.slice(-depth)
        entry.name = tail.join("/")
      }
      if (!entry.primary) counts.set(entry.name, (counts.get(entry.name) ?? 0) + 1)
    }
  }
  return new Map(entries.map(entry => [entry.key, entry.name]))
}
export const directoryBranch = (tree: Worktree) => tree.branch || (tree.detached ? (tree.head ? `detached @ ${tree.head.slice(0, 7)}` : "detached HEAD") : tree.bare ? uiText("裸仓库") : uiText("尚未读取分支"))
const updatedAt = (session: Session) => session.updated_at || session.updatedAt || 0

export function DirectoryPath({path, project}: {path: string; project?: boolean}) {
  return <button type="button" className="directory-path" data-action="copy-path" data-path={path} data-detail-focus="copy-path"
    title={path} aria-label={project ? uiText("复制项目路径 {0}", path) : uiText("复制目录路径 {0}", path)}>
    <span>{compactWorkspacePath(path)}</span><Copy aria-hidden="true" />
  </button>
}

export function ProjectConversationRows({project, sessions, directoryLabels}: {
  project: string; sessions: Session[]; directoryLabels?: Map<string, string[]>
}) {
  return <ul className="project-conversation-rows">{sessions.map(session => {
    const timestamp = updatedAt(session)
    const context = directoryLabels?.get(session.id)?.join(", ")
    const waiting = conversationStatusMatches(session, "waiting")
    const running = conversationStatusMatches(session, "running")
    return <li key={session.id}>
      <Action action="project-conversations" id={project} variant="ghost" className="project-conversation-row" data-session={session.id} data-detail-focus={`session:${session.id}`}>
        <span className="project-conversation-icon"><MessageSquare aria-hidden="true" /></span>
        <span className="project-conversation-info">
          <strong>{session.name || uiText("未命名对话")}</strong>
          <span>{session.provider === "cursor" ? "Cursor" : session.provider === "agy" ? "Antigravity" : session.provider === "opencode" ? "OpenCode" : session.provider === "pi" ? "Pi" : "Codex"}{context ? ` · ${context}` : ""}</span>
        </span>
        {waiting || running ? <StatusBadge tone={waiting ? "warning" : "accent"}>{waiting ? uiText("待确认") : uiText("运行中")}</StatusBadge> : null}
        {timestamp ? <time dateTime={new Date(timestamp * 1000).toISOString()}>{sessionTime(timestamp)}</time> : null}
        <ChevronRight className="project-conversation-enter" aria-hidden="true" />
      </Action>
    </li>
  })}</ul>
}

export function ProjectConversationFeedback({conversations, project, empty}: {conversations: ProjectConversations; project: string; empty?: string}) {
  if (conversations.error) return <div className="project-conversation-feedback" role="alert">
    <span>{uiText("对话读取失败：")}{conversations.error}</span>
    <Action action="project-conversations-refresh" id={project} size="sm">{uiText("重试")}</Action>
  </div>
  if (conversations.loading && !conversations.sessions.length) return <p role="status" className="directory-muted">{uiText("正在读取项目对话…")}</p>
  return empty ? <p className="directory-muted">{empty}</p> : null
}

export function WorkingDirectoryCard({project, tree, name, primary, tool, readOnly}: {
  project: string; tree: Worktree; name: string; primary: boolean; tool: ProjectOpenTool; state?: DirectoryCardState
  sessions?: Session[]; conversations?: ProjectConversations; readOnly: boolean
}) {
  const path = tree.path
  const issue = directoryHasIssue(tree)
  const usable = directoryUsable(tree)
  const target = { id: project, "data-path": path }
  return <article tabIndex={-1} data-directory-path={path} data-primary-directory={primary || undefined} className="working-directory-card directory-studio">
    <div className="directory-card-body">
      <div className="directory-card-row">
        <div className="directory-card-main">
          <div className="directory-identity-main">
            <Folder aria-hidden="true" />
            <h4 title={name}>{name}</h4>
            <DirectoryPath path={path} />
            {!usable ? <TreeStatus tree={tree} compact /> : null}
          </div>
        </div>
        <div className="directory-actions">
          <Action action="project-conversation-new" {...target} variant="secondary" className="directory-create-conversation" disabled={!usable || readOnly}><Plus aria-hidden="true" />{uiText("在此目录新建对话")}</Action>
          <details className="workspace-more directory-more" data-project-open>
            <summary title={uiText("{0} 更多操作", name)} aria-label={uiText("{0} 更多操作", name)}><MoreHorizontal aria-hidden="true" /></summary>
            <div className="workspace-more-menu">
              <Action action={tool === "terminal" ? "project-terminal" : `project-open-${tool}`} {...target} data-project-open-primary disabled={!usable} title={uiText("用 {0} 打开工作目录", projectOpenLabels[tool])} aria-label={uiText("用 {0} 打开工作目录", projectOpenLabels[tool])}>{tool === "terminal" ? <Terminal aria-hidden="true" /> : <CodeXml aria-hidden="true" />}<span data-project-open-label>{uiText("{0} 打开", projectOpenLabels[tool])}</span></Action>
              {(["vscode", "idea", "terminal"] as const).filter(choice => choice !== tool).map(choice => <Action key={choice} action={choice === "terminal" ? "project-terminal" : `project-open-${choice}`} {...target} data-project-open-choice={choice} disabled={!usable}>{choice === "terminal" ? <Terminal aria-hidden="true" /> : <CodeXml aria-hidden="true" />}{projectOpenLabels[choice]}</Action>)}
              <Action action="project-open-folder" {...target} disabled={!usable}><FolderOpen aria-hidden="true" />{uiText("在文件管理器中打开")}</Action>
              <Action action="git-open" {...target} disabled={!usable}>{uiText("Git 操作")}</Action>
              <Action action="project-commit-plan" {...target} disabled={!usable}><Layers aria-hidden="true" />{uiText("分批提交")}</Action>
              <Action action="project-open-remote" {...target} disabled={!usable}>{uiText("打开远端仓库")}</Action>
              {!primary && !tree.bare ? <Action action="remove-worktree" {...target} disabled={issue}>{uiText("移除 Worktree")}</Action> : null}
            </div>
          </details>
        </div>
      </div>
      {issue ? <Feedback tone="error" className="directory-recovery"><p><CircleAlert aria-hidden="true" />{tree.error || uiText("检查 Worktree 目录是否仍在原位置。")}</p><Action action="project-refresh" {...target}>{uiText("重新检查")}</Action></Feedback> : null}
      <div className="directory-overview-strip">
        <DirectoryGit tree={tree} project={project} usable={usable} />
        <DirectoryChanges tree={tree} usable={usable} />
      </div>
    </div>
  </article>
}

function DirectoryChanges({tree, usable}: {tree: Worktree; usable: boolean}) {
  const counts = tree.changes
  const breakdown = counts && ([
    ["modified", counts.modified, uiText("修改 {0}", counts.modified)],
    ["added", counts.added, uiText("新增 {0}", counts.added)],
    ["deleted", counts.deleted, uiText("删除 {0}", counts.deleted)],
  ] as const)
  return <div className="directory-overview-row directory-changes-row">
    <span className="directory-overview-label">
      {uiText("本地变更")}
      {usable && tree.dirty ? <StatusBadge tone="warning">{tree.dirty}</StatusBadge> : null}
    </span>
    {!usable ? <span className="directory-muted">{uiText("目录状态暂不可用")}</span> : tree.dirty && breakdown ? <div className="directory-change-breakdown">
      <svg className="directory-change-bar" aria-hidden="true" viewBox={`0 0 ${tree.dirty} 1`} preserveAspectRatio="none">
        <rect data-kind="modified" x={0} width={counts.modified} height={1} />
        <rect data-kind="added" x={counts.modified} width={counts.added} height={1} />
        <rect data-kind="deleted" x={counts.modified + counts.added} width={counts.deleted} height={1} />
      </svg>
      <span className="directory-change-legend">{breakdown.map(([kind, , label]) => <span key={kind} data-kind={kind}>{label}</span>)}</span>
    </div> : <span className="directory-muted">{tree.dirty ? uiText("{0} 项改动", tree.dirty) : uiText("工作目录干净，无未提交改动")}</span>}
    {usable ? <div className="directory-summary-actions">
      <Action action="project-directory-files-expand" variant="ghost" size="sm" title={uiText("全屏查看文件")} aria-label={uiText("全屏查看文件")} aria-pressed={false}><Maximize2 aria-hidden="true" />{uiText("全屏")}</Action>
    </div> : null}
  </div>
}

function DirectoryGit({tree, project, usable}: {tree: Worktree; project: string; usable: boolean}) {
  const checkedAt = tree.status_updated_at ? new Date(tree.status_updated_at).toLocaleTimeString(uiLocale(), { hour12: false }) : ""
  return <div className="directory-overview-row directory-git-row">
    <span className="directory-overview-label">{uiText("Git 状态")}</span>
    <div className="directory-git-meta">
      <Branch><GitBranch aria-hidden="true" /><span title={directoryBranch(tree)}>{directoryBranch(tree)}</span></Branch>
      {tree.head ? <code className="directory-head-sha" title={tree.head}>{tree.head.slice(0, 8)}</code> : null}
      {usable ? <>
        <GitSyncStatus tree={tree} />
        {tree.compare_available ? <span className="directory-baseline">
          {uiText("相对基线")} <code>{tree.comparison_ref}</code> · {tree.ahead || tree.behind ? uiText("领先 {0} · 落后 {1}", tree.ahead || 0, tree.behind || 0) : uiText("与基线一致")}
        </span> : null}
      </> : <span className="directory-muted">{uiText("目录状态暂不可用")}</span>}
      {tree.locked ? <StatusBadge tone="warning">{uiText("已锁定")}</StatusBadge> : null}
      {checkedAt ? <time className="directory-checked-at" data-status-path={tree.path} dateTime={tree.status_updated_at} title={uiText("上次检查 {0}", checkedAt)}>{checkedAt}</time> : null}
    </div>
    <div className="directory-summary-actions">
      <Action action="project-refresh" id={project} variant="ghost" size="icon-sm" title={checkedAt ? uiText("刷新 Git 状态 · 上次检查 {0}", checkedAt) : uiText("刷新 Git 状态")} aria-label={uiText("刷新 Git 状态")}><RefreshCw aria-hidden="true" /></Action>
      <Action action="git-open" id={project} data-path={tree.path} variant="ghost" size="sm" disabled={!usable}>{uiText("Git 操作")}<ChevronRight aria-hidden="true" /></Action>
    </div>
  </div>
}

function GitSyncStatus({tree, compact = false}: {tree: Worktree; compact?: boolean}) {
  const {upstream, detached, sync_available, sync_ahead = 0, sync_behind = 0, operation, conflicts} = tree
  const synced = sync_available && !!upstream && !detached && !sync_behind && !sync_ahead
  const diverged = sync_available && !!upstream && !detached && (sync_ahead > 0 || sync_behind > 0)
  if (compact && detached && !operation) return null
  return <div className="directory-sync" title={uiText("同步数量基于本地最近获取的上游记录；获取远端后更新。")}>
    {!compact || !detached ? (diverged ? <StatusBadge tone="neutral">
      <span className="directory-sync-summary"><code title={upstream}>{upstream}</code>
        <span role="img" className="directory-sync-counts" aria-label={uiText("待推送 {0} 个提交，待拉取 {1} 个提交", sync_ahead, sync_behind)} title={uiText("↑ 待推送 {0} · ↓ 待拉取 {1}{2}", sync_ahead, sync_behind, sync_ahead && sync_behind ? uiText(" · 已分歧") : "")}>
          <span data-active={sync_ahead > 0}>↑{sync_ahead}</span><span data-active={sync_behind > 0}>↓{sync_behind}</span>
        </span>
      </span>
    </StatusBadge> : <span className="directory-sync-inline" data-synced={synced || undefined}>
      {upstream && !detached ? <span className="directory-sync-summary"><code title={upstream}>{upstream}</code>
        {sync_available ? <span role="img" className="directory-sync-counts" aria-label={uiText("待推送 {0} 个提交，待拉取 {1} 个提交", sync_ahead, sync_behind)} title={uiText("↑ 待推送 {0} · ↓ 待拉取 {1}{2}", sync_ahead, sync_behind, "")}>
          <span data-active={false}>↑{sync_ahead}</span><span data-active={false}>↓{sync_behind}</span>
        </span> : <span title={uiText("上游不可用，请获取远端")}>{uiText("暂不可用")}</span>}
      </span> : detached ? uiText("游离 HEAD") : uiText("未设置上游")}
    </span>) : null}
    {operation ? <StatusBadge tone="warning">{operation === "merge" ? uiText("合并进行中{0}", conflicts?.length ? uiText(" · {0} 个冲突文件", conflicts.length) : uiText(" · 等待完成提交")) : uiText("{0} 进行中", operation)}</StatusBadge> : null}
  </div>
}
