import {ProjectIcon} from "@/shared/ui/resource-icons"
import { useMemo } from "react"
import { Files, Folder, GitCompareArrows, PanelRightClose, X, Pin, PinOff, List, Maximize2, Minimize2, Columns2, FolderGit2, Ticket, ListTodo, GitBranch } from "lucide-react"
import { createAPIClient } from "@/core/api-client"
import { createRequestCache } from "@/core/request-cache"
import { FileBrowser } from "@/features/files/ui/browser"
import { uiText } from "@/shared/i18n"
import { RenderBoundary } from "@/shared/ui/feedback/render-boundary"
import { FileTypeIcon } from "@/shared/ui/file-type-icon"
import type {PageMessage, PageSnapshot} from "@/core/page-protocol"
import {resourceRegistry} from "./registry"
import {DirectResourcePage} from "./direct-resource-page"
import type {ResourceDisplayMode, RightPanelState, RightPanelTab } from "./types"

const reads = createRequestCache((path, options) => fetch(path, options))

function leafDir(cwd: string): string {
  const clean = cwd.replace(/\\/g, "/").replace(/\/+$/, "")
  return clean.split("/").pop() || clean
}

function disambiguationHint(tab: RightPanelTab): string {
  const dir = leafDir(tab.cwd) || tab.projectId || ""
  if (tab.environment && tab.environment !== "local") {
    return `${tab.environment}/${dir}`
  }
  return dir
}

export interface RightPanelProps {
  state: RightPanelState
  overlay?: boolean
  onActivateTab: (tabId: string) => void
  onCloseTab: (tabId: string) => void
  onCloseAllTabs: () => void
  onSelectFile: (tabId: string, path: string, mode: string) => void
  onSetDocked: (docked: boolean) => void
  onCollapse: () => void
  onCloseOtherTabs: (tabId: string) => void
  onTogglePinned: (tabId: string) => void
  onDisplayMode: (mode: ResourceDisplayMode) => void
  onShortcut?: (event: KeyboardEvent) => void
  onGlobalSearch?: () => void
  onPageOpen: (message: Extract<PageMessage, {type: "workhub:page-open"}>) => void
  onConversationsOpen?: (message: Extract<PageMessage, {type: "workhub:conversations-open"}>) => void
  onPageState: (tabId: string, snapshot: PageSnapshot) => void
  onFullPage: (tab: RightPanelTab) => void
}

function RightTabContent({
  tab,
  onSelectFile,
}: {
  tab: RightPanelTab
  onSelectFile: (tabId: string, path: string, mode: string) => void
}) {
  const request = useMemo(
    () =>
      createAPIClient({
        token: document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content || "",
        context: () => ({ environment: "local", revision: 0 }),
        read: reads.read,
        text: uiText,
      }),
    [],
  )

  const reference = useMemo(
    () =>
      tab.path
        ? {
            path: tab.path,
            line: tab.line,
            version: tab.version ?? 1,
            mode: tab.mode === "working" || tab.mode === "index" ? tab.mode : undefined,
          }
        : undefined,
    [tab.path, tab.line, tab.version, tab.mode],
  )

  const resourceKey = JSON.stringify([tab.id, tab.environment, tab.projectId, tab.sessionId, tab.bindingId, tab.cwd])

  return (
    <div className="right-panel-body">
      <RenderBoundary
        key={resourceKey}
      >
        <FileBrowser
          key={resourceKey}
          project={tab.projectId}
          session={tab.sessionId}
          binding={tab.bindingId}
          git={tab.git}
          path={tab.cwd}
          environment={tab.environment}
          request={request}
          idPrefix={`right-tab-${tab.id}`}
          initialMode={tab.mode || "all"}
          reference={reference}
          onSelectFile={(path, mode) => onSelectFile(tab.id, path, mode)}
        />
      </RenderBoundary>
    </div>
  )
}

export function RightPanel({
  state,
  overlay = false,
  onActivateTab,
  onCloseTab,
  onCloseAllTabs,
  onSelectFile,
  onCollapse, onSetDocked,
  onCloseOtherTabs, onTogglePinned, onDisplayMode, onPageOpen, onConversationsOpen, onPageState, onFullPage,
}: RightPanelProps) {

  const dockingAction = state.docked ? uiText("切换为抽屉") : uiText("固定在右侧")
  const titleCounts = new Map<string, number>()
  for (const tab of state.tabs) {
    titleCounts.set(tab.title, (titleCounts.get(tab.title) ?? 0) + 1)
  }

  const activeTab =
    state.tabs.find(tab => tab.id === state.activeTabId) ?? state.tabs[0] ?? null

  return (
    <aside
      className="workspace-right-panel-inner shadcn-scope"
      aria-label={uiText("资源工作区")}
      data-overlay={overlay || undefined}
    >
      <header className="right-panel-header">
        <div
          className="right-panel-tabs"
          role="tablist"
          aria-label={uiText("已打开的资源标签")}
        >
          {state.tabs.map(tab => {
            const active = activeTab?.id === tab.id
            const duplicate = (titleCounts.get(tab.title) ?? 0) > 1
            const suffix = duplicate ? disambiguationHint(tab) : ""
            const tooltip = [
              tab.title,
              tab.path || tab.cwd || tab.projectId,
              tab.path ? tab.cwd : "",
              tab.environment !== "local" ? tab.environment : "",
              tab.mode === "working"
                ? uiText("未暂存改动")
                : tab.mode === "index"
                  ? uiText("暂存区改动")
                  : "",
            ]
              .filter(Boolean)
              .join("\n")

            return (
              <div
                key={tab.id}
                className="right-panel-tab"
                data-active={active || undefined}
                data-tab-id={tab.id}
                data-resource-kind={tab.kind}
              >
                <button
                  type="button"
                  role="tab"
                  className="right-panel-tab-trigger"
                  aria-selected={active}
                  id={`resource-tab-${tab.id}`}
                  aria-controls={`resource-view-${tab.id}`}
                  tabIndex={active ? 0 : -1}
                  onKeyDown={event => {
                    const index = state.tabs.findIndex(item => item.id === tab.id)
                    const next = event.key === "Home" ? 0 : event.key === "End" ? state.tabs.length - 1 : event.key === "ArrowRight" ? (index + 1) % state.tabs.length : event.key === "ArrowLeft" ? (index + state.tabs.length - 1) % state.tabs.length : -1
                    if (next < 0) return
                    event.preventDefault()
                    onActivateTab(state.tabs[next].id)
                    document.getElementById(`resource-tab-${state.tabs[next].id}`)?.focus()
                  }}
                  title={tooltip}
                  onMouseDown={event => {
                    if (event.button === 1) {
                      event.preventDefault()
                      onCloseTab(tab.id)
                    }
                  }}
                  onClick={() => onActivateTab(tab.id)}
                >
                  <span className="right-panel-tab-icon" aria-hidden="true">
                    {(tab.kind === "issue-list" || tab.kind === "issue") ? <Ticket /> : (tab.kind === "task-list" || tab.kind === "task") ? <ListTodo /> : tab.kind === "project" && tab.projectId ? <ProjectIcon identity={"project:"+tab.projectId} environment={tab.environment} size={16}/> : tab.kind === "project-list" ? <FolderGit2 /> : tab.kind === "worktree" || tab.kind === "project-git" ? <GitBranch /> : tab.path ? (
                      <FileTypeIcon path={tab.path} />
                    ) : tab.mode === "working" || tab.mode === "index" ? (
                      <GitCompareArrows />
                    ) : (
                      <Folder />
                    )}
                  </span>
                  {tab.pinned && <Pin size={12} aria-label={uiText("已固定")} />}
                  <span className="right-panel-tab-title">{tab.title}</span>
                  {suffix && <span className="right-panel-tab-context">{suffix}</span>}
                  {(tab.mode === "working" || tab.mode === "index") && tab.path && (
                    <span className="right-panel-tab-diff-dot" aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  className="right-panel-tab-close"
                  aria-label={uiText("关闭标签页：{0}", tab.title)}
                  title={uiText("关闭标签页")}
                  onClick={event => {
                    event.stopPropagation()
                    onCloseTab(tab.id)
                  }}
                >
                  <X aria-hidden="true" />
                </button>
              </div>
            )
          })}
          {state.tabs.length === 0 && (
            <span className="right-panel-header-empty-label">
              <Files aria-hidden="true" />
              <span>{uiText("文件预览")}</span>
            </span>
          )}
        </div>
        <div className="right-panel-controls">
          <details className="resource-tab-menu" onKeyDown={event => {
            if (event.key !== "Escape") return
            event.preventDefault()
            event.currentTarget.open = false
            event.currentTarget.querySelector("summary")?.focus()
          }}>
            <summary className="right-panel-icon-button" aria-label={uiText("标签页与最近访问")} title={uiText("标签页与最近访问")}><List aria-hidden="true" /></summary>
            <div className="resource-tab-menu-body">
              {activeTab && <>
                <button type="button" onClick={() => onTogglePinned(activeTab.id)}>{activeTab.pinned ? uiText("取消固定标签页") : uiText("固定标签页")}</button>
                <button type="button" onClick={() => onCloseOtherTabs(activeTab.id)}>{uiText("关闭其他标签页")}</button>
                {resourceRegistry[activeTab.kind].view === "page" && <button type="button" onClick={() => onFullPage(activeTab)}>{uiText("在主页面打开")}</button>}
                <hr />
              </>}
              {[...state.tabs].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (b.lastAccessedAt || 0) - (a.lastAccessedAt || 0)).map(tab => <button key={tab.id} type="button" title={`${tab.title} · ${tab.environment} · ${tab.cwd}`} aria-current={tab.id === activeTab?.id ? "true" : undefined} onClick={event => {event.currentTarget.closest("details")?.removeAttribute("open"); onActivateTab(tab.id)}}>{tab.pinned && <Pin size={12} aria-hidden="true" />}{tab.title}</button>)}
            </div>
          </details>
          {state.displayMode !== "focus" && (
            <button type="button" className="right-panel-icon-button" aria-label={dockingAction}
              title={dockingAction} onClick={() => onSetDocked(!state.docked)}>
              {state.docked ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
            </button>
          )}
          <button type="button" className="right-panel-icon-button" aria-label={uiText("扩展资源工作区")} title={uiText("扩展资源工作区")} aria-pressed={state.displayMode === "expanded"} onClick={() => onDisplayMode(state.displayMode === "expanded" ? "side" : "expanded")}><Columns2 aria-hidden="true" /></button>
          <button type="button" className="right-panel-icon-button" aria-label={state.displayMode === "focus" ? uiText("退出专注模式") : uiText("专注资源工作区")} title={state.displayMode === "focus" ? uiText("退出专注模式") : uiText("专注资源工作区")} aria-pressed={state.displayMode === "focus"} onClick={() => onDisplayMode(state.displayMode === "focus" ? state.focusReturnMode || "side" : "focus")}>{state.displayMode === "focus" ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}</button>
          {state.tabs.length > 1 && (
            <button
              type="button"
              className="right-panel-icon-button"
              aria-label={uiText("关闭全部标签页")}
              title={uiText("关闭全部标签页")}
              onClick={onCloseAllTabs}
            >
              <X aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="right-panel-icon-button"
            aria-label={uiText("收起右侧面板")}
            title={uiText("收起右侧面板")}
            onClick={onCollapse}
          >
            <PanelRightClose aria-hidden="true" />
          </button>
        </div>
      </header>
      {state.tabs.map(tab => <section key={tab.id} className="resource-view" id={`resource-view-${tab.id}`} role="tabpanel" aria-labelledby={`resource-tab-${tab.id}`} hidden={tab.id !== activeTab?.id}>
        <RenderBoundary>
          {resourceRegistry[tab.kind].view === "files"
            ? <RightTabContent tab={tab} onSelectFile={onSelectFile} />
            : <DirectResourcePage tab={tab} active={state.open && tab.id === activeTab?.id} onPageOpen={onPageOpen} onConversationsOpen={onConversationsOpen} onPageState={onPageState} />}
        </RenderBoundary>
      </section>)}
      {!activeTab && (
        <div className="right-panel-empty" role="status">
          <Files aria-hidden="true" />
          <strong>{uiText("暂无打开的标签页")}</strong>
          <p>{uiText("在任意对话中点击文件链接或文件按钮，即可在此独立打开并切换多个标签页。")}</p>
        </div>
      )}
    </aside>
  )
}
