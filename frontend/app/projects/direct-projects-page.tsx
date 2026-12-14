import {Search, X} from "lucide-react"
import {useCallback, useEffect, useMemo, useRef, useState} from "react"
import {createPortal, flushSync} from "react-dom"
import {renderToStaticMarkup} from "react-dom/server"
import {Toaster, toast} from "sonner"
import {createAPIClient} from "@/core/api-client"
import type {PageMessage, ResourceViewState} from "@/core/page-protocol"
import type {Session} from "@/entities/conversations/catalog"
import type {GitOverview, Project, Worktree} from "@/entities/projects/model"
import {SourceOptions, type ProjectOpenTool} from "@/entities/projects/presentation"
import {createSessionRequests} from "@/features/conversations/list/requests"
import {FileBrowser} from "@/features/files/ui/browser"
import {GitDialog} from "@/features/git/ui/dialog"
import {GitView} from "@/features/git/ui/git"
import {scrollToGitSection} from "@/features/git/ui/interactive"
import type {DirectoryFilter, DirectorySort} from "@/features/projects/ui/detail"
import {ProjectForm, WorktreeForm} from "@/features/projects/ui/forms"
import {type ProjectFilter, Projects} from "@/features/projects/ui/projects"
import {ProjectScanResults} from "@/features/projects/ui/scan"
import {
  type DirectoryCardState,
  directoryUsable,
  type ProjectConversations,
} from "@/features/projects/ui/working-directories"
import {uiText} from "@/shared/i18n"
import {createResourceIcons} from "@/shared/lib/resource-icons"
import {conversationEnvironmentKey, conversationPathKey} from "@/shared/lib/workspace-identity"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"
import {ListCreateButton} from "@/shared/ui/list-controls"
import {Input} from "@/shared/ui/primitives/input"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {ShortcutBadge} from "@/shared/ui/resource-icons"

export interface DirectProjectsPageContext {
  active: boolean
  route: string
  environment: string
  surface: "main" | "side"
  initialViewState?: ResourceViewState
  onNavigate: (route: string, environment?: string) => void
  onPageOpen: (message: Extract<PageMessage, {type: "workhub:page-open"}>) => void
  onTitleChange?: (title: string) => void
  onViewStateChange?: (viewState: ResourceViewState) => void
}

interface EnvironmentEntry {
  id: string
  name: string
}

interface StateResponse {
  projects?: Project[]
  root?: string
  status_refreshing?: boolean
}

function parseProjectRoute(route: string) {
  const [pathname, query = ""] = route.split("?")
  const params = new URLSearchParams(query)
  const toolMatch = pathname.match(/^\/projects\/([\w-]+)\/(git|worktrees)$/)
  if (toolMatch) {
    return {
      detailOpen: true,
      projectId: toolMatch[1],
      tool: toolMatch[2] as "git" | "worktrees",
      directory: params.get("path") || params.get("directory") || "",
      section: params.get("section") || "",
      missing: false,
    }
  }
  const detailMatch = pathname.match(/^\/projects\/([\w-]+)$/)
  if (detailMatch) {
    return {
      detailOpen: true,
      projectId: detailMatch[1],
      tool: null,
      directory: params.get("directory") || "",
      section: "",
      missing: params.get("missing") === "1",
    }
  }
  return {
    detailOpen: false,
    projectId: null as string | null,
    tool: null as "git" | "worktrees" | null,
    directory: "",
    section: "",
    missing: false,
  }
}

function ensureToaster() {
  if (document.getElementById("workspaceToaster")) return
  const host = document.createElement("div")
  host.id = "workspaceToaster"
  host.className = "shadcn-scope"
  document.body.append(host)
  const root = createRecoverableRoot(host)
  root.render(
    <Toaster
      position="bottom-right"
      closeButton
      richColors
      visibleToasts={3}
      containerAriaLabel={uiText("通知")}
      toastOptions={{closeButtonAriaLabel: uiText("关闭通知")}}
    />,
  )
  window.addEventListener("pagehide", () => root.unmount(), {once: true})
}

function notify(message: string, isError = false) {
  ensureToaster()
  const host = document.getElementById("workspaceToaster")
  const parent = Array.from(document.querySelectorAll("dialog[open]")).at(-1) || document.body
  if (host && host.parentElement !== parent) parent.append(host)
  if (isError) toast.error(message, {duration: 9000})
  else toast.success(message, {duration: 4500})
}

async function copyText(text: string) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      notify(uiText("已复制到剪贴板"))
      return
    }
  } catch {
    /* Fall back below. */
  }
  const area = document.createElement("textarea")
  area.value = text
  area.readOnly = true
  area.style.position = "fixed"
  area.style.opacity = "0"
  document.body.append(area)
  try {
    area.select()
    document.execCommand("copy")
    notify(uiText("已复制到剪贴板"))
  } catch {
    notify(uiText("复制失败，请手动复制"), true)
  } finally {
    area.remove()
  }
}

function preferredOpenTool(): ProjectOpenTool {
  try {
    const saved = localStorage.getItem("workhub:project-open:v1")
    if (saved === "vscode" || saved === "idea" || saved === "terminal") return saved
  } catch {
    /* Ignore storage failure. */
  }
  return "vscode"
}

function defaultBranchSource(overview: GitOverview) {
  return (
    [
      "refs/heads/master",
      "refs/heads/main",
      "refs/remotes/origin/master",
      "refs/remotes/origin/main",
    ].find((ref) => overview.branches.some((b) => b.ref === ref)) || "HEAD"
  )
}

function escapeHTML(value: unknown) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[c] || c,
  )
}

function projectRouteWithDirectory(id: string, directory?: string) {
  const base = `/projects/${encodeURIComponent(id)}`
  if (!directory) return base
  return `${base}?${new URLSearchParams({directory})}`
}

function DirectProjectsView(props: DirectProjectsPageContext) {
  const {active, route, environment, surface, initialViewState} = props
  const latest = useRef(props)
  latest.current = props
  const rootRef = useRef<HTMLDivElement>(null)
  const addDialogRef = useRef<HTMLDialogElement>(null)
  const worktreeDialogRef = useRef<HTMLDialogElement>(null)
  const gitDialogRef = useRef<HTMLDialogElement>(null)
  const switcherDialogRef = useRef<HTMLDialogElement>(null)
  const sessionRequests = useMemo(() => createSessionRequests(), [])

  const parsed = useMemo(() => parseProjectRoute(route), [route])
  const readOnly =
    document.querySelector<HTMLMetaElement>('meta[name="session-mode"]')?.content === "read-only"
  const token = useMemo(
    () => document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content || "",
    [],
  )
  const request = useMemo(
    () =>
      createAPIClient({
        token,
        context: () => ({environment, revision: 0}),
        read: (path, options) => fetch(path, options),
        text: uiText,
      }),
    [environment, token],
  )

  const [environments, setEnvironments] = useState<EnvironmentEntry[]>([
    {id: "local", name: uiText("本机")},
  ])
  const [projects, setProjects] = useState<Project[]>([])
  const [rootPath, setRootPath] = useState("")
  const [loaded, setLoaded] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [openTool, setOpenTool] = useState<ProjectOpenTool>(preferredOpenTool)
  const [search, setSearch] = useState(initialViewState?.search || "")
  const [projectFilter, setProjectFilter] = useState<ProjectFilter>(
    (["all", "dirty", "error", "running", "missing"].includes(initialViewState?.filter || "")
      ? (initialViewState?.filter as ProjectFilter)
      : "all") || "all",
  )
  const [listMode, setListMode] = useState<"list" | "card">(
    initialViewState?.listMode === "card" ? "card" : "list",
  )
  const [activity, setActivity] = useState<ProjectConversations>({sessions: [], loading: true})
  const [projectSessions, setProjectSessions] = useState<ProjectConversations>({
    sessions: [],
    loading: true,
  })
  const [dirFilter, setDirFilter] = useState<DirectoryFilter>("all")
  const [dirSort, setDirSort] = useState<DirectorySort>("recent")
  const [selectedDirectory, setSelectedDirectory] = useState<string>("")
  const [missingExpanded, setMissingExpanded] = useState<boolean>(!!initialViewState?.missingExpanded)
  const [filesExpanded, setFilesExpanded] = useState(false)
  const [filesMode, setFilesMode] = useState<"all" | "working" | "index" | undefined>(undefined)
  const [cards] = useState<Map<string, DirectoryCardState>>(() => new Map())
  const [iconsTick, setIconsTick] = useState(0)
  const [switcherFilter, setSwitcherFilter] = useState("")

  // Tool dialog states
  const [gitOverview, setGitOverview] = useState<GitOverview | null>(null)
  const [gitSelectedPath, setGitSelectedPath] = useState("")
  const [gitLoading, setGitLoading] = useState(false)
  const [gitError, setGitError] = useState("")
  const [gitAuthHelp, setGitAuthHelp] = useState(false)
  const [gitProgress, setGitProgress] = useState("")
  const [gitResult, setGitResult] = useState<{title: string; output: string} | null>(null)
  const [worktreeOverview, setWorktreeOverview] = useState<GitOverview | null>(null)
  const [scanResult, setScanResult] = useState<React.ComponentProps<typeof ProjectScanResults> | null>(null)
  const [filesMountNode, setFilesMountNode] = useState<HTMLElement | null>(null)

  const resourceIcons = useMemo(
    () =>
      createResourceIcons({
        request: (path, options) => request(path, options),
        changed: () => setIconsTick((n) => n + 1),
        failed: (msg) => notify(msg, true),
      }),
    [request],
  )

  useEffect(() => {
    void resourceIcons.load(environment).catch(() => {})
    const onStorage = (event: StorageEvent) => {
      if (event.key?.startsWith("workhub:resource-icons-updated:")) {
        void resourceIcons.reload(event.key.slice("workhub:resource-icons-updated:".length)).catch(() => {})
      }
    }
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
  }, [environment, resourceIcons])

  const loadState = useCallback(
    async (force = false) => {
      try {
        const data = await request<StateResponse>(force ? "/api/state?refresh=1" : "/api/state", {
          environment,
        })
        setProjects(Array.isArray(data.projects) ? data.projects : [])
        setRootPath(data.root || "")
        setRefreshing(!!data.status_refreshing)
        setLoaded(true)
      } catch (cause) {
        setLoaded(true)
        if (force) notify(cause instanceof Error ? cause.message : String(cause), true)
      }
    },
    [environment, request],
  )

  useEffect(() => {
    if (!active) return
    void loadState(false)
    void request<{environments?: EnvironmentEntry[]}>("/api/environments", {environment: "local"})
      .then((data) => {
        if (!Array.isArray(data.environments)) return
        setEnvironments(
          data.environments.map((e) => (e.id === "local" ? {...e, name: uiText("本机")} : e)),
        )
      })
      .catch(() => {})
  }, [active, loadState, request])

  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => {
      if (!document.hidden) void loadState(false)
    }, refreshing ? 1000 : 10000)
    return () => clearInterval(timer)
  }, [active, loadState, refreshing])

  // Load project list activity or project conversations
  const loadActivity = useCallback(
    async (force = false) => {
      if (!active || parsed.detailOpen) return
      if (force) setActivity((prev) => ({...prev, loading: true, error: undefined}))
      try {
        const res = await sessionRequests.load((p, o) => request(p, o), environment, "", force)
        setActivity({
          sessions: Array.isArray(res.sessions) ? (res.sessions as unknown as Session[]) : [],
          error: res.error,
          loading: false,
        })
      } catch (cause) {
        setActivity((prev) => ({
          ...prev,
          loading: false,
          error: cause instanceof Error ? cause.message : String(cause),
        }))
      }
    },
    [active, environment, parsed.detailOpen, request, sessionRequests],
  )

  const loadProjectSessions = useCallback(
    async (projectId: string, force = false) => {
      if (!active || !projectId) return
      if (force) setProjectSessions((prev) => ({...prev, loading: true, error: undefined}))
      try {
        const query = new URLSearchParams({project_id: projectId}).toString()
        const res = await sessionRequests.load((p, o) => request(p, o), environment, query, force)
        setProjectSessions({
          sessions: Array.isArray(res.sessions) ? (res.sessions as unknown as Session[]) : [],
          error: res.error,
          loading: false,
        })
      } catch (cause) {
        setProjectSessions((prev) => ({
          ...prev,
          loading: false,
          error: cause instanceof Error ? cause.message : String(cause),
        }))
      }
    },
    [active, environment, request, sessionRequests],
  )

  useEffect(() => {
    if (!active) return
    if (parsed.detailOpen && parsed.projectId) {
      void loadProjectSessions(parsed.projectId, false)
    } else {
      void loadActivity(false)
    }
  }, [active, loadActivity, loadProjectSessions, parsed.detailOpen, parsed.projectId])

  // Sync route directory & missing state
  const routeResetKey = `${parsed.projectId || ""}:${parsed.directory}:${parsed.missing ? 1 : 0}`
  useEffect(() => {
    if (!routeResetKey) return
    if (parsed.directory) setSelectedDirectory(conversationPathKey(parsed.directory))
    else setSelectedDirectory("")
    if (parsed.missing) setMissingExpanded(true)
    setFilesExpanded(false)
    setFilesMode(undefined)
  }, [parsed.directory, parsed.missing, routeResetKey])

  const selectedProject = useMemo(
    () => (parsed.detailOpen && parsed.projectId ? projects.find((p) => p.id === parsed.projectId) : undefined),
    [parsed.detailOpen, parsed.projectId, projects],
  )

  useEffect(() => {
    if (!active) return
    latest.current.onTitleChange?.(
      parsed.detailOpen && selectedProject ? selectedProject.name : uiText("项目"),
    )
  }, [active, parsed.detailOpen, selectedProject])

  // Sync resource icons inside rendered project cards/header
  const iconsRenderKey = `${iconsTick}:${parsed.detailOpen ? 1 : 0}:${listMode}:${projectFilter}:${search}`
  useEffect(() => {
    const container = rootRef.current
    if (!container || !iconsRenderKey) return
    const icons = resourceIcons.icons(environment)
    for (const node of container.querySelectorAll<HTMLElement>("[data-resource-icon]")) {
      const id = node.dataset.resourceIcon || ""
      const proj = id.startsWith("project:")
        ? projects.find((p) => `project:${p.id}` === id)
        : undefined
      const appearance =
        icons[id] || (proj?.path ? icons[`directory:${conversationPathKey(proj.path)}`] : undefined)
      const markup = renderToStaticMarkup(
        <ShortcutBadge
          name={node.dataset.resourceName || ""}
          identity={id}
          appearance={appearance}
        />,
      )
      if (node.innerHTML !== markup) node.innerHTML = markup
      node.dataset.environment = environment
    }
  }, [environment, iconsRenderKey, projects, resourceIcons])

  // Compute active worktree for inline FileBrowser
  const selectedWorktree = useMemo<Worktree | undefined>(() => {
    if (!selectedProject?.worktrees?.length) return undefined
    const mainKey = conversationPathKey(selectedProject.path)
    const routeKey = parsed.directory ? conversationPathKey(parsed.directory) : ""
    return (
      selectedProject.worktrees.find((t) => conversationPathKey(t.path) === selectedDirectory) ||
      selectedProject.worktrees.find((t) => conversationPathKey(t.path) === routeKey) ||
      selectedProject.worktrees.find((t) => conversationPathKey(t.path) === mainKey) ||
      selectedProject.worktrees[0]
    )
  }, [parsed.directory, selectedDirectory, selectedProject])

  // Track #projectFilesMount portal target inside ProjectDetail
  const worktreeUsable = !!selectedProject && !selectedProject.error && directoryUsable(selectedWorktree)
  useEffect(() => {
    const container = rootRef.current
    if (!container || !parsed.detailOpen || !worktreeUsable) {
      setFilesMountNode(null)
      return
    }
    const workspace = container.querySelector<HTMLElement>("#projectDetailWorkspace")
    const mount = container.querySelector<HTMLElement>("#projectFilesMount")
    const pane = container.querySelector<HTMLElement>("#projectFilesPane")
    const dirLabel = container.querySelector<HTMLElement>("#projectFilesDirectory")
    if (workspace) {
      workspace.toggleAttribute("data-files-open", true)
      workspace.toggleAttribute("data-files-expanded", filesExpanded)
    }
    if (pane) pane.hidden = false
    if (dirLabel && selectedWorktree) {
      dirLabel.textContent =
        selectedWorktree.branch || selectedWorktree.path.split(/[\\/]/).filter(Boolean).at(-1) || ""
      dirLabel.title = selectedWorktree.path
    }
    setFilesMountNode(mount)
  }, [filesExpanded, parsed.detailOpen, selectedWorktree, worktreeUsable])

  // Load Git or Worktrees tool dialog when route is /projects/:id/git or /worktrees
  const openGitModal = useCallback(
    async (projectId: string, path = "", section = "") => {
      const dialog = gitDialogRef.current
      if (!dialog) return
      setGitError("")
      setGitAuthHelp(false)
      setGitProgress("")
      setGitResult(null)
      setGitOverview(null)
      setGitLoading(true)
      if (!dialog.open) dialog.showModal()
      try {
        const overview = await request<GitOverview>(`/api/projects/${encodeURIComponent(projectId)}/git`, {
          environment,
        })
        setGitOverview(overview)
        setGitSelectedPath(path || overview.project.path)
        if (section === "branches") {
          requestAnimationFrame(() => {
            const content = dialog.querySelector<HTMLElement>("#gitContent")
            if (content) scrollToGitSection(content, section)
          })
        }
      } catch (cause) {
        setGitError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        setGitLoading(false)
      }
    },
    [environment, request],
  )

  const openWorktreeModal = useCallback(
    async (projectId: string) => {
      const dialog = worktreeDialogRef.current
      if (!dialog) return
      setWorktreeOverview(null)
      const errEl = dialog.querySelector<HTMLElement>("#worktreeError")
      const form = dialog.querySelector<HTMLFormElement>("#worktreeForm")
      const loading = dialog.querySelector<HTMLElement>("#worktreeLoading")
      if (errEl) errEl.hidden = true
      if (form) {
        form.reset()
        form.hidden = true
      }
      if (loading) loading.hidden = false
      if (!dialog.open) dialog.showModal()
      try {
        const overview = await request<GitOverview>(`/api/projects/${encodeURIComponent(projectId)}/git`, {
          environment,
        })
        setWorktreeOverview(overview)
        const title = dialog.querySelector("#worktreeTitle")
        const proj = dialog.querySelector("#worktreeProject")
        const src = dialog.querySelector<HTMLSelectElement>("#worktreeSource")
        const existing = dialog.querySelector<HTMLSelectElement>("#worktreeExisting")
        if (title) title.textContent = `${uiText("创建 Worktree · ")}${overview.project.name}`
        if (proj) proj.textContent = overview.project.path
        if (src) {
          src.innerHTML = renderToStaticMarkup(<SourceOptions overview={overview} includeHead />)
          src.value = defaultBranchSource(overview)
        }
        if (existing) {
          existing.innerHTML =
            uiText('<option value="">请选择未被占用的本地分支</option>') +
            overview.branches
              .filter((b) => b.kind === "local")
              .map(
                (b) =>
                  `<option value="${escapeHTML(b.name)}" ${b.worktrees.length ? "disabled" : ""}>${escapeHTML(b.name)}${b.worktrees.length ? uiText("（已被 Worktree 占用）") : ""}</option>`,
              )
              .join("")
        }
        if (form) form.hidden = false
        if (loading) loading.hidden = true
      } catch (cause) {
        if (loading) loading.hidden = true
        if (errEl) {
          errEl.textContent = cause instanceof Error ? cause.message : String(cause)
          errEl.hidden = false
        }
      }
    },
    [environment, request],
  )

  useEffect(() => {
    if (!active) return
    if (parsed.tool === "git" && parsed.projectId) {
      void openGitModal(parsed.projectId, parsed.directory, parsed.section)
    } else if (parsed.tool === "worktrees" && parsed.projectId) {
      void openWorktreeModal(parsed.projectId)
    }
  }, [active, openGitModal, openWorktreeModal, parsed.directory, parsed.projectId, parsed.section, parsed.tool])

  // Sync Git view selects whenever gitOverview or gitSelectedPath updates
  const syncGitControls = useCallback(() => {
    const dialog = gitDialogRef.current
    if (!dialog || !gitOverview) return
    const wtSelect = dialog.querySelector<HTMLSelectElement>("#gitWorktree")
    const path = gitSelectedPath || gitOverview.project.path
    if (wtSelect) wtSelect.value = path
    const t = gitOverview.project.worktrees.find((item) => item.path === path)
    const ctx = dialog.querySelector<HTMLElement>("#gitContext")
    if (ctx) {
      const envLabel = environments.find((e) => e.id === environment)?.name || uiText("本机")
      ctx.textContent = uiText(
        "{0} · 当前分支 {1} · {2}\n{3}",
        envLabel,
        t?.branch || "detached HEAD",
        t?.dirty ? uiText("{0} 项未提交修改", t.dirty) : uiText("工作目录干净"),
        !t?.upstream
          ? uiText("尚未设置上游，推送时可发布当前分支")
          : !t.sync_available
            ? uiText("上游 {0} 不可用，请获取远端", t.upstream)
            : uiText("上游 {0} · 待推送 {1} · 待拉取 {2}", t.upstream, t.sync_ahead || 0, t.sync_behind || 0),
      )
    }
    const switchSelect = dialog.querySelector<HTMLSelectElement>("#gitSwitch")
    if (switchSelect) {
      switchSelect.innerHTML = gitOverview.branches
        .map(
          (b) =>
            `<option value="${escapeHTML(b.ref)}" ${b.worktrees.some((p) => p !== path) ? "disabled" : ""}>${escapeHTML(b.name)}${b.kind === "remote" ? uiText("（新建跟踪分支）") : ""}${b.worktrees.some((p) => p !== path) ? uiText("（其他 Worktree 占用）") : ""}</option>`,
        )
        .join("")
      if (t?.branch) switchSelect.value = `refs/heads/${t.branch}`
    }
    const pushRemote = dialog.querySelector<HTMLSelectElement>("#gitPushRemote")
    const pushName = dialog.querySelector<HTMLInputElement>("#gitPushName")
    if (pushRemote && pushName) {
      const remotes = [...gitOverview.remotes].sort((a, b) => b.name.length - a.name.length)
      const upRemote = remotes.find((r) => t?.upstream?.startsWith(`${r.name}/`))
      pushRemote.value =
        upRemote?.name || remotes.find((r) => r.name === "origin")?.name || remotes[0]?.name || ""
      pushName.value = upRemote ? (t?.upstream || "").slice(upRemote.name.length + 1) : t?.branch || ""
    }
    const branchSource = dialog.querySelector<HTMLSelectElement>("#gitBranchSource")
    if (branchSource && !branchSource.value) branchSource.value = defaultBranchSource(gitOverview)
  }, [environment, environments, gitOverview, gitSelectedPath])

  useEffect(() => {
    if (gitOverview) requestAnimationFrame(syncGitControls)
  }, [gitOverview, syncGitControls])

  const runGitAction = useCallback(
    async (body: Record<string, unknown>, title: string) => {
      if (!gitOverview) return
      const id = gitOverview.project.id
      const path = (body.path as string) || gitSelectedPath || gitOverview.project.path
      const t = gitOverview.project.worktrees.find((w) => w.path === path)
      const payload = {
        ...body,
        ...(body.action !== "fetch" && body.action !== "fetch_terminal" && body.action !== "create_branch" && body.action !== "fast_forward"
          ? {path, ...(t?.branch ? {expected_branch: t.branch} : {})}
          : {}),
      }
      setGitError("")
      setGitAuthHelp(false)
      setGitProgress(`${title}${uiText("，请稍候…")}`)
      try {
        const res = await request<{message?: string; output?: string; conflict?: boolean}>(
          `/api/projects/${encodeURIComponent(id)}/git`,
          {method: "POST", environment, body: JSON.stringify(payload)},
        )
        setGitResult({title: res.message || uiText("Git 操作已完成"), output: res.output || ""})
        const updated = await request<GitOverview>(`/api/projects/${encodeURIComponent(id)}/git`, {
          environment,
        })
        setGitOverview(updated)
        void loadState(false)
      } catch (cause) {
        const err = cause as Error & {code?: string}
        setGitError(err.message || String(cause))
        setGitAuthHelp(err.code === "authentication_required")
      } finally {
        setGitProgress("")
      }
    },
    [environment, gitOverview, gitSelectedPath, loadState, request],
  )

  // Delegated click & change handlers scoped to this Projects instance
  useEffect(() => {
    const container = rootRef.current
    if (!container) return

    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (!target) return

      const closeDialogBtn = target.closest<HTMLElement>(".close-dialog")
      if (closeDialogBtn) {
        const dlg = closeDialogBtn.closest<HTMLDialogElement>("dialog")
        if (dlg && !dlg.hasAttribute("data-block-close")) dlg.close()
        return
      }

      const switcherTrigger = target.closest<HTMLElement>('[data-resource-switcher="project"]')
      if (switcherTrigger) {
        setSwitcherFilter("")
        switcherDialogRef.current?.showModal()
        return
      }

      const sessionRow = target.closest<HTMLElement>("[data-conversation-session]")
      if (sessionRow) {
        const key = sessionRow.dataset.conversationSession
        if (key) {
          event.preventDefault()
          latest.current.onPageOpen({
            type: "workhub:page-open",
            snapshot: {
              route: "/sessions",
              environment,
              title: uiText("对话"),
              conversation: {scope: {kind: "all"}, selected: key, pane: "detail"},
            },
          })
        }
        return
      }

      const openChoice = target.closest<HTMLElement>("[data-project-open-choice]")
      if (openChoice) {
        const tool = openChoice.dataset.projectOpenChoice
        if (tool === "vscode" || tool === "idea" || tool === "terminal") {
          setOpenTool(tool)
          try {
            localStorage.setItem("workhub:project-open:v1", tool)
          } catch {
            /* Ignore storage error. */
          }
        }
      }

      // Close open detail menus when clicking an action or outside
      for (const menu of container.querySelectorAll<HTMLDetailsElement>(
        ".workspace-action-menu[open], .project-more[open], .directory-more[open]",
      )) {
        if (!menu.contains(target) || target.closest("button:not(:disabled)")) menu.open = false
      }

      const actionEl = target.closest<HTMLElement>("[data-action]")
      if (!actionEl) return
      const action = actionEl.dataset.action || ""
      const id = actionEl.dataset.id || selectedProject?.id || ""
      const itemPath = actionEl.dataset.path || ""

      if (actionEl.tagName === "A") {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
        event.preventDefault()
      }

      if (action === "select-project" && id) {
        latest.current.onNavigate(`/projects/${encodeURIComponent(id)}`, environment)
        return
      }
      if (action === "project-missing-open" && id) {
        latest.current.onNavigate(`/projects/${encodeURIComponent(id)}?missing=1`, environment)
        return
      }
      if (action === "project-list") {
        latest.current.onNavigate("/projects", environment)
        return
      }
      if (action === "project-view-mode") {
        const nextMode = actionEl.dataset.mode === "card" ? "card" : "list"
        setListMode(nextMode)
        latest.current.onViewStateChange?.({listMode: nextMode, filter: projectFilter, search})
        return
      }
      if (action === "project-filter") {
        const nextFilter = (actionEl.dataset.filter || "all") as ProjectFilter
        setProjectFilter(nextFilter)
        latest.current.onViewStateChange?.({listMode, filter: nextFilter, search})
        return
      }
      if (action === "clear-project-search") {
        setSearch("")
        return
      }
      if (action === "project-activity-refresh") {
        void loadActivity(true)
        return
      }
      if (action === "project-conversations-refresh" && id) {
        void loadProjectSessions(id, true)
        return
      }
      if (action === "project-refresh") {
        void loadState(true)
        return
      }
      if (action === "project-directory-select" && id && itemPath) {
        setSelectedDirectory(conversationPathKey(itemPath))
        setFilesExpanded(false)
        latest.current.onNavigate(projectRouteWithDirectory(id, itemPath), environment)
        return
      }
      if (action === "project-directory-missing-toggle") {
        setMissingExpanded((prev) => !prev)
        return
      }
      if (action === "project-directory-files-expand") {
        setFilesExpanded((prev) => !prev)
        return
      }
      if (action === "project-directory-files-close") {
        setFilesExpanded(false)
        return
      }
      if (action === "project-conversations" && id) {
        const sessId = actionEl.dataset.session
        latest.current.onPageOpen({
          type: "workhub:page-open",
          snapshot: {
            route: "/sessions",
            environment,
            title: uiText("对话"),
            conversation: {
              scope: {kind: "project", id, environment},
              selected: sessId ? conversationEnvironmentKey(environment, sessId) : null,
              pane: "detail",
            },
          },
        })
        return
      }
      if (action === "project-conversation-new" && id) {
        if (readOnly) return
        const cwd = itemPath || selectedProject?.path || ""
        latest.current.onPageOpen({
          type: "workhub:page-open",
          create: true,
          placement: "current",
          snapshot: {
            route: "/sessions",
            environment,
            title: uiText("新建对话"),
            terminal: {projectID: id, ...(cwd ? {cwd} : {})},
            conversation: {
              scope: {kind: "project", id, environment},
              creationDirectory: cwd ? conversationEnvironmentKey(environment, conversationPathKey(cwd)) : "",
              selected: null,
              creating: true,
              pane: "detail",
            },
          },
        })
        return
      }
      if (action === "project-task-new" && id) {
        latest.current.onNavigate(`/tasks?${new URLSearchParams({create: "1", project: id})}`, environment)
        return
      }
      if (action === "copy-path" && itemPath) {
        void copyText(itemPath)
        return
      }
      if (action === "project-terminal" && id) {
        void request<{message?: string}>(`/api/projects/${encodeURIComponent(id)}/git`, {
          method: "POST",
          environment,
          body: JSON.stringify({action: "terminal", path: itemPath}),
        })
          .then((res) => notify(res.message || uiText("已打开终端")))
          .catch((cause) => notify(cause instanceof Error ? cause.message : String(cause), true))
        return
      }
      if (action.startsWith("project-open-") && id) {
        const tool = action.slice("project-open-".length)
        void request<{message?: string}>(`/api/projects/${encodeURIComponent(id)}/open`, {
          method: "POST",
          environment,
          body: JSON.stringify({tool, path: itemPath}),
        })
          .then((res) => notify(res.message || uiText("已打开")))
          .catch((cause) => notify(cause instanceof Error ? cause.message : String(cause), true))
        return
      }
      if (action === "changes-open" && id && itemPath) {
        if (surface === "side") {
          latest.current.onPageOpen({
            type: "workhub:page-open",
            snapshot: {
              route: "/files",
              environment,
              file: {
                projectId: id,
                cwd: itemPath,
                mode: (actionEl.dataset.mode as "all" | "working" | "index") || "working",
              },
            },
          })
        } else {
          setFilesMode((actionEl.dataset.mode as "all" | "working" | "index") || "working")
          setFilesExpanded(true)
        }
        return
      }
      if (action === "new-project") {
        setScanResult(null)
        const dlg = addDialogRef.current
        if (dlg) {
          dlg.querySelector<HTMLFormElement>("#projectForm")?.reset()
          const err = dlg.querySelector<HTMLElement>("#projectError")
          if (err) err.hidden = true
          const envSel = dlg.querySelector<HTMLSelectElement>("#projectEnvironmentSelect")
          if (envSel) {
            envSel.innerHTML = environments
              .map((e) => `<option value="${escapeHTML(e.id)}">${escapeHTML(e.name)}</option>`)
              .join("")
            envSel.value = environment
          }
          dlg.showModal()
        }
        return
      }
      if (action === "new-worktree" && id) {
        void openWorktreeModal(id)
        return
      }
      if (action === "git-open" && id) {
        void openGitModal(id, itemPath, actionEl.dataset.gitSection || "")
        return
      }
      if (action === "remove-project" && id) {
        if (!window.confirm(uiText("确定从 Yolu 移除此项目登记？不会删除磁盘上的 Git 仓库和文件。"))) return
        void request(`/api/projects/${encodeURIComponent(id)}`, {method: "DELETE", environment})
          .then(() => {
            notify(uiText("项目登记已移除"))
            latest.current.onNavigate("/projects", environment)
            void loadState(false)
          })
          .catch((cause) => notify(cause instanceof Error ? cause.message : String(cause), true))
        return
      }
      if (action === "remove-worktree" && id && itemPath) {
        if (!window.confirm(uiText("确定移除此独立 Worktree？\n{0}", itemPath))) return
        void request(`/api/projects/${encodeURIComponent(id)}/worktrees`, {
          method: "DELETE",
          environment,
          body: JSON.stringify({path: itemPath}),
        })
          .then(() => {
            notify(uiText("Worktree 已移除"))
            void loadState(true)
          })
          .catch((cause) => notify(cause instanceof Error ? cause.message : String(cause), true))
        return
      }
      if (action.startsWith("git-") && gitOverview) {
        const dlg = gitDialogRef.current
        if (!dlg) return
        if (action === "git-reload") {
          void openGitModal(gitOverview.project.id, gitSelectedPath)
        } else if (action === "git-fetch") {
          const remote = dlg.querySelector<HTMLSelectElement>("#gitRemote")?.value || ""
          void runGitAction({action: "fetch", remote}, uiText("正在获取远端全部分支"))
        } else if (action === "git-fetch-terminal") {
          const remote = dlg.querySelector<HTMLSelectElement>("#gitRemote")?.value || ""
          void runGitAction({action: "fetch_terminal", remote}, uiText("正在打开终端获取分支"))
        } else if (action === "git-switch") {
          const source = dlg.querySelector<HTMLSelectElement>("#gitSwitch")?.value || ""
          const name = dlg.querySelector<HTMLInputElement>("#gitSwitchName")?.value.trim() || ""
          void runGitAction(
            {action: "switch", source, ...(source.startsWith("refs/remotes/") ? {name} : {})},
            uiText("正在切换工作目录分支"),
          )
        } else if (action === "git-pull") {
          void runGitAction({action: "pull"}, uiText("正在快进拉取当前分支"))
        } else if (action === "git-push") {
          const remote = dlg.querySelector<HTMLSelectElement>("#gitPushRemote")?.value || ""
          const name = dlg.querySelector<HTMLInputElement>("#gitPushName")?.value.trim() || ""
          const track = !!dlg.querySelector<HTMLInputElement>("#gitPushTrack")?.checked
          if (remote && name) void runGitAction({action: "push", remote, name, track}, uiText("正在推送当前分支"))
        } else if (action === "git-terminal") {
          void runGitAction({action: "terminal"}, uiText("正在打开 Git 终端"))
        } else if (action === "git-merge-abort") {
          if (window.confirm(uiText("中止当前合并？此次冲突解决过程中尚未提交的修改也可能被撤销。"))) {
            void runGitAction({action: "merge_abort"}, uiText("正在中止合并"))
          }
        }
      }
    }

    const onChange = (event: Event) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      if (!target) return
      if (target.matches("[data-project-directory-filter]")) {
        setDirFilter((target as HTMLSelectElement).value as DirectoryFilter)
      } else if (target.matches("[data-project-directory-sort]")) {
        setDirSort((target as HTMLSelectElement).value as DirectorySort)
      } else if (target.id === "gitWorktree") {
        setGitSelectedPath((target as HTMLSelectElement).value)
      }
    }

    container.addEventListener("click", onClick)
    container.addEventListener("change", onChange)
    return () => {
      container.removeEventListener("click", onClick)
      container.removeEventListener("change", onChange)
    }
  }, [
    environment,
    environments,
    gitOverview,
    gitSelectedPath,
    listMode,
    loadActivity,
    loadProjectSessions,
    loadState,
    openGitModal,
    openWorktreeModal,
    projectFilter,
    readOnly,
    request,
    runGitAction,
    search,
    selectedProject?.id,
    selectedProject?.path,
    surface,
  ])

  const filteredProjects = useMemo(() => {
    const q = parsed.detailOpen ? "" : search.trim().toLowerCase()
    return q ? projects.filter((p) => `${p.name} ${p.path}`.toLowerCase().includes(q)) : projects
  }, [parsed.detailOpen, projects, search])

  const status = !loaded ? "loading" : !projects.length ? "empty" : undefined

  const handleProjectFormSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const dlg = addDialogRef.current
    if (!dlg) return
    const form = event.currentTarget
    const errEl = dlg.querySelector<HTMLElement>("#projectError")
    if (errEl) errEl.hidden = true
    const source = dlg.querySelector<HTMLSelectElement>("#projectSource")?.value || "local"
    const targetEnv = dlg.querySelector<HTMLSelectElement>("#projectEnvironmentSelect")?.value || environment
    const data = new FormData(form)
    try {
      if (source === "scan") {
        if (!scanResult) {
          const result = await request<React.ComponentProps<typeof ProjectScanResults>>("/api/projects/scan", {
            environment: targetEnv,
            method: "POST",
            body: JSON.stringify({path: String(data.get("path") || "").trim()}),
          })
          setScanResult({
            ...result,
            repositories: result.repositories.map((r) => ({...r, selected: !r.project_id})),
          })
          return
        }
        const selected = scanResult.repositories.filter((r) => r.selected && !r.project_id)
        if (!selected.length) return
        const response = await request<{results: {id?: string; path: string; status?: string; error?: string}[]}>(
          "/api/projects/import",
          {
            environment: targetEnv,
            method: "POST",
            body: JSON.stringify({
              repositories: selected.map(({name, path, common_dir}) => ({name, path, common_dir})),
            }),
          },
        )
        const ids = response.results.map((r) => r.id).filter((id): id is string => !!id)
        dlg.close()
        notify(uiText("已登记 {0} 个仓库，正在扫描 Worktree", ids.length))
        void loadState(false)
        if (ids[0]) latest.current.onNavigate(`/projects/${encodeURIComponent(ids[0])}`, targetEnv)
        return
      }
      const clone = source === "clone"
      const payload = clone
        ? {
            name: String(data.get("name") || ""),
            url: dlg.querySelector<HTMLInputElement>("#projectCloneURL")?.value.trim() || "",
            parent: String(data.get("path") || ""),
            directory: dlg.querySelector<HTMLInputElement>("#projectCloneDirectory")?.value.trim() || "",
          }
        : {name: String(data.get("name") || ""), path: String(data.get("path") || "")}
      const added = await request<{id: string}>(clone ? "/api/projects/clone" : "/api/projects", {
        environment: targetEnv,
        method: "POST",
        body: JSON.stringify(payload),
      })
      dlg.close()
      notify(clone ? uiText("仓库已克隆并登记，正在扫描 Worktree") : uiText("项目已登记，正在扫描 Worktree"))
      void loadState(false)
      if (added.id) latest.current.onNavigate(`/projects/${encodeURIComponent(added.id)}`, targetEnv)
    } catch (cause) {
      if (errEl) {
        errEl.textContent = cause instanceof Error ? cause.message : String(cause)
        errEl.hidden = false
      }
    }
  }

  const handleWorktreeFormSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const dlg = worktreeDialogRef.current
    if (!dlg || !worktreeOverview) return
    const errEl = dlg.querySelector<HTMLElement>("#worktreeError")
    if (errEl) errEl.hidden = true
    const mode = dlg.querySelector<HTMLSelectElement>("#worktreeMode")?.value || "new"
    const slug = dlg.querySelector<HTMLInputElement>("#worktreeSlug")?.value || ""
    const branch =
      mode === "new"
        ? dlg.querySelector<HTMLInputElement>("#worktreeBranch")?.value || ""
        : dlg.querySelector<HTMLSelectElement>("#worktreeExisting")?.value || ""
    const source = mode === "new" ? dlg.querySelector<HTMLSelectElement>("#worktreeSource")?.value || "" : ""
    try {
      const result = await request<{message: string; branch: string; path: string}>(
        `/api/projects/${encodeURIComponent(worktreeOverview.project.id)}/worktrees`,
        {
          method: "POST",
          environment,
          body: JSON.stringify({slug, mode, branch, source}),
        },
      )
      dlg.close()
      notify(`${result.message} · ${result.branch}`)
      void loadState(true)
      latest.current.onNavigate(projectRouteWithDirectory(worktreeOverview.project.id, result.path), environment)
    } catch (cause) {
      if (errEl) {
        errEl.textContent = cause instanceof Error ? cause.message : String(cause)
        errEl.hidden = false
      }
    }
  }

  return (
    <div ref={rootRef} className="projects-page direct-projects-page shadcn-scope">
      {!parsed.detailOpen && (
        <header id="panelToolbar" className="panel-toolbar desktop-pane-header">
          <strong id="panelTitle" className="panel-title">
            {uiText("项目")}
          </strong>
          <div className="toolbar-actions">
            {environments.length > 1 && (
              <NativeSelect
                aria-label={uiText("项目环境")}
                size="sm"
                value={environment}
                onChange={(e) => latest.current.onNavigate("/projects", e.target.value)}
              >
                {environments.map((entry) => (
                  <Option key={entry.id} value={entry.id}>
                    {entry.name}
                  </Option>
                ))}
              </NativeSelect>
            )}
            <div id="searchField">
              <div className="list-search">
                <div className="list-search-field">
                  <Search aria-hidden="true" />
                  <Input
                    id="search"
                    aria-label={uiText("搜索")}
                    type="search"
                    placeholder={uiText("搜索项目名称、目录…")}
                    autoComplete="off"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="h-[32px] rounded-none border-0 px-[28px] text-xs shadow-none focus-visible:ring-0 md:text-xs"
                  />
                  <button
                    id="clearListSearch"
                    type="button"
                    className="list-search-clear"
                    aria-label={uiText("清除搜索")}
                    title={uiText("清除搜索")}
                    hidden={!search}
                    onClick={() => setSearch("")}
                  >
                    <X aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
            <div id="projectAddButton">
              <ListCreateButton data-action="new-project" showLabel label={uiText("添加项目")} />
            </div>
          </div>
        </header>
      )}

      <div id="content" className="direct-projects-content">
        <Projects
          projects={filteredProjects}
          selectedID={parsed.projectId}
          openTool={openTool}
          filter={projectFilter}
          detailOpen={parsed.detailOpen}
          detailView={{
            filter: dirFilter,
            sort: dirSort,
            cards,
            conversations: projectSessions,
            directory: parsed.directory ? conversationPathKey(parsed.directory) : undefined,
            selectedDirectory: selectedDirectory || undefined,
            missingExpanded,
            readOnly,
          }}
          searching={!!search.trim()}
          status={status}
          listMode={listMode}
          activity={activity}
        />
      </div>

      {filesMountNode &&
        selectedProject &&
        selectedWorktree &&
        worktreeUsable &&
        createPortal(
          <FileBrowser
            key={`${environment}:${selectedProject.id}:${selectedWorktree.path}:${filesMode || ""}`}
            project={selectedProject.id}
            path={selectedWorktree.path}
            environment={environment}
            request={request}
            idPrefix="projectFiles"
            initialMode={filesMode || (selectedWorktree.dirty ? "working" : "all")}
            onOpenInPane={(file) => {
              latest.current.onPageOpen({
                type: "workhub:page-open",
                snapshot: {
                  route: "/files",
                  environment,
                  title: file.path?.split(/[\\/]/).pop() || uiText("文件预览"),
                  file: {projectId: selectedProject.id, cwd: selectedWorktree.path, git: true, ...file, mode: file.mode === "working" || file.mode === "index" ? file.mode : "all"},
                },
                placement: "split",
              })
            }}
          />,
          filesMountNode,
        )}

      <dialog
        ref={addDialogRef}
        id="projectDialog"
        className="shadcn-scope"
        aria-labelledby="projectDialogTitle"
        onSubmit={(e) => {
          const form = (e.target as HTMLElement).closest("form")
          if (form?.id === "projectForm") void handleProjectFormSubmit(e as unknown as React.FormEvent<HTMLFormElement>)
        }}
      >
        <ProjectForm />
        {scanResult && (
          <div className="mt-3">
            <ProjectScanResults {...scanResult} />
          </div>
        )}
      </dialog>

      <dialog
        ref={worktreeDialogRef}
        id="worktreeDialog"
        className="shadcn-scope"
        aria-labelledby="worktreeTitle"
        onClose={() => {
          if (parsed.tool === "worktrees" && parsed.projectId) {
            latest.current.onNavigate(`/projects/${encodeURIComponent(parsed.projectId)}`, environment)
          }
        }}
      >
        <div
          onInput={(e) => {
            const dlg = worktreeDialogRef.current
            if (!dlg || !worktreeOverview) return
            const target = e.target as HTMLElement
            const branchInput = dlg.querySelector<HTMLInputElement>("#worktreeBranch")
            if (target.id === "worktreeBranch" && branchInput) branchInput.dataset.edited = "1"
            const slug = dlg.querySelector<HTMLInputElement>("#worktreeSlug")?.value.trim() || ""
            if (branchInput && !branchInput.dataset.edited) branchInput.value = slug ? `codex/${slug}` : ""
            const pathOut = dlg.querySelector("#worktreePath")
            if (pathOut) pathOut.textContent = `${rootPath}/${slug || uiText("<工作标识>")}/${worktreeOverview.project.folder}`
          }}
          onSubmit={(e) => void handleWorktreeFormSubmit(e as unknown as React.FormEvent<HTMLFormElement>)}
        >
          <WorktreeForm />
        </div>
      </dialog>

      <dialog
        ref={gitDialogRef}
        id="gitDialog"
        className="git-dialog shadcn-scope"
        aria-labelledby="gitTitle"
        onClose={() => {
          if (parsed.tool === "git" && parsed.projectId) {
            latest.current.onNavigate(`/projects/${encodeURIComponent(parsed.projectId)}`, environment)
          }
        }}
      >
        <GitDialog />
        {gitProgress && <div className="git-progress p-3 text-xs text-muted-foreground">{gitProgress}</div>}
        {gitError && (
          <div className="p-3 text-xs text-destructive" role="alert">
            {gitError}
          </div>
        )}
        {gitAuthHelp && (
          <div className="p-3 text-xs">
            {uiText("在终端完成一次登录，接入的凭证助手会保存并供页面复用。")}
          </div>
        )}
        {gitResult && (
          <div className="git-result mx-6 my-2">
            <strong>{gitResult.title}</strong>
            {gitResult.output && <pre>{gitResult.output}</pre>}
          </div>
        )}
        <div id="gitContent">
          {gitLoading && <div className="git-loading">{uiText("正在读取分支与远端…")}</div>}
          {gitOverview && <GitView overview={gitOverview} />}
        </div>
      </dialog>

      <dialog ref={switcherDialogRef} id="resourceSwitcher" className="shadcn-scope" aria-label={uiText("切换项目")}>
        <div className="resource-switcher-content">
          <h2>{uiText("切换项目")}</h2>
          <input
            type="search"
            value={switcherFilter}
            onChange={(e) => setSwitcherFilter(e.target.value)}
            placeholder={uiText("搜索项目名称、目录…")}
            className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm"
          />
          <div className="resource-switcher-results">
            {projects
              .filter((p) => `${p.name} ${p.path}`.toLowerCase().includes(switcherFilter.trim().toLowerCase()))
              .map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="resource-switcher-option"
                  aria-current={p.id === parsed.projectId ? "true" : undefined}
                  onClick={() => {
                    switcherDialogRef.current?.close()
                    latest.current.onNavigate(`/projects/${encodeURIComponent(p.id)}`, environment)
                  }}
                >
                  <strong>{p.name}</strong>
                  <span>{p.path}</span>
                </button>
              ))}
          </div>
        </div>
      </dialog>
    </div>
  )
}

const roots = new Map<HTMLElement, ReturnType<typeof createRecoverableRoot>>()

export function renderProjectsPage(container: HTMLElement, context: DirectProjectsPageContext) {
  let root = roots.get(container)
  if (!root) {
    root = createRecoverableRoot(container)
    roots.set(container, root)
  }
  flushSync(() => root.render(<DirectProjectsView {...context} />))
}

export function unmountProjectsPage(container: HTMLElement) {
  const root = roots.get(container)
  if (!root) return
  roots.delete(container)
  root.unmount()
}

export function disposeProjectsPages() {
  for (const root of roots.values()) root.unmount()
  roots.clear()
}
