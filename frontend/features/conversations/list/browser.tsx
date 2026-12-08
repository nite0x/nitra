import {uiText, uiLocale} from "@/shared/i18n"
import {Fragment} from "react"
import {ConversationCreationIntro} from "@/shared/ui/conversation-surface"
import {ShortcutBadge} from "@/shared/ui/resource-icons"
import {Search, ArrowLeft, LayoutDashboard, X, ChevronUp, ChevronsDownUp, ChevronsUpDown, Pin, GitBranch, Cloud, RotateCw, Folder, FolderOpen, MessageSquare, CircleAlert, Files, Maximize2, LoaderCircle, CircleHelp, CircleStop, ArrowRightLeft, CircleCheck, Columns2, SquarePen, SquareSplitHorizontal, ListFilter as ListFilterIcon, type LucideIcon} from "lucide-react"
import {AgentIcon} from "@/entities/conversations/agent-icon"
import {ListCreateButton, ListFilter, ListSearch} from "@/shared/ui/list-controls"
import {Button} from "@/shared/ui/primitives/button"
import {Input} from "@/shared/ui/primitives/input"
import {Label} from "@/shared/ui/primitives/label"
import {Check as Checkbox} from "@/shared/ui/forms/check"
import {NativeSelect} from "@/shared/ui/primitives/native-select"
import {SessionHistoryPanel} from "./sessions"
import type {Session} from "@/entities/conversations/catalog"

import type {ConversationTreeRow} from "./tree"
import {isGeneralConversationDirectory} from "@/entities/conversations/context"
import {conversationPathKey} from "@/shared/lib/workspace-identity"

type SidebarMode = "recent" | "grouped"

function splitMiddleTruncate(text: string): [string, string] | null {
  const chars = Array.from(text)
  if (chars.length <= 5) return null
  const width = (char: string) => (char.codePointAt(0) || 0) > 0xff ? 2 : 1
  const total = chars.reduce((sum, char) => sum + width(char), 0)
  const targetTail = Math.min(8, Math.floor(total / 2))
  let tailWidth = 0
  let split = chars.length
  while (split > 2 && tailWidth < targetTail) {
    const next = width(chars[split - 1])
    if (tailWidth > 0 && tailWidth + next > targetTail) break
    tailWidth += next
    split--
  }
  if (split <= 1 || split >= chars.length) return null
  return [chars.slice(0, split).join(""), chars.slice(split).join("")]
}

function MiddleTruncate({ text }: { text: string }) {
  const parts = splitMiddleTruncate(text)
  if (!parts) return <span>{text}</span>
  return <span className="session-middle-truncate"><span className="session-middle-truncate-start">{parts[0]}</span><span className="session-middle-truncate-end">{parts[1]}</span></span>
}

export interface ConversationScope { kind: string; id?: string; name: string; cwd?: string; environment?: string; environmentName?: string }
export function SessionBrowser() {
  return <><div className="session-browser shadcn-scope" id="sessionBrowser" data-pane="list" hidden>
    <div className="session-browser-body">
      <aside className="session-browser-list" id="sessionBrowserListPane" aria-label={uiText("对话列表")}><div className="session-browser-list-tools">
        <span id="sessionBrowserCount" className="sr-only" role="status" aria-live="polite" />
        <span id="sessionProjectOrderStatus" className="sr-only" role="status" />
        <p id="sessionBrowserContext" className="sr-only" />
        <ListSearch variant="plain" id="sessionBrowserScopeBar" input="sessionBrowserSearch" label={uiText("搜索对话、项目或分支")} placeholder={uiText("搜索对话…")} clear={{ id:"sessionSearchClear", "data-conversation-action":"clear-search" }} leading={
          <Button type="button" variant="ghost" size="sm" id="sessionSidebarNewChat" className="session-sidebar-new-chat" data-conversation-action="new" data-conversation-standalone="true" title={uiText("新建对话")} hidden>
            <SquarePen aria-hidden="true" /><span>{uiText("新建对话")}</span>
          </Button>
        } filter={<>
          <Button type="button" variant="ghost" size="icon-sm" id="sessionSearchToggle" className="session-search-toggle size-[28px] rounded-[5px]"
            aria-label={uiText("搜索对话")} title={uiText("搜索对话")} aria-controls="sessionBrowserSearch" aria-expanded={false} hidden>
            <Search aria-hidden="true" />
          </Button>
          <ListFilter id="sessionScopePicker" label={uiText("筛选对话")} descriptionID="sessionScopeLabel" description={uiText("全部对话")} menuClass="session-scope-menu" icon={<ListFilterIcon aria-hidden="true" />}>
          <Label className="sr-only" htmlFor="sessionScopeSearch">{uiText("切换对话范围")}</Label><Input id="sessionScopeSearch" className="h-[32px] text-[12px] shadow-none focus-visible:ring-2 focus-visible:ring-ring/20" type="search" placeholder={uiText("搜索项目或目录")} />
          {/* biome-ignore lint/a11y/useSemanticElements: These command groups retain the shared controller layout, rather than native fieldset form styling. */}
          <div id="sessionSidebarModes" className="session-sidebar-modes" role="group" aria-label={uiText("对话列表显示方式")} hidden>
            <Button type="button" size="sm" variant="ghost" data-conversation-list-mode="recent" aria-controls="sessionBrowserList" aria-pressed={false}>{uiText("按时间")}</Button>
            <Button type="button" size="sm" variant="ghost" data-conversation-list-mode="grouped" aria-controls="sessionBrowserList" aria-pressed={true}>{uiText("分组")}</Button>
          </div>
          {/* biome-ignore lint/a11y/useSemanticElements: These command groups retain the shared controller layout, rather than native fieldset form styling. */}
          <div id="sessionSidebarProjectDisplay" role="group" aria-label={uiText("项目分组显示")} hidden>
            <Checkbox name="icons" defaultChecked label={uiText("显示项目图标")} />
            <Checkbox name="counts" label={uiText("显示项目对话数量")} />
            <Checkbox name="recent" defaultChecked label={uiText("显示最近对话")} />
          </div>
          <Button type="button" variant="ghost" size="sm" data-conversation-action="all" id="sessionScopeAll" hidden>{uiText("查看全部对话")}</Button>
          <div id="sessionScopeOptions" />
          <div className="session-scope-filters">
            <label htmlFor="sessionsEnvironment" id="sessionEnvironmentField" className="session-environment-label" hidden><span>{uiText("执行环境")}</span><NativeSelect id="sessionsEnvironment" aria-label={uiText("筛选对话环境")}><option value="">{uiText("全部环境")}</option></NativeSelect></label>
            <label className="session-browser-archive"><input id="sessionBrowserArchived" type="checkbox" aria-label={uiText("查看已归档对话")} /><span>{uiText("仅查看已归档对话")}</span></label>
            {/* biome-ignore lint/a11y/useSemanticElements: These command groups retain the shared controller layout, rather than native fieldset form styling. */}
            <div id="sessionStatusFilters" className="session-status-filters" role="group" aria-label={uiText("按对话状态筛选")}>{[["all", uiText("全部")], ["running", uiText("进行中")], ["waiting", uiText("待确认")], ["unread", uiText("未读")]].map(([value, label]) => <button key={value} type="button" data-conversation-status={value} aria-pressed={value === "all"}>{label}<span data-status-count={value} hidden /></button>)}</div>
            <Button type="button" variant="ghost" size="sm" id="sessionClearFilters" data-conversation-action="clear-filters" hidden>{uiText("清除筛选")}</Button>
          </div>
            <Button type="button" variant="ghost" size="sm" id="sessionSidebarRefresh" data-conversation-action="refresh" hidden>{uiText("刷新对话列表")}</Button>
          </ListFilter>
        </>} actions={<>
          <span className="session-sidebar-group-control">
            <Button type="button" variant="ghost" size="icon-sm" className="list-create-button size-[28px] rounded-[5px]"
              id="sessionToggleAllGroups" aria-controls="sessionBrowserList" aria-label={uiText("全部收起")} title={uiText("全部收起")} hidden>
              <ChevronsDownUp aria-hidden="true" /><ChevronsUpDown aria-hidden="true" />
            </Button>
          </span>
          <ListCreateButton id="newBrowserSession" data-conversation-action="new" label={uiText("新建对话")} icon={<SquarePen aria-hidden="true" />} />
        </>} />
        <div id="sessionActiveFilterLabel" className="session-active-filter-label" hidden><span id="sessionActiveFilterText" /><button type="button" data-conversation-action="clear-scope-filters" aria-label={uiText("清除范围与筛选")} title={uiText("清除范围与筛选")}><X aria-hidden="true" /></button></div>
      </div><div id="sessionBrowserError" role="alert" hidden />
      <details id="sessionCloudWarning" hidden>
        <summary>{uiText("Codex Cloud 对话未能刷新")}</summary>
        <pre /><button type="button" data-conversation-action="refresh" className="session-error-retry">{uiText("重新加载")}</button>
      </details>
      <div className="session-browser-list-scroll"><section id="sessionBrowserList" aria-label={uiText("对话结果")} /></div></aside>
      {/* biome-ignore lint/a11y/useSemanticElements: This focusable separator adjusts pane size through pointer and keyboard input. */}
      <div id="sessionBrowserResize" className="session-browser-resize" role="separator" tabIndex={0} aria-label={uiText("调整对话列表宽度")} aria-orientation="vertical" aria-controls="sessionBrowserListPane" aria-valuemin={220} aria-valuemax={520} aria-valuenow={280} />
      <section className="session-browser-detail" aria-label={uiText("对话详情")}>
        <div className="session-reading-toolbar"><div className="session-browser-mobile-back"><Button type="button" size="sm" variant="ghost" data-conversation-action="back"><ArrowLeft aria-hidden="true" />{uiText("对话列表")}</Button></div></div>
        <div className="session-reading-layout" id="sessionReadingLayout"><div className="session-reading-chat">
        <div id="sessionCreationSetupHost" className="shrink-0" hidden>
          <div id="sessionCreationSetup" className="conversation-creation-setup" hidden>
            <ConversationCreationIntro kind="ui" switchID="conversationCreationKind" uiID="conversationCreationChat" switchHidden cloudID="conversationCreationCloud" cloudHidden />
            {/* biome-ignore lint/a11y/useSemanticElements: These command groups retain the shared controller layout, rather than native fieldset form styling. */}
            <div id="sessionBrowserNewDirectoryField" className="session-browser-new-directory" hidden><span id="sessionBrowserNewDirectoryLabel">{uiText("工作目录")}</span><div id="sessionBrowserDirectoryChoices" className="creation-choices" role="group" aria-labelledby="sessionBrowserNewDirectoryLabel" /><select id="sessionBrowserNewDirectory" hidden aria-label={uiText("工作目录")} /></div>
          </div>
        </div>
        <div id="sessionBrowserEmpty" className="session-browser-empty" role="status">{uiText("选择一个对话，或新建对话开始工作。")}</div>
        <section id="sessionHistoryPanel" className="session-history-panel shadcn-scope" aria-labelledby="sessionHistoryTitle" hidden><SessionHistoryPanel /></section>
        </div>{/* biome-ignore lint/a11y/useSemanticElements: This focusable separator adjusts pane size through pointer and keyboard input. */}
        <div id="conversationFilesResize" className="reading-splitter conversation-files-resize" role="separator" tabIndex={0} aria-label={uiText("调整对话与文件区域大小")} aria-orientation="vertical" aria-controls="conversationFilesDock" aria-valuenow={320} hidden /><div id="conversationFilesDock" className="conversation-files-dock" hidden><aside id="conversationFilesPane" className="conversation-files-pane" aria-labelledby="conversationFilesTitle">
          <header className="conversation-files-heading"><h3 id="conversationFilesTitle"><Files aria-hidden="true" />{uiText("文件与改动")}</h3><div><Button type="button" size="sm" variant="ghost" id="expandConversationFiles" aria-label={uiText("全屏查看文件")} aria-pressed={false}><Maximize2 aria-hidden="true" />{uiText("全屏")}</Button><Button type="button" size="icon-sm" variant="ghost" id="closeConversationFiles" aria-label={uiText("关闭文件面板")}><X aria-hidden="true" /></Button></div></header>
          <div id="conversationFilesMount" />
        </aside></div></div>
      </section>
    </div>
  </div><dialog id="conversationFilesDialog" className="conversation-files-dialog shadcn-scope" aria-labelledby="conversationFilesTitle" /></>
}
export function ConversationList({ sessions, rows, selected, search = "", showDirectory, showContext = true, loading, filtered, error, canCreate = true, parallel = false, parallelSessions = [], parallelFull = false, now = Date.now(), onSelect, sidebarMode, canReorderProjects = false, projectAction }: { onSelect?: (id: string) => void; sessions: Session[]; rows?: ConversationTreeRow[]; selected?: string | null; search?: string; showDirectory: boolean; showContext?: boolean; loading?: boolean; filtered?: boolean; error?: boolean; canCreate?: boolean; parallel?: boolean; parallelSessions?: string[]; parallelFull?: boolean; now?: number; sidebarMode?: SidebarMode; canReorderProjects?: boolean; projectAction?: string }) {
  if (!sessions.length && !rows?.length) return <div className="session-browser-empty-list" role="status">
    {loading ? <RotateCw className="session-list-loading" aria-hidden="true" /> : error ? <CircleAlert aria-hidden="true" /> : filtered ? <Search aria-hidden="true" /> : <MessageSquare aria-hidden="true" />}
    <strong>{loading ? uiText("正在读取对话…") : error ? uiText("暂时无法读取对话") : filtered ? uiText("没有匹配的对话") : uiText("还没有对话")}</strong>
    <p>{loading ? uiText("正在同步各执行环境的记录") : error ? uiText("检查执行环境连接后重试。") : filtered ? uiText("试试其他关键词，或清除筛选条件。") : canCreate ? uiText("新建对话，从当前工作现场开始。") : uiText("当前范围暂无对话，可切换范围查看。")}</p>
    {!loading && (error || filtered || canCreate && !sidebarMode) && <Button type="button" variant="outline" size="sm"
      data-action={projectAction && error ? "project-conversations-refresh" : undefined}
      data-id={projectAction && error ? projectAction : undefined}
      data-conversation-action={projectAction && error ? undefined : error ? "refresh" : filtered ? "reset-list" : "new"}>
      {error ? uiText("重新加载") : filtered ? uiText("清除搜索与筛选") : uiText("新建对话")}
    </Button>}
  </div>
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  const week = new Date(today)
  week.setDate(week.getDate() - 6)
  const group = (s: Session) => s.pinned ? uiText("已固定") : !s.updated_at ? uiText("更早") : s.updated_at * 1000 >= +today ? uiText("今天") : s.updated_at * 1000 >= +yesterday ? uiText("昨天") : s.updated_at * 1000 >= +week ? uiText("近 7 天") : uiText("更早")
  const groups = [uiText("已固定"), uiText("今天"), uiText("昨天"), uiText("近 7 天"), uiText("更早")].map(label => ({label, items: sessions.filter(s => group(s) === label)})).filter(g => g.items.length)
  const renderSession = (s: Session, row?: Extract<ConversationTreeRow, {kind: "session"}>) => {
    const directoryContext = row?.group.showContext ?? showContext
    const rowError = sidebarMode === "recent" ? s.error : undefined
    const state = s.terminal?.attached ? "attached" : s.chat_status || "idle"
    const status = rowError ? {label: rowError, icon: CircleAlert} : ({
      starting: {label: uiText("正在连接"), icon: LoaderCircle},
      running: {label: uiText("运行中"), icon: LoaderCircle},
      waiting: {label: uiText("待确认"), icon: CircleHelp},
      stopping: {label: uiText("正在停止"), icon: LoaderCircle},
      handoff: {label: uiText("等待交接"), icon: ArrowRightLeft},
      failed: {label: uiText("本轮未完成"), icon: CircleAlert},
      interrupted: {label: uiText("已停止"), icon: CircleStop},
      unknown: {label: uiText("状态待核实"), icon: CircleHelp},
      attached: {label: uiText("已打开"), icon: CircleCheck},
    } as Record<string, {label: string; icon: LucideIcon}>)[state]
    const StatusIcon = status?.icon
    const cloud = s.provider === "codex-cloud"
    const agent = s.yolu_assistant ? "yolu-assistant" : cloud ? "codex-cloud" : s.provider === "cursor" ? "cursor" : s.provider === "agy" ? "agy" : "codex"
    const collection = row?.group.collection
    const isRecentSection = collection === "recent"
    const showProject = !collection && directoryContext && !!s.context?.project
    const showProjectDirectory = collection === "project" && !!s.cwd && conversationPathKey(s.cwd) !== conversationPathKey(row?.group.projectPath || "")
    const showPath = collection === "independent" || showProjectDirectory || !collection && showDirectory && directoryContext && !s.context?.project
    const environmentName = sidebarMode && s.environment_id === "local" ? undefined : s.environment_name
    const location = cloud ? [collection === "cloud" ? "" : "Codex Cloud", s.cloud_environment || s.cwd].filter(Boolean).join(" · ") : environmentName
    const showEnvironment = !isRecentSection && !!location && !row?.group.environmentName
    const isParallel = parallel && parallelSessions.includes(s.browser_key || s.id)
    const general = isGeneralConversationDirectory(s.cwd)
    const directory = general ? uiText("普通对话") : s.cwd.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() || s.cwd
    const branch = s.context?.branch || ""
    const differentBranch = !!branch && branch !== s.context?.mainBranch
    const showBranch = collection === "project" && differentBranch
    const showRecentCloud = isRecentSection && cloud
    const showRecentBranch = isRecentSection && !cloud && (s.context?.kind === "Worktree" || differentBranch)
    const branchMatch = search ? branch.toLowerCase().indexOf(search) : -1
    const pathMatch = search ? s.cwd.toLowerCase().indexOf(search) : -1
    const matchValue = branchMatch >= 0 ? branch : s.cwd
    const matchStart = Math.max(0, (branchMatch >= 0 ? branchMatch : pathMatch) - 8)
    const matchLabel = branchMatch >= 0 ? "分支 · {0}" : "工作目录 · {0}"
    const key = s.browser_key || s.id
    const date = s.updated_at ? new Date(s.updated_at * 1000) : null
    const dateLabel = date ? date >= today ? date.toLocaleTimeString(uiLocale(), {hour: "2-digit", minute: "2-digit", hour12: false}) : date >= yesterday ? uiText("昨天") : date.toLocaleDateString(uiLocale(), {year: date.getFullYear() !== today.getFullYear() ? "numeric" : undefined, month: "numeric", day: "numeric"}) : ""
    const timestamp = <time className="session-browser-item-time" title={date?.toLocaleString(uiLocale(), {hour12: false})} dateTime={date?.toISOString()}>{dateLabel}</time>
    return <li key={key} className={parallel ? "parallel-list-item" : undefined}><button type="button" className="session-browser-item" data-conversation-list-row={row?.key} data-conversation-session={onSelect || projectAction ? undefined : key} data-action={projectAction ? "project-conversations" : undefined} data-id={projectAction || undefined} data-session={projectAction ? s.id : undefined} data-detail-focus={projectAction ? `session:${s.id}` : undefined} onClick={onSelect ? () => onSelect(key) : undefined} data-conversation-terminal={s.terminal ? s.id : undefined} data-environment={s.environment_id} data-parallel-member={isParallel || undefined} aria-pressed={selected === key} aria-description={isParallel ? uiText("已并列") : undefined} title={[s.name || uiText("未命名对话"), isRecentSection && row?.projectName, location, !general && s.cwd, s.context?.branch, isParallel && uiText("已并列")].filter(Boolean).join("\n")}>
      <span className="session-browser-item-heading">
        {s.terminal ? <span className="sr-only">{uiText("终端")}</span> : <AgentIcon agent={agent} className="session-browser-item-agent" />}
        <span className="session-browser-item-title" title={s.name || uiText("未命名对话")}>{s.name || uiText("未命名对话")}</span>
        <span className="session-browser-item-trailing">
          {showRecentCloud && <span className="session-browser-item-badge" aria-hidden="true" title={location || "Codex Cloud"}><Cloud aria-hidden="true" /></span>}
          {showRecentBranch && <span className="session-browser-item-badge session-browser-item-badge-worktree" aria-hidden="true" title={branch || s.context?.kind}><GitBranch aria-hidden="true" /></span>}
          <span className="session-browser-item-status" data-session-indicators={s.terminal ? undefined : s.id} data-environment={s.environment_id}
            data-state={rowError ? "failed" : state} role="img" aria-label={status?.label} title={status?.label} hidden={!status}>
            {StatusIcon && <StatusIcon aria-hidden="true" />}
          </span>
          {s.unread && !status && <span className="session-browser-unread-dot" role="img" aria-label={uiText("有新消息")} title={uiText("有新消息")} />}
          {parallel ? <span className="session-browser-item-end">{timestamp}</span> : timestamp}
        </span>
      </span>
      {branchMatch >= 0 || pathMatch >= 0 ? <span className="session-browser-item-meta">
        <span className="session-browser-item-directory session-browser-item-search-match" title={uiText(matchLabel, matchValue)}>{uiText(matchLabel, (matchStart ? "…" : "") + matchValue.slice(matchStart))}</span>
        {showEnvironment && <span className="session-browser-environment" title={location}>{location}</span>}
      </span> : sidebarMode === "recent" ? <span className="session-browser-item-meta">
        {!cloud && <span className="session-browser-item-directory" title={!general && s.cwd || undefined}><MiddleTruncate text={row?.projectName || directory || uiText("未选择项目")} /></span>}
        {showEnvironment && <span className="session-browser-environment" title={location}>{location}</span>}
      </span> : !isRecentSection && (showProject || showPath || showBranch || showEnvironment) && <span className="session-browser-item-meta">
        {showBranch && <span className="session-browser-item-branch" title={branch}><GitBranch aria-hidden="true" /><MiddleTruncate text={branch} /></span>}
        {showProject && <span className="session-browser-item-project" title={`${s.cwd}${s.context?.branch ? `\n${s.context.branch}` : ""}`}>
          <span>{s.context?.project}</span>{differentBranch && <span className="session-browser-item-branch"><GitBranch aria-hidden="true" /><MiddleTruncate text={branch} /></span>}
        </span>}
        {showPath && (collection && !general
          ? <span className="session-browser-item-directory session-browser-item-location" title={s.cwd}><Folder aria-hidden="true" /><MiddleTruncate text={directory} /></span>
          : <span className={collection && general ? "session-browser-item-kind" : "session-browser-item-directory"} title={general ? undefined : s.cwd}>{general ? directory : <MiddleTruncate text={directory} />}</span>)}
        {showEnvironment && <span className="session-browser-environment" title={location}>{location}</span>}
      </span>}
      {s.error && !rowError ? <span className="table-message">{s.error}</span> : null}
    </button>{parallel ? <Button type="button" variant="ghost" size="icon-sm" className="parallel-list-add transition-none" data-conversation-parallel={key} data-conversation-terminal={s.terminal ? s.id : undefined} data-parallel-open={isParallel || undefined} disabled={s.available === false || parallelFull && !isParallel} aria-label={isParallel ? uiText("定位对话：{0}", s.name) : uiText("将对话加入并列：{0}", s.name)} title={isParallel ? `${uiText("已并列")} · ${uiText("定位到对应栏")}` : parallelFull ? uiText("已达到最大分屏数量，请先关闭其他面板") : uiText("加入右侧并列")}>
      {isParallel ? <Columns2 aria-hidden="true" /> : <SquareSplitHorizontal aria-hidden="true" />}
    </Button> : null}</li>
  }
  if (rows && sidebarMode === "recent") return <ul className="session-browser-items session-browser-items-flat">{rows.filter(row => row.kind === "session").map(row => renderSession(row.session, row))}</ul>
  if (rows) {
    const sections = new Map<string, { group: ConversationTreeRow["group"]; rows: ConversationTreeRow[] }>()
    for (const row of rows) {
      let section = sections.get(row.group.key)
      if (!section) { section = {group: row.group, rows: []}; sections.set(row.group.key, section) }
      section.rows.push(row)
    }
    const sectionList = [...sections.values()]
    return <div className="session-browser-groups session-browser-workspaces">{sectionList.map(({group, rows}) => {
      const environmentName = sidebarMode && group.environment === "local" ? undefined : group.environmentName
      const collection = !!group.collection
      const isRecentSection = group.collection === "recent"
      const sortable = group.collection === "project" && canReorderProjects
      const reorderHint = group.collection === "project" ? uiText("拖动标题排序或拖到面板新建对话；Alt 加上、下方向键排序") : ""
      const countLabel = uiText("{0} 个对话", group.total)
      const collapsedStatus = group.collapsed && !isRecentSection
        ? group.waiting ? {state: "waiting", label: uiText("有对话待确认"), icon: CircleHelp, className: "session-workspace-status"}
        : group.running ? {state: "running", label: uiText("有对话正在运行"), icon: LoaderCircle, className: "session-workspace-running"}
        : group.failed ? {state: "failed", label: uiText("有对话本轮未完成"), icon: CircleAlert, className: "session-workspace-status"}
        : group.unread ? {state: "unread", label: uiText("有未读对话")}
        : null
        : null
      const CollapsedIcon = collapsedStatus?.icon
      const description = [
        group.collapsed && group.containsSelection && group.collection === "project" && uiText("当前对话所在项目"),
        collapsedStatus?.label,
        collection && !isRecentSection && countLabel,
        reorderHint,
      ].filter(Boolean).join(" · ")
      const count = !isRecentSection && <span className={collection ? "session-workspace-count session-collection-count" : "session-workspace-count"} title={countLabel}>{group.total}</span>
      const usesDefaultFolder = group.collection === "project" && (!group.icon?.icon || group.icon.icon === "folder" || group.icon.icon === "auto")
      const sectionElement = <section className={isRecentSection ? "session-browser-group session-recent-group" : "session-browser-group"} key={group.key} data-conversation-group={group.key} data-collection={group.collection} aria-label={[group.name, environmentName].filter(Boolean).join(" · ") || undefined}>
      {rows.filter(row => row.kind === "group").map(row => <h3 className={isRecentSection ? "session-workspace-heading session-recent-heading" : collection ? "session-workspace-heading session-collection-heading" : "session-workspace-heading"} key={row.key}>
        <button type="button" data-conversation-group-toggle={group.key} data-conversation-list-row={row.key} aria-expanded={!group.collapsed}
          data-project-reorder={sortable ? "" : undefined} aria-keyshortcuts={sortable ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
          data-project-drag={group.collection === "project" && canCreate ? "" : undefined}
          data-current-conversation={group.collapsed && group.containsSelection || undefined}
          aria-description={description || undefined}
          aria-label={isRecentSection ? uiText("展开或折叠最近对话") : collection ? uiText("展开或折叠 {0} 的对话", group.name) : undefined}
          className={isRecentSection ? "session-recent-toggle" : collection ? "session-collection-toggle" : undefined}
          title={[group.name, reorderHint].filter(Boolean).join("\n")}>
          {!isRecentSection && collection && (group.collection === "cloud" || group.collection === "yolu-assistant"
            ? <AgentIcon agent={group.collection === "cloud" ? "codex-cloud" : "yolu-assistant"} className="session-collection-fallback-icon" decorative />
            : usesDefaultFolder ? <span className="shortcut-badge" data-icon="folder" data-tone="neutral" aria-hidden="true">{group.collapsed ? <Folder /> : <FolderOpen />}</span>
            : group.identity ? <ShortcutBadge name={group.iconName || group.name} identity={group.identity} appearance={group.icon} /> : <Folder className="session-collection-fallback-icon" aria-hidden="true" />)}
          <span className="session-workspace-name">{group.name}</span>
          {environmentName && <small>{environmentName}</small>}
          {!isRecentSection && (collapsedStatus || count) && <span className="session-collection-trailing">
            {collapsedStatus && (collapsedStatus.state === "unread"
              ? <span className="session-workspace-unread session-browser-unread-dot" aria-hidden="true" title={collapsedStatus.label} />
              : <span className={`${collapsedStatus.className} session-browser-item-status`} data-state={collapsedStatus.state} aria-hidden="true" title={collapsedStatus.label}>
                  {CollapsedIcon && <CollapsedIcon aria-hidden="true" />}
                </span>)}
            {count}
          </span>}
        </button>
        {collection && !isRecentSection && (group.href || group.collection !== "cloud") && <span className="session-collection-actions">
          {group.href && <Button asChild variant="ghost" size="icon-sm" className="session-collection-details transition-colors">
            <a href={group.href} data-collection-href={group.href} data-collection-environment={group.environment} data-collection-name={group.name}
              aria-label={uiText("打开项目详情：{0}", group.name)} title={uiText("打开项目详情：{0}", group.name)}><LayoutDashboard aria-hidden="true" /></a>
          </Button>}
          {group.collection !== "cloud" && <Button type="button" variant="ghost" size="icon-sm" className="session-collection-create transition-colors"
            data-action={group.href ? "project-conversation-new" : undefined}
            data-conversation-action={group.href ? undefined : "new"}
            data-conversation-standalone={group.href ? undefined : "true"}
            data-yolu-assistant={group.collection === "yolu-assistant" ? "true" : undefined}
            data-id={group.projectID} data-path={group.projectPath} data-environment={group.environment || undefined}
            disabled={!canCreate} aria-label={uiText("为 {0} 新建对话", group.name)} title={uiText("为 {0} 新建对话", group.name)}>
            <SquarePen aria-hidden="true" />
          </Button>}
        </span>}
      </h3>)}
      {rows.some(row => row.kind === "session") && <ul className="session-browser-items">{rows.filter(row => row.kind === "session").map(row => renderSession(row.session, row))}</ul>}
      {rows.filter(row => row.kind === "more").map(row => {
        const remaining = group.total - group.shown
        return <div className="session-workspace-preview" key={row.key}>
          {remaining > 0 && <button type="button" data-conversation-group-more={group.key} data-conversation-list-row={row.key}>{uiText("更多对话（{0}）", remaining)}</button>}
          {row.showLess && <button type="button" data-conversation-group-less={group.key} data-conversation-list-row={remaining ? undefined : row.key}>{remaining ? uiText("收起") : uiText("收起对话")}<ChevronUp aria-hidden="true" /></button>}
        </div>
      })}
      </section>
      if (sidebarMode === "grouped" && group.sectionLabel === "projects" && rows.some(row => row.kind === "group")) {
        return <Fragment key={group.key}>
          <div className="session-sidebar-section-label" data-sidebar-section="projects" aria-hidden="true"><span>{uiText("项目")}</span></div>
          {sectionElement}
        </Fragment>
      }
      if (sidebarMode === "grouped" && group.sectionLabel === "cloud" && rows.some(row => row.kind === "group")) {
        return <Fragment key={group.key}>
          <div className="session-sidebar-section-label" data-sidebar-section="cloud" aria-hidden="true"><span>{uiText("云环境")}</span></div>
          {sectionElement}
        </Fragment>
      }
      return sectionElement
    })}</div>
  }
  return <div className="session-browser-groups">{groups.map(g => <section className="session-browser-group" key={g.label} aria-label={g.label}>
    <h3 className="session-browser-group-heading">{g.label === uiText("已固定") && <Pin aria-hidden="true" />}{g.label}<span>{g.items.length}</span></h3>
    <ul className="session-browser-items">{g.items.map(s => renderSession(s))}</ul></section>)}</div>
}
export function ConversationScopes({ scopes, selected }: { scopes: ConversationScope[]; selected?: Pick<ConversationScope, "kind" | "id" | "cwd" | "environment"> }) {
  const renderScope = (scope: ConversationScope) => {
    const path = scope.cwd?.replace(/\\/g, "/").replace(/\/+$/, "") || ""
    const name = scope.kind === "directory" ? path.split("/").pop() || scope.cwd || scope.name : scope.name
    const parent = scope.kind === "directory" ? path.split("/").slice(0, -1).join("/") : ""
    const context = [parent, scope.environmentName].filter(Boolean).join(" · ")
    const current = scope.kind === selected?.kind && (scope.kind === "all" || scope.environment === selected.environment && scope.id === selected.id && conversationPathKey(scope.cwd || "") === conversationPathKey(selected.cwd || ""))
    return <Button key={JSON.stringify([scope.environment, scope.kind, scope.id, scope.cwd])} type="button" variant="ghost" className="session-scope-option h-auto w-full justify-start whitespace-normal px-2 py-1.5 text-left font-normal" data-conversation-scope={JSON.stringify(scope)} aria-current={current ? "true" : undefined} title={scope.cwd || scope.name}>
      <span className="session-scope-option-copy"><span className="session-scope-option-title">{name}</span>{context && <small className="session-scope-option-context">{context}</small>}</span>
    </Button>
  }
  return <>{scopes.filter(scope => scope.kind === "all").map(renderScope)}
    {[["project", uiText("项目")], ["directory", uiText("工作目录")]].map(([kind, label]) => {
      const items = scopes.filter(scope => scope.kind === kind)
      return items.length ? <section className="session-scope-group" key={kind} aria-label={label}><h3>{label}</h3>{items.map(renderScope)}</section> : null
    })}
  </>
}
