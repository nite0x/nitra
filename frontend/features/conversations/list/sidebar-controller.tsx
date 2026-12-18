import {syncProjectIcons} from "@/shared/ui/resource-icons"
import {setupResourceIcons} from "@/shared/ui/project-icon-picker"
import {renderToStaticMarkup} from "react-dom/server"
import {createAPIClient} from "@/core/api-client"
import type {PageSnapshot, ProjectDragContext} from "@/core/page-protocol"
import type {Session} from "@/entities/conversations/catalog"
import {conversationContext, projectRootBranch} from "@/entities/conversations/context"
import {conversationStatusMatches} from "@/entities/conversations/status"
import type {Project} from "@/entities/projects/model"
import {uiText} from "@/shared/i18n"
import {createResourceIcons} from "@/shared/lib/resource-icons"
import {conversationEnvironmentKey, conversationPathKey} from "@/shared/lib/workspace-identity"
import {ConversationList} from "./browser"
import {createConversationList, patchConversationList} from "./list"
import {createConversationProjectOrdering} from "./project-order"
import {createSessionRequests} from "./requests"
import {type ConversationScope, type ConversationView, createConversationState} from "./state"
import {
  type ConversationGroup,
  type RailProject,
  conversationProjectOrder,
  conversationTree,
  projectConversationStep,
} from "./tree"

export interface SidebarGroupState {
  targetTitle?: string
  target?: PageSnapshot
  sessions?: string[]
  selected?: string
  createdConversation?: boolean
  autoSelect?: boolean
  full?: boolean
  split?: boolean
  canSplit?: boolean
}

export interface ProjectRailState {
  projects: RailProject[]
  beginDrag: (event:PointerEvent, button:HTMLButtonElement, project:RailProject, peers:RailProject[]) => void
  filter: (key?:string, query?:string) => void
  move: (from:string, to:string, after:boolean) => void
}
export interface SidebarNavigationHost {
  onProjects?: (rail:ProjectRailState) => void
  onReady?: () => void
  onCollapsibleStateChange?: (canCollapseAll: boolean) => void
  onSelectConversation: (snapshot: PageSnapshot, initial?: boolean) => void
  onAddConversation: (snapshot: PageSnapshot) => void
  onOpenPage: (message: {
    snapshot: PageSnapshot
    create?: boolean
    placement?: "current" | "split"
  }) => void
  onConversationDrag: (detail: {
    phase: "start" | "move" | "end" | "cancel"
    snapshot?: PageSnapshot
    clientX?: number
    clientY?: number
  }) => void
  onProjectDrag: (detail: {
    phase: "start" | "move" | "end" | "cancel"
    project?: ProjectDragContext
    clientX?: number
    clientY?: number
  }) => void
}

export interface SidebarNavigationHandle {
  historyTarget: (environment:string, route:string, selected?:string) => {available:boolean; project?:string} | undefined
  canCreateConversation: boolean
  canCollapseAllGroups: boolean
  collapseAllGroups: () => void
  setVisible: (visible: boolean) => void
  setGroupState: (state: SidebarGroupState) => void
  setRoute: (route: string) => void
  createConversation: (placement: "current" | "split", environment?: string) => void
  recentConversations: (limit?: number) => {id: string; title: string; environment: string}[]
  refresh: (force?: boolean) => Promise<"updated" | "failed">
  refreshTerminals: (force?: boolean) => Promise<void>
  dispose: () => void
}

interface EnvironmentEntry {
  id: string
  name: string
}

interface TerminalRow {
  id: string
  name: string
  project_id?: string
  cwd?: string
  session_id?: string
  binding_id?: string
  state?: string
  attached?: boolean
  created_at?: number
}

const MODE_KEY = "workhub:conversation-list-mode:v1"
const DISPLAY_KEY = "workhub:conversation-project-display:v1"
const DISPLAY_DEFAULTS = {icons: true, counts: false}
const DRAG_THRESHOLD_PX = 6

const sessionKey = (session: Session) => session.browser_key || session.id
const scopeKey = (scope: ConversationScope) =>
  JSON.stringify(["local", scope.kind, scope.id || "", scope.cwd || "", scope.environment || ""])
const terminalKey = (id: string) => JSON.stringify(["terminal", "local", id])

function readDisplayPreference() {
  let mode: "grouped" | "recent" = "grouped"
  const display = {...DISPLAY_DEFAULTS}
  try {
    if (localStorage.getItem(MODE_KEY) === "recent") mode = "recent"
    const parsed = JSON.parse(localStorage.getItem(DISPLAY_KEY) || "null") as Record<
      string,
      unknown
    > | null
    if (parsed && typeof parsed === "object") {
      display.icons = typeof parsed.icons === "boolean" ? parsed.icons : DISPLAY_DEFAULTS.icons
      display.counts = typeof parsed.counts === "boolean" ? parsed.counts : DISPLAY_DEFAULTS.counts
    }
  } catch {
    /* Keep defaults when storage is unavailable. */
  }
  return {mode, display}
}

export function mountSidebarNavigation(
  container: HTMLElement,
  host: SidebarNavigationHost,
): SidebarNavigationHandle {
  const readOnly =
    document.querySelector<HTMLMetaElement>('meta[name="session-mode"]')?.content === "read-only"
  const token = document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content || ""
  const request = createAPIClient({
    token,
    context: () => ({environment: "local", revision: 0}),
    read: (path, options) => fetch(path, options),
    text: uiText,
  })

  const state = createConversationState({
    storage: () => localStorage,
    scopeKey,
    sessionKey,
  })
  const sessionRequests = createSessionRequests()
  ;(window as unknown as {WorkHubConversations?: typeof state}).WorkHubConversations = state

  const root = document.createElement("div")
  root.className = "workspace-sidebar-nav shadcn-scope"
  const listPane = document.createElement("div")
  listPane.id = "sessionBrowserListPane"
  listPane.className = "session-browser-list"
  const listScroll = document.createElement("div")
  listScroll.className = "session-browser-list-scroll"
  const listEl = document.createElement("section")
  listEl.id = "sessionBrowserList"
  listEl.setAttribute("aria-label", uiText("对话结果"))
  listEl.setAttribute("aria-busy", "true")
  const orderStatus = document.createElement("span")
  orderStatus.id = "sessionProjectOrderStatus"
  orderStatus.className = "sr-only"
  orderStatus.setAttribute("role", "status")
  orderStatus.setAttribute("aria-live", "polite")
  listScroll.append(listEl)
  listPane.append(listScroll, orderStatus)
  root.append(listPane)
  container.append(root)

  let disposed = false
  let visible = true
  let environments: EnvironmentEntry[] = [{id: "local", name: uiText("本机")}]
  let terminals: TerminalRow[] = []
  let terminalLoad: Promise<void> | null = null
  let terminalsCheckedAt = 0
  let {mode: listMode, display: projectDisplay} = readDisplayPreference()
  let parallelSessions: string[] = []
  let parallelFull = false
  let parallelSelected = ""
  let pendingSidebarSelection = ""
  let groupSignature = ""
  let canSplit = false
  let autoSelect = false
  let projectGroupOrder: string[] = []
  let projectGroups: ConversationGroup[] = []
  let canCollapseAll = false
  let lastRenderKey = ""
  let scrollFrame = 0
  let pollTimer: ReturnType<typeof setInterval> | undefined

  const readMemory = new Map<string, {time: number; run: string}>()
  const environmentName = (id = "local") =>
    environments.find((entry) => entry.id === id)?.name || (id === "local" ? uiText("本机") : id)
  const environmentList = () => [
    ...new Map(
      [{id: "local", name: environmentName("local")}, ...environments].map((entry) => [
        entry.id,
        entry,
      ]),
    ).values(),
  ]
  const overviewFor = (env: string): {projects: Project[]} => state.overview(env) || {projects: []}
  const taggedSession = (session: Session, env: string): Session => ({
    ...session,
    environment_id: env,
    environment_name: environmentName(env),
    browser_key: conversationEnvironmentKey(env, session.id),
  })
  const listedSessions = (result: {sessions?: Record<string, unknown>[]}, env: string): Session[] =>
    (Array.isArray(result.sessions) ? (result.sessions as unknown as Session[]) : []).map((item) =>
      taggedSession(item, env),
    )

  function readKey(sessionId: string, env = "local") {
    return `workhub:session-read:${JSON.stringify([env, sessionId])}`
  }
  function saveReadProgress(session: Session) {
    const key = readKey(session.id, session.environment_id || "local")
    const previous = readMemory.get(key)
    const updated = session.updated_at || 0
    const run = session.completed_run || ""
    if (previous && previous.time >= updated && previous.run === run) return previous
    const saved = {time: Math.max(Date.now() / 1000, updated), run}
    readMemory.set(key, saved)
    try {
      localStorage.setItem(key, JSON.stringify(saved))
    } catch {
      /* Keep an in-memory fallback. */
    }
    return saved
  }
  function sessionReadProgress(session: Session) {
    const key = readKey(session.id, session.environment_id || "local")
    const cached = readMemory.get(key)
    if (cached) return cached
    try {
      const saved = JSON.parse(localStorage.getItem(key) || "null") as {
        time?: number
        run?: string
      } | null
      if (saved && Number.isFinite(saved.time)) {
        const entry = {time: saved.time as number, run: saved.run || ""}
        readMemory.set(key, entry)
        return entry
      }
    } catch {
      /* Keep fallback when storage is unavailable. */
    }
    return saveReadProgress(session)
  }
  function sessionWithUnread(session: Session): Session {
    const seen = sessionReadProgress(session)
    const key = sessionKey(session)
    const isSelected = !!parallelSelected && key === parallelSelected
    return {
      ...session,
      unread:
        !isSelected &&
        ((session.updated_at || 0) > seen.time ||
          (!!session.completed_run && session.completed_run !== seen.run)),
    }
  }

  function applyDisplayAttributes() {
    listEl.toggleAttribute("data-hide-project-icons", !projectDisplay.icons)
    listEl.toggleAttribute("data-hide-project-counts", !projectDisplay.counts)
  }
  applyDisplayAttributes()

  const disposePicker=setupResourceIcons(document.body,true)
  const resourceIcons = createResourceIcons({
    request: (path, options) => request(path, options),
    changed: () => {},
    failed: () => {},
  })
  const resourceAppearance = (env: string, id: string, cwd?: string) => {
    const icons = resourceIcons.icons(env)
    return icons[id] || (cwd ? icons[`directory:${conversationPathKey(cwd)}`] : undefined)
  }

  const initialScope: ConversationScope = {kind: "all", name: uiText("全部对话")}
  const view: ConversationView = state.viewFor("local", initialScope)
  state.current = view
  state.mode = "page"

  const rememberView = () => {
    if (projectFilter) return
    state.remember(view, listEl.scrollTop, true, "local")
  }

  const listEngine = createConversationList({
    list: listEl,
    sessionKey,
    render: () => renderList(),
    remember: rememberView,
  })

  const initialOrder =
    document.querySelector<HTMLMetaElement>('meta[name="conversation-project-order"]')?.content || ""
  const projectOrdering = createConversationProjectOrdering({
    list: listEl,
    status: orderStatus,
    initialOrder: initialOrder !== "__CONVERSATION_PROJECT_ORDER__" ? initialOrder : "",
    groups: () => ({order: projectGroupOrder, visible: projectGroups}),
    refresh(focusKey) {
      renderList()
      if (!focusKey) return
      const index = view.listRows?.findIndex(
        (row) => row.kind === "group" && row.group.key === focusKey,
      )
      if (index !== undefined && index >= 0) listEngine.focus(view, index)
    },
    save: (order) =>
      request("/api/settings/conversation-project-order", {
        method: "PUT",
        environment: "local",
        body: JSON.stringify({order}),
      }),
    saveFailed: () => {},
  })

  function terminalSnapshot(row: TerminalRow): PageSnapshot {
    return {
      route: "/terminals",
      environment: "local",
      title: row.name,
      terminal: {
        id: row.id,
        projectID: row.project_id,
        cwd: row.cwd,
        sessionID: row.session_id,
        bindingID: row.binding_id,
      },
    }
  }

  function terminalItems(): Session[] {
    return terminals
      .filter((row) => row.state === "running")
      .map((row) => ({
        id: row.id,
        browser_key: terminalKey(row.id),
        environment_id: "local",
        environment_name: environmentName("local"),
        name: row.name,
        cwd: row.cwd || "",
        updated_at: row.created_at || 0,
        terminal: {
          projectID: row.project_id,
          cwd: row.cwd,
          sessionID: row.session_id,
          bindingID: row.binding_id,
          attached: !!row.attached,
        },
      }))
  }

  function sessionSnapshot(session: Session): PageSnapshot {
    const env = session.environment_id || "local"
    const context = conversationContext(
      session.cwd,
      overviewFor(env),
      session.primary_project_id,
    )
    return {
      route: "/sessions",
      environment: env,
      title: session.name || uiText("对话"),
      conversation: {
        scope: {kind: "all"},
        selected: sessionKey(session),
        session: {
          id: session.id,
          name: session.name,
          cwd: session.cwd,
          source: session.source,
          provider: session.provider,
          yolu_assistant: session.yolu_assistant,
          primary_project_id: session.primary_project_id || context?.projectID,
          archived: session.archived,
          available: session.available,
        },
        pane: "detail",
      },
    }
  }

  function selectInitialConversation() {
    if (!autoSelect || !view.listItems?.length || !visible) return
    const first = view.listItems.find((item) => !item.terminal)
    if (!first) return
    autoSelect = false
    host.onSelectConversation(sessionSnapshot(first), true)
  }

  let projectFilter: {key:string; query:string; collapsed:string[]} | undefined
  let savedWindow: Pick<ConversationView, "loadedCount" | "windowStart" | "listHeights" | "locateSelection"> | undefined
  function filterProject(key?:string, query = "") {
    if (disposed || (!key && !projectFilter)) return
    if (key) {
      savedWindow ??= {loadedCount:view.loadedCount, windowStart:view.windowStart, listHeights:view.listHeights, locateSelection:view.locateSelection}
      projectFilter = {key,query:query.trim().toLowerCase(),collapsed:[]}
      listEngine.reset(view)
    } else {
      projectFilter = undefined
      Object.assign(view,savedWindow)
      savedWindow = undefined
    }
    renderList()
  }

  function renderList() {
    if (disposed) return
    const items = [...view.sessions, ...terminalItems()]
    const initialLoading = !items.length && (view.loading || view.agyListing || (!view.checkedAt && !view.error))
    const recent = !projectFilter && listMode === "recent"
    const annotatedItems = items.map((session) => {
      const env = session.environment_id || "local"
      const overview = overviewFor(env)
      const context = conversationContext(
        session.cwd,
        session.provider === "codex-cloud" ? undefined : overview,
        session.primary_project_id,
      )
      return {...(session.terminal ? session : sessionWithUnread(session)), context}
    })
    const sessions = annotatedItems
      .filter((item) => conversationStatusMatches(item, "all"))
      .sort(
        (a, b) =>
          (recent ? 0 : Number(!!b.pinned) - Number(!!a.pinned)) ||
          (b.updated_at || 0) - (a.updated_at || 0),
      )
    const selected = parallelSelected || null
    const projectDirectories = environmentList().flatMap((entry) =>
      overviewFor(entry.id).projects.map((project) => ({
        cwd: project.path,
        key: conversationEnvironmentKey(entry.id, conversationPathKey(project.path)),
        environment: entry.id,
        environmentName: environmentName(entry.id),
        name: project.name,
        projectID: project.id,
        projectName: project.name,
        projectRoot: true,
        rootBranch: projectRootBranch(project),
        appearance: resourceAppearance(entry.id, `project:${project.id}`, project.path),
      })),
    )
    projectGroupOrder = conversationProjectOrder(projectDirectories, projectOrdering.order)
    view.listItems = sessions
    const projects: RailProject[] = []
    view.listRows = conversationTree(sessions, {
      recent,
      projects,
      navigator: {directories: projectDirectories, projectOrder: projectGroupOrder},
      selected,
      selectedSession: selected
        ? annotatedItems.find((item) => sessionKey(item) === selected)
        : undefined,
      parallelSessions,
      reveal: view.locateSelection || undefined,
      limits: view.groupLimits,
      collapsed: projectFilter ? projectFilter.collapsed : view.collapsedGroups,
      filtered: !!projectFilter,
    })
    if (projectFilter) {
      const {key,query} = projectFilter
      view.listRows = view.listRows.filter(row => (key === "*" || row.group.key === key) && (row.kind !== "session" || !query ||
        [row.group.name,row.session.name,row.session.cwd,row.session.context?.branch].some(value => value?.toLowerCase().includes(query))))
    }
    host.onProjects?.({
      projects, filter:filterProject,
      beginDrag:(event,button,project,peers) => {
        const container = button.parentElement
        if (container) projectOrdering.beginDrag(event,button,project.group,!readOnly,{container,groups:peers.map(item => item.group)})
      },
      move:(from,to,after) => projectOrdering.move(from,to,after,false,projects.filter(p => p.group.collection === "project").map(p => p.group)),
    })
    if (view.locateSelection) {
      const opened = new Set(
        view.listRows
          .filter((row) => row.kind === "group" && !row.group.collapsed)
          .map((row) => row.group.key),
      )
      view.collapsedGroups = view.collapsedGroups.filter((key) => !opened.has(key))
    }
    const groups = projectFilter || listMode === "grouped" ? view.listRows.filter((row) => row.kind === "group") : []
    projectGroups = groups
      .filter((row) => row.group.collection === "project")
      .map((row) => row.group)
    const nextCanCollapseAll = groups.some((row) => !row.group.collapsed)
    if (nextCanCollapseAll !== canCollapseAll) {
      canCollapseAll = nextCanCollapseAll
      host.onCollapsibleStateChange?.(canCollapseAll)
    }
    const {loaded, start, end, before, after, scrollTarget} = listEngine.range(view)
    const showContext = new Set(items.map((item) => conversationPathKey(item.cwd))).size > 1
    listEl.setAttribute("aria-busy", String(initialLoading || view.loading))
    const rows = view.listRows.slice(start, end)
    const listProps = {
      sessions: rows.filter((row) => row.kind === "session").map((row) => row.session),
      rows,
      sidebarMode: projectFilter ? "grouped" as const : listMode,
      canReorderProjects: projectGroups.length > 1,
      parallel: true,
      parallelSessions,
      parallelFull,
      selected,
      search: projectFilter?.query || "",
      showDirectory: showContext,
      showContext,
      loading: initialLoading,
      filtered: false,
      error: false,
      canCreate: !readOnly,
    }
    const emptyError = !!view.error && !items.length && !view.loading
    const renderKey = JSON.stringify([
      new Date().toDateString(),
      emptyError,
      listProps,
      before,
      after,
      loaded,
      sessions.length,
    ])
    if (lastRenderKey !== renderKey) {
      const spacer = (height: number, side: "before" | "after") =>
        height
          ? `<div class="session-list-spacer" data-list-spacer="${side}" aria-hidden="true"></div>`
          : ""
      const more =
        loaded < view.listRows.length
          ? `<p class="session-list-more" role="status">${uiText("向下滚动加载更多")}</p>`
          : ""
      const markup =
        emptyError && !rows.length
          ? ""
          : spacer(before, "before") +
            renderToStaticMarkup(<ConversationList {...listProps} />) +
            spacer(after, "after") +
            more
      if (listEl.innerHTML !== markup) {
        const top = listEl.scrollTop
        const listTop = listEl.getBoundingClientRect().top
        const anchor = Array.from(
          listEl.querySelectorAll<HTMLElement>("[data-conversation-list-row]"),
        ).find((el) => {
          const rect = el.getBoundingClientRect()
          return rect.bottom > listTop && rect.top < listTop + listEl.clientHeight
        })
        const anchorKey = anchor?.dataset.conversationListRow
        const anchorTop = anchor?.getBoundingClientRect().top || 0
        const focusedKey = listEl.contains(document.activeElement)
          ? (document.activeElement as HTMLElement | null)?.dataset.conversationListRow
          : null
        patchConversationList(listEl, markup)
        syncProjectIcons(listEl)
        for (const el of listEl.querySelectorAll<HTMLElement>("[data-list-spacer]")) {
          el.style.height = `${el.dataset.listSpacer === "before" ? before : after}px`
        }
        listEl.scrollTop = top
        const newAnchor = anchorKey
          ? Array.from(listEl.querySelectorAll<HTMLElement>("[data-conversation-list-row]")).find(
              (el) => el.dataset.conversationListRow === anchorKey,
            )
          : undefined
        if (newAnchor) listEl.scrollTop += newAnchor.getBoundingClientRect().top - anchorTop
        for (const row of listEl.querySelectorAll<HTMLElement>("[data-conversation-list-row]")) {
          const item = row.closest<HTMLElement>("li, .session-workspace-heading, .session-workspace-preview") || row
          const height = item.getBoundingClientRect().height || 0
          if (height && row.dataset.conversationListRow) {
            view.listHeights?.set(
              row.dataset.conversationListRow,
              height + (row.hasAttribute("data-conversation-session") ? 2 : 0),
            )
          }
        }
        if (focusedKey) {
          Array.from(listEl.querySelectorAll<HTMLElement>("[data-conversation-list-row]"))
            .find((el) => el.dataset.conversationListRow === focusedKey)
            ?.focus({preventScroll: true})
        }
      }
      lastRenderKey = renderKey
    }
    listEl.dataset.loadedCount = String(loaded)
    listEl.dataset.windowStart = String(start)
    listEl.dataset.windowEnd = String(end)
    listEl.dataset.totalCount = String(sessions.length)
    if (scrollTarget) {
      Array.from(listEl.querySelectorAll<HTMLElement>("[data-conversation-session]"))
        .find((el) => el.dataset.conversationSession === scrollTarget)
        ?.scrollIntoView({block: "nearest"})
    }
    if (loaded < view.listRows.length && listEl.clientHeight && listEl.scrollHeight <= listEl.clientHeight) {
      scheduleScrollSync()
    }
    selectInitialConversation()
  }

  function scheduleScrollSync() {
    if (scrollFrame || disposed) return
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0
      if (!disposed && visible) listEngine.sync(view)
    })
  }

  async function refreshTerminals(force = false) {
    if (readOnly || disposed) return
    if (terminalLoad) return terminalLoad
    if (!force && Date.now() - terminalsCheckedAt < 5000) return
    terminalsCheckedAt = Date.now()
    terminalLoad = request<TerminalRow[]>("/api/terminals", {environment: "local"})
      .then((rows) => {
        terminals = Array.isArray(rows) ? rows : []
        if (!disposed) renderList()
      })
      .catch(() => {})
      .finally(() => {
        terminalLoad = null
      })
    return terminalLoad
  }

  async function loadEnvironments() {
    try {
      const data = await request<{environments?: EnvironmentEntry[]}>("/api/environments", {
        environment: "local",
      })
      if (disposed || !Array.isArray(data?.environments)) return
      environments = data.environments.map((entry) =>
        entry.id === "local" ? {...entry, name: uiText("本机")} : entry,
      )
    } catch {
      /* Keep local environment fallback. */
    }
  }

  async function refresh(force = false): Promise<"updated" | "failed"> {
    if (disposed) return "updated"
    await loadEnvironments()
    if (disposed) return "updated"
    void refreshTerminals(force)
    const candidates = environmentList()
    for (const entry of candidates) void resourceIcons.load(entry.id).catch(() => {})
    if (view.loading || (!force && Date.now() - view.checkedAt < 10000)) return "updated"
    const requestKey = JSON.stringify([view.scope, "", false, ""])
    const query = state.beginQuery(
      view,
      requestKey,
      candidates.map((entry) => entry.id),
      () => "local",
    )
    renderList()
    const current = query.current
    view.agyListing = false
    const publish = () => {
      if (!query.publish() || disposed) return
      renderList()
    }
    await Promise.allSettled(
      candidates.map(async ({id: env}) => {
        const loadOverview = async (retries: number) => {
          if (!current() || disposed) return
          const data = await request<{projects?: Project[]}>("/api/state", {environment: env})
          if (!current() || disposed) return
          const projects = Array.isArray(data?.projects) ? data.projects : []
          void resourceIcons.initialize(env, projects).catch(() => {})
          state.rememberOverview(env, {projects})
          renderList()
          // The first snapshot can arrive before Git has discovered the root worktree.
          if (retries && projects.some(project => project.refreshing && !project.worktrees.length)) {
            setTimeout(() => void loadOverview(retries - 1).catch(() => {}), 1000)
          }
        }
        void loadOverview(3).catch(() => {})
        if (query.needsCached(env)) {
          void sessionRequests
            .load((path, opts) => request(path, opts), env, "cached=1")
            .then((result) => {
              if (query.receiveCached(env, listedSessions(result, env))) publish()
            })
            .catch(() => {})
        }
        try {
          const result = await sessionRequests.load(
            (path, opts) => request(path, opts),
            env,
            "",
            force,
          )
          if (!current() || disposed) return
          const sessions = listedSessions(result, env)
          const error = result.error ? `${environmentName(env)}：${result.error}` : undefined
          if (result.discovery_pending === "agy") view.agyListing = true
          query.receive(env, sessions, error, result.error_provider)
        } catch (cause) {
          if (!current() || disposed) return
          const message = cause instanceof Error ? cause.message : String(cause)
          query.failed(env, `${environmentName(env)}：${message}`)
        }
        query.settled(env)
        publish()
      }),
    )
    if (!current() || disposed) return "updated"
    view.loading = false
    publish()
    return view.error && !view.sessions.length ? "failed" : "updated"
  }

  function revealGroup(element: Element) {
    const key = element.closest<HTMLElement>("[data-conversation-group]")?.dataset.conversationGroup
    if (!key || !view.collapsedGroups.includes(key)) return
    view.collapsedGroups = view.collapsedGroups.filter((item) => item !== key)
    renderList()
    rememberView()
  }

  function destinationFor(target: Element): PageSnapshot | null {
    const terminalButton = target.closest<HTMLElement>("[data-conversation-terminal]")
    if (terminalButton) {
      const row = terminals.find((item) => item.id === terminalButton.dataset.conversationTerminal)
      return row ? terminalSnapshot(row) : null
    }
    const sessionButton = target.closest<HTMLElement>("[data-conversation-session]")
    if (sessionButton) {
      const key = sessionButton.dataset.conversationSession
      const session = view.sessions.find((item) => sessionKey(item) === key)
      if (session) return sessionSnapshot(session)
    }
    const collection = target.closest<HTMLElement>("[data-collection-href]")
    if (collection?.dataset.collectionHref) {
      return {
        route: collection.dataset.collectionHref.slice(1),
        environment: collection.dataset.collectionEnvironment || "local",
        title: collection.dataset.collectionName || uiText("项目"),
      }
    }
    return null
  }

  let suppressNextClick = false
  let activeDrag: {cleanup: () => void; started: boolean} | null = null
  function cancelRowDrag() {
    if (!activeDrag) return
    const current = activeDrag
    activeDrag = null
    current.cleanup()
    if (current.started) host.onConversationDrag({phase: "cancel"})
  }

  const onPointerDown = (event: PointerEvent) => {
    if (disposed || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey) return
    const target = event.target instanceof Element ? event.target : null
    if (!target || target.closest("[data-conversation-group-toggle], [data-conversation-action]")) return
    const row = target.closest<HTMLElement>("[data-conversation-session], [data-conversation-terminal]")
    if (!row || (row as HTMLButtonElement).disabled) return
    const saved = destinationFor(row)
    if (!saved || !(saved.conversation?.selected || saved.terminal?.id)) return
    cancelRowDrag()
    const pointerId = event.pointerId
    const startX = event.clientX
    const startY = event.clientY
    let started = false
    const cleanup = () => {
      if (row.hasPointerCapture?.(pointerId)) {
        try {
          row.releasePointerCapture(pointerId)
        } catch {
          /* Ignore capture release failure. */
        }
      }
      document.removeEventListener("pointermove", onMove, true)
      document.removeEventListener("pointerup", onUp, true)
      document.removeEventListener("pointercancel", onCancel, true)
      document.removeEventListener("keydown", onKeyDown, true)
      window.removeEventListener("blur", onCancel)
      row.removeAttribute("data-dragging-row")
    }
    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      if (!started) {
        if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < DRAG_THRESHOLD_PX) return
        started = true
        if (activeDrag) activeDrag.started = true
        row.setAttribute("data-dragging-row", "")
        try {
          row.setPointerCapture?.(pointerId)
        } catch {
          /* Ignore capture failure. */
        }
        host.onConversationDrag({
          phase: "start",
          snapshot: saved,
          clientX: moveEvent.clientX,
          clientY: moveEvent.clientY,
        })
        return
      }
      host.onConversationDrag({
        phase: "move",
        clientX: moveEvent.clientX,
        clientY: moveEvent.clientY,
      })
    }
    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return
      const wasStarted = started
      activeDrag = null
      cleanup()
      if (wasStarted) {
        suppressNextClick = true
        setTimeout(() => {
          suppressNextClick = false
        }, 120)
        host.onConversationDrag({
          phase: "end",
          clientX: upEvent.clientX,
          clientY: upEvent.clientY,
        })
      }
    }
    const onCancel = () => {
      const wasStarted = started
      activeDrag = null
      cleanup()
      if (wasStarted) {
        suppressNextClick = true
        setTimeout(() => {
          suppressNextClick = false
        }, 120)
        host.onConversationDrag({phase: "cancel"})
      }
    }
    const onKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== "Escape") return
      keyEvent.preventDefault()
      keyEvent.stopPropagation()
      onCancel()
    }
    activeDrag = {cleanup, started: false}
    document.addEventListener("pointermove", onMove, true)
    document.addEventListener("pointerup", onUp, true)
    document.addEventListener("pointercancel", onCancel, true)
    document.addEventListener("keydown", onKeyDown, true)
    window.addEventListener("blur", onCancel)
  }

  const onClick = (event: MouseEvent) => {
    if (suppressNextClick) {
      suppressNextClick = false
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (event.button !== 0) return
    const target = event.target instanceof Element ? event.target : null
    if (!target) return

    const groupControl = target.closest<HTMLElement>(
      "[data-conversation-group-toggle], [data-conversation-group-more], [data-conversation-group-less]",
    )
    if (groupControl) {
      const {conversationGroupToggle: toggle, conversationGroupMore: more, conversationGroupLess: less} =
        groupControl.dataset
      const key = toggle || more || less
      if (!key) return
      if (projectFilter && toggle) {
        const collapsed = projectFilter.collapsed
        projectFilter.collapsed = collapsed.includes(key) ? collapsed.filter(id => id !== key) : [...collapsed,key]
        renderList()
        return
      }
      const previous = view.listRows || []
      view.locateSelection = null
      if (toggle) {
        if (event.altKey) {
          const allGroupKeys = previous
            .filter((row) => row.kind === "group")
            .map((row) => row.group.key)
          const hasExpanded = previous.some((row) => row.kind === "group" && !row.group.collapsed)
          if (hasExpanded) {
            view.collapsedGroups = [...new Set([...view.collapsedGroups, ...allGroupKeys])]
            for (const groupKey of allGroupKeys) delete view.groupLimits[groupKey]
          } else {
            view.collapsedGroups = view.collapsedGroups.filter((item) => !allGroupKeys.includes(item))
          }
        } else if (view.collapsedGroups.includes(key)) {
          view.collapsedGroups = view.collapsedGroups.filter((item) => item !== key)
        } else {
          view.collapsedGroups = [...view.collapsedGroups, key]
          delete view.groupLimits[key]
        }
      } else if (less) {
        delete view.groupLimits[key]
      } else {
        const preview = previous.find((row) => row.key === groupControl.dataset.conversationListRow)
        if (!preview) return
        view.groupLimits[key] = preview.group.shown + projectConversationStep
        if (previous.indexOf(preview) + projectConversationStep >= view.loadedCount) {
          view.loadedCount += listEngine.batchSize
        }
      }
      renderList()
      const groupIndex = (view.listRows || []).findIndex(
        (row) => row.kind === "group" && row.group.key === key,
      )
      const previousKeys = more ? new Set(previous.map((row) => row.key)) : null
      const firstNewRow = previousKeys
        ? (view.listRows || []).findIndex(
            (row) => row.kind === "session" && row.group.key === key && !previousKeys.has(row.key),
          )
        : -1
      const smooth = !!less && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
      const targetIndex = firstNewRow >= 0 ? firstNewRow : groupIndex
      if (targetIndex >= 0) listEngine.focus(view, targetIndex, smooth ? "smooth" : "auto")
      rememberView()
      return
    }

    const projectCreate = target.closest<HTMLButtonElement>('[data-action="project-conversation-new"]')
    const create = projectCreate || target.closest<HTMLButtonElement>('[data-conversation-action="new"]')
    if (create && !create.disabled && !readOnly) {
      event.preventDefault()
      event.stopPropagation()
      revealGroup(create)
      const env = projectCreate?.dataset.environment || "local"
      const projectId = projectCreate?.dataset.id
      const cwd = projectCreate?.dataset.path
      host.onOpenPage({
        create: true,
        placement: "current",
        snapshot: {
          route: "/sessions",
          environment: env,
          title: uiText("新建对话"),
          terminal: projectId ? {projectID: projectId, cwd} : undefined,
          conversation: {
            scope: projectId ? {kind: "project", id: projectId, environment: env} : {kind: "all"},
            creationDirectory: cwd ? conversationEnvironmentKey(env, conversationPathKey(cwd)) : "",
            selected: null,
            creating: true,
            pane: "detail",
          },
        },
      })
      return
    }

    const terminalButton = target.closest<HTMLElement>("[data-conversation-terminal]")
    if (terminalButton) {
      const saved = destinationFor(terminalButton)
      if (saved) {
        event.preventDefault()
        host.onOpenPage({
          snapshot: saved,
          placement: event.metaKey || event.ctrlKey ? "split" : undefined,
        })
      }
      return
    }

    const sessionButton = target.closest<HTMLElement>("[data-conversation-session]")
    if (sessionButton) {
      const saved = destinationFor(sessionButton)
      if (saved) {
        event.preventDefault()
        pendingSidebarSelection = sessionButton.dataset.conversationSession || ""
        view.locateSelection = null
        if (event.metaKey || event.ctrlKey) host.onAddConversation(saved)
        else host.onSelectConversation(saved, false)
      }
      return
    }

    const collection = target.closest<HTMLElement>("[data-collection-href]")
    if (collection && !(event.metaKey || event.ctrlKey)) {
      const saved = destinationFor(collection)
      if (saved) {
        event.preventDefault()
        host.onOpenPage({snapshot: saved})
      }
    }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (
      !["ArrowDown", "ArrowUp", "Home", "End", "PageUp", "PageDown"].includes(event.key) ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    ) {
      return
    }
    const target = event.target instanceof Element ? event.target : null
    if (!target) return
    const grouped = !!projectFilter || listMode === "grouped"
    const item = target.closest<HTMLElement>(
      grouped
        ? "[data-conversation-session], [data-conversation-group-toggle], [data-conversation-group-more], [data-conversation-group-less]"
        : "[data-conversation-session]",
    )
    if (!item) return
    const positions =
      view.listRows?.flatMap((row, index) => (grouped || row.kind === "session" ? [index] : [])) || []
    if (!positions.length) return
    const key =
      item.dataset.conversationListRow ||
      (item.previousElementSibling as HTMLElement | null)?.dataset.conversationListRow
    const index = positions.findIndex((position) => view.listRows?.[position]?.key === key)
    const lastLoaded = positions.filter((position) => position < view.loadedCount).length - 1
    const delta: Record<string, number> = {
      ArrowDown: 1,
      ArrowUp: -1,
      PageDown: listEngine.batchSize,
      PageUp: -listEngine.batchSize,
    }
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? lastLoaded
          : index + (delta[event.key] || 0)
    const targetIndex = positions[Math.max(0, Math.min(next, positions.length - 1))]
    if (targetIndex !== undefined) listEngine.focus(view, targetIndex)
    event.preventDefault()
  }

  const onProjectDragEvent = (event: Event) => {
    const detail = (event as CustomEvent).detail as {
      phase: "start" | "move" | "end" | "cancel"
      project?: ProjectDragContext
      clientX?: number
      clientY?: number
    }
    if (!disposed && detail) host.onProjectDrag(detail)
  }

  const onStorage = (event: StorageEvent) => {
    if (event.key === MODE_KEY || event.key === DISPLAY_KEY || event.key === null) {
      const next = readDisplayPreference()
      const modeChanged = next.mode !== listMode
      listMode = next.mode
      projectDisplay = next.display
      applyDisplayAttributes()
      if (modeChanged) listEngine.reset(view)
      renderList()
    }
    if (event.key?.startsWith("workhub:session-read:")) {
      readMemory.delete(event.key)
      renderList()
    }
    if (event.key?.startsWith("workhub:resource-icons-updated:")) {
      void resourceIcons.reload(event.key.slice("workhub:resource-icons-updated:".length)).catch(() => {})
    }
  }

  const onSidebarDisplay = (event: Event) => {
    const detail = (event as CustomEvent).detail as
      | {mode?: string; projectDisplay?: Partial<typeof DISPLAY_DEFAULTS>}
      | undefined
    if (!detail) return
    let reset = false
    if ("mode" in detail) {
      const nextMode: "grouped" | "recent" = detail.mode === "recent" ? "recent" : "grouped"
      if (nextMode !== listMode) {
        listMode = nextMode
        reset = true
      }
    }
    if (detail.projectDisplay) {
      const nextDisplay = {
        icons:
          typeof detail.projectDisplay.icons === "boolean"
            ? detail.projectDisplay.icons
            : DISPLAY_DEFAULTS.icons,
        counts:
          typeof detail.projectDisplay.counts === "boolean"
            ? detail.projectDisplay.counts
            : DISPLAY_DEFAULTS.counts,
      }
      projectDisplay = nextDisplay
      applyDisplayAttributes()
    }
    if (reset) listEngine.reset(view)
    renderList()
  }

  const onResourceIconSave = async (event: Event) => {
    const detail = (event as CustomEvent).detail as {
      environment: string
      key: string
      value: unknown
      resolve: () => void
      reject: (error: unknown) => void
    }
    if (!detail) return
    try {
      await resourceIcons.save(
        detail.environment,
        detail.key,
        detail.value as Parameters<typeof resourceIcons.save>[2],
      )
      detail.resolve()
    } catch (cause) {
      detail.reject(cause)
    }
  }

  const onVisibilityChange = () => {
    if (!document.hidden && (visible || host.onProjects) && !disposed) void refresh(false)
  }

  listEl.addEventListener("scroll", scheduleScrollSync, {passive: true})
  listEl.addEventListener("pointerdown", onPointerDown, true)
  listEl.addEventListener("click", onClick)
  listEl.addEventListener("keydown", onKeyDown, true)
  window.addEventListener("workhub:project-drag", onProjectDragEvent)
  window.addEventListener("storage", onStorage)
  window.addEventListener("workhub:sidebar-display", onSidebarDisplay)
  const refreshIcons=()=>{lastRenderKey="";renderList()}
  window.addEventListener("nitra:project-icons",refreshIcons)
  window.addEventListener("workhub:resource-icon-save", onResourceIconSave)
  document.addEventListener("visibilitychange", onVisibilityChange)

  const resizeObserver =
    typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleScrollSync) : null
  resizeObserver?.observe(listEl)

  pollTimer = setInterval(() => {
    if (!disposed && (visible || host.onProjects) && !document.hidden) void refresh(false)
  }, 15000)

  renderList()
  void refresh(false)
  host.onReady?.()

  return {
    historyTarget(environment,route,selected) {
      const projects = state.overview(environment)?.projects
      if (selected) {
        const session = view.sessions.find(item => sessionKey(item) === selected && (item.environment_id || "local") === environment)
        if (session) return {available:session.available !== false && !session.archived,project:projects?.find(item => item.id === session.primary_project_id || item.path === session.cwd)?.name}
        if (view.loading || view.error) return
        return {available:false}
      }
      const id = route.match(/^\/projects\/([\w-]+)/)?.[1]
      if (id && projects) {
        const project = projects.find(item => item.id === id)
        return {available:!!project,project:project?.name}
      }
    },
    canCreateConversation: !readOnly,
    get canCollapseAllGroups() {
      return canCollapseAll
    },
    collapseAllGroups() {
      if (disposed || listMode !== "grouped") return
      const groupKeys = (view.listRows || [])
        .filter((row) => row.kind === "group")
        .map((row) => row.group.key)
      if (!groupKeys.length) return
      view.locateSelection = null
      view.collapsedGroups = [...new Set([...view.collapsedGroups, ...groupKeys])]
      for (const groupKey of groupKeys) delete view.groupLimits[groupKey]
      renderList()
      rememberView()
    },
    setVisible(nextVisible) {
      const becameVisible = !visible && nextVisible
      visible = nextVisible
      if (becameVisible && !disposed) void refresh(false)
    },
    setGroupState(detail) {
      autoSelect = !!detail.autoSelect
      const sessions = detail.split !== false && Array.isArray(detail.sessions) ? detail.sessions : []
      const nextSelected = detail.selected || ""
      const signature = JSON.stringify([sessions, nextSelected, !!detail.full, detail.split !== false])
      const selectionChanged = signature !== groupSignature
      const focusChanged = nextSelected !== parallelSelected
      groupSignature = signature
      parallelSessions = sessions
      parallelFull = !!detail.full
      parallelSelected = nextSelected
      canSplit = !!detail.canSplit
      const label =
        (detail.split === false ? uiText("当前对话：") : uiText("切换当前栏：")) +
        (detail.targetTitle || uiText("对话"))
      if (listPane.getAttribute("aria-description") !== label) {
        listPane.setAttribute("aria-description", label)
      }
      if (selectionChanged) {
        view.selected = parallelSelected
        if (focusChanged) {
          // A sidebar click already targets the right row.
          view.locateSelection = parallelSelected === pendingSidebarSelection ? null : parallelSelected || null
          pendingSidebarSelection = ""
          view.requestedSession = null
        }
        renderList()
        if (detail.createdConversation) {
          const targetSelected = parallelSelected
          void refresh(true).then(() => {
            if (!view.loading && view.locateSelection === targetSelected) view.locateSelection = null
          })
        }
      }
      selectInitialConversation()
    },
    setRoute() {},
    createConversation(placement, environment = "local") {
      if (disposed || readOnly || (placement === "split" && !canSplit)) return
      host.onOpenPage({
        create: true,
        placement,
        snapshot: {
          route: "/sessions",
          environment,
          title: uiText("新建对话"),
          conversation: {
            scope: {kind: "all"},
            selected: null,
            creating: true,
            pane: "detail",
          },
        },
      })
    },
    recentConversations(limit = 5) {
      const items = view.listItems
      if (!Array.isArray(items)) return []
      return items
        .filter((item) => !item.terminal && item.available !== false)
        .slice(0, limit)
        .map((item) => ({
          id: sessionKey(item),
          title: item.name || uiText("未命名对话"),
          environment: item.environment_id || "local",
        }))
    },
    refresh,
    refreshTerminals,
    dispose() {
      if (disposed) return
      disposed = true
      cancelRowDrag()
      if (pollTimer) clearInterval(pollTimer)
      cancelAnimationFrame(scrollFrame)
      resizeObserver?.disconnect()
      listEl.removeEventListener("scroll", scheduleScrollSync)
      listEl.removeEventListener("pointerdown", onPointerDown, true)
      listEl.removeEventListener("click", onClick)
      listEl.removeEventListener("keydown", onKeyDown, true)
      window.removeEventListener("workhub:project-drag", onProjectDragEvent)
      window.removeEventListener("storage", onStorage)
      window.removeEventListener("workhub:sidebar-display", onSidebarDisplay)
      disposePicker()
      window.removeEventListener("nitra:project-icons",refreshIcons)
      window.removeEventListener("workhub:resource-icon-save", onResourceIconSave)
      document.removeEventListener("visibilitychange", onVisibilityChange)
      root.remove()
    },
  }
}
