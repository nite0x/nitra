import {GitSelection, BranchComparison} from "./git-selection"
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
import {DirectoryTable} from "@/features/projects/ui/directory-table"
import {ProjectFiles, type BrowserPosition} from "./project-files"
import {FileContent, type BrowserRequest} from "@/features/files/ui/browser"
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
import {ProjectIcon} from "@/shared/ui/resource-icons"
import {createResourceIcons} from "@/shared/lib/resource-icons"
import {conversationEnvironmentKey, conversationPathKey} from "@/shared/lib/workspace-identity"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"
import {ListCreateButton, ListSearch} from "@/shared/ui/list-controls"
import {ModalFooter, ModalHeader} from "@/shared/ui/layout/dialog"
import {Button} from "@/shared/ui/primitives/button"
import {ResourceListHeader} from "@/shared/ui/layout/resource-list"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"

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

function syncProjectDialogPicker(dlg: HTMLDialogElement) {
  const envSelect = dlg.querySelector<HTMLSelectElement>("#projectEnvironmentSelect")
  const remote = (envSelect?.value || "local") !== "local"
  const button = dlg.querySelector<HTMLButtonElement>("#chooseProjectDirectory")
  if (button) button.disabled = remote
  const hint = dlg.querySelector<HTMLElement>("#projectDirectoryHint")
  if (hint) hint.hidden = !remote
  const pathInput = dlg.querySelector<HTMLInputElement>("#projectPath")
  pathInput?.setAttribute(
    "aria-describedby",
    remote ? "projectPath-help projectDirectoryHint" : "projectPath-help",
  )
}

function syncProjectDialogSource(
  dlg: HTMLDialogElement,
  scanResult: React.ComponentProps<typeof ProjectScanResults> | null,
) {
  const source = dlg.querySelector<HTMLSelectElement>("#projectSource")?.value || "local"
  const clone = source === "clone"
  const scan = source === "scan"
  const cloneFields = dlg.querySelector<HTMLElement>("#projectCloneFields")
  if (cloneFields) cloneFields.hidden = !clone
  for (const fieldId of ["projectCloneURL", "projectCloneDirectory"]) {
    const input = dlg.querySelector<HTMLInputElement>(`#${fieldId}`)
    if (input) {
      input.disabled = !clone
      input.required = clone
    }
  }
  const nameField = dlg.querySelector<HTMLElement>("#projectNameField")
  if (nameField) nameField.hidden = scan
  const nameInput = dlg.querySelector<HTMLInputElement>("#projectName")
  if (nameInput) nameInput.disabled = scan

  const fields = {
    local: {
      label: uiText("仓库目录 *"),
      help: uiText("选择本机 Git 仓库主目录，或填写项目所在环境中的绝对路径。"),
      placeholder: uiText("填写仓库主目录的绝对路径"),
    },
    clone: {
      label: uiText("存放目录 *"),
      help: uiText("选择已存在的父目录，仓库将克隆到其下的新文件夹中。"),
      placeholder: uiText("填写存放目录的绝对路径"),
    },
    scan: {
      label: uiText("扫描目录 *"),
      help: uiText("递归扫描所选环境中的全部仓库，跳过目录符号链接和 Git 元数据。"),
      placeholder: uiText("例如 ~/project"),
    },
  }[source as "local" | "clone" | "scan"]
  if (fields) {
    const label = dlg.querySelector<HTMLElement>("#projectPath-label")
    if (label) label.textContent = fields.label
    const help = dlg.querySelector<HTMLElement>("#projectPath-help")
    if (help) help.textContent = fields.help
    const pathInput = dlg.querySelector<HTMLInputElement>("#projectPath")
    if (pathInput) pathInput.placeholder = fields.placeholder
  }

  const selected = scanResult?.repositories.filter((r) => r.selected && !r.project_id) || []
  const rescanBtn = dlg.querySelector<HTMLButtonElement>("#projectRescan")
  if (rescanBtn) rescanBtn.hidden = !scan || !scanResult
  const submitBtn = dlg.querySelector<HTMLButtonElement>("#projectSubmit")
  if (submitBtn) {
    const labels: Record<string, string> = {
      local: uiText("添加并扫描"),
      clone: uiText("克隆并添加"),
      scan: scanResult ? uiText("登记所选仓库（{0}）", selected.length) : uiText("扫描目录"),
    }
    submitBtn.textContent = labels[source] || uiText("添加并扫描")
    submitBtn.disabled = scan && !!scanResult && !selected.length
  }
}

function DirectProjectsView(props: DirectProjectsPageContext) {
  const {active, route, environment, surface, initialViewState} = props
  const stateVersion = useRef(0)
  const sessionVersion = useRef(0)
  const gitVersion = useRef(0)
  const mergePlan=useRef<Record<string,unknown> | null>(null)
  const mergeRequest=useRef(new Map<string,string>())
  const worktreeVersion = useRef(0)
  const fileHistory = useRef(new Map<string, {file: string; mode: string}>())
  const positions=useRef(new Map<string,BrowserPosition>())
  const split = useRef(true)
  const [fileRevision, refreshFiles] = useState(0)
  const [commit, setCommit] = useState<Worktree>()
  const latest = useRef(props)
  latest.current = props
  const rootRef = useRef<HTMLDivElement>(null)
  const removalDialogRef = useRef<HTMLDialogElement>(null)
  const addDialogRef = useRef<HTMLDialogElement>(null)
  const worktreeDialogRef = useRef<HTMLDialogElement>(null)
  const gitDialogRef = useRef<HTMLDialogElement>(null)
  const switcherDialogRef = useRef<HTMLDialogElement>(null)
  const suggestedCloneDirRef = useRef("")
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
  const [projectSessions, setProjectSessions] = useState<ProjectConversations & {projectId?:string}>({
    sessions: [],
    loading: true,
  })
  const [dirFilter, setDirFilter] = useState<DirectoryFilter>("all")
  const [dirSort, setDirSort] = useState<DirectorySort>("recent")
  const [missingExpanded, setMissingExpanded] = useState<boolean>(!!initialViewState?.missingExpanded)
  const [filesExpanded, setFilesExpanded] = useState(false)
  const [cards] = useState<Map<string, DirectoryCardState>>(() => new Map())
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
        changed: () => {},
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
        const version = ++stateVersion.current
        const data = await request<StateResponse>(force ? "/api/state?refresh=1" : "/api/state", {
          environment,
        })
        if (version !== stateVersion.current || latest.current.environment !== environment) return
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
      const version = ++sessionVersion.current
      if (!force) setProjectSessions({projectId,sessions: [], loading: true})
      if (force) setProjectSessions((prev) => ({...prev, loading: true, error: undefined}))
      try {
        const query = new URLSearchParams({project_id: projectId}).toString()
        const res = await sessionRequests.load((p, o) => request(p, o), environment, query, force)
        if (version !== sessionVersion.current) return
        setProjectSessions({
          projectId, sessions: Array.isArray(res.sessions) ? (res.sessions as unknown as Session[]) : [],
          error: res.error,
          loading: false,
        })
      } catch (cause) {
        if (version !== sessionVersion.current) return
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
    return ()=>{sessionVersion.current++}
  }, [active, loadActivity, loadProjectSessions, parsed.detailOpen, parsed.projectId])

  // Sync route directory & missing state
  const routeResetKey = `${environment}:${active}:${parsed.projectId || ""}:${parsed.directory}:${parsed.missing ? 1 : 0}`
  useEffect(() => {
    if (!routeResetKey) return
    rootRef.current?.querySelector<HTMLElement>(".matrix-popup:popover-open")?.hidePopover()
    if (parsed.missing) setMissingExpanded(true)
    setFilesExpanded(false)
    setCommit(undefined)
    gitDialogRef.current?.close()
    worktreeDialogRef.current?.close()
  }, [parsed.missing, routeResetKey])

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

  useEffect(()=>{
    void resourceIcons.initialize(environment,projects).catch(()=>{})
  },[environment,projects,resourceIcons])

  // Compute active worktree for inline FileBrowser
  const selectedWorktree = useMemo<Worktree | undefined>(() => {
    if (!selectedProject?.worktrees?.length) return undefined
    const mainKey = conversationPathKey(selectedProject.path)
    const routeKey = parsed.directory ? conversationPathKey(parsed.directory) : ""
    if (routeKey) return selectedProject.worktrees.find((t) => conversationPathKey(t.path) === routeKey)
    return (
      selectedProject.worktrees.find((t) => conversationPathKey(t.path) === mainKey) ||
      selectedProject.worktrees[0]
    )
  }, [parsed.directory, selectedProject])

  useEffect(() => {
    if (!active || !filesExpanded) return
    const exit = (event:KeyboardEvent) => {
      if (event.key==="Escape" && !event.defaultPrevented && !rootRef.current?.querySelector("dialog[open], :popover-open")) setFilesExpanded(false)
    }
    document.addEventListener("keydown",exit)
    return ()=>document.removeEventListener("keydown",exit)
  },[active,filesExpanded])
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
      const version = ++gitVersion.current
      setGitError("")
      setGitAuthHelp(false)
      setGitProgress("")
      setGitResult(null)
      setGitOverview(null)
      setGitLoading(true)
      if (!dialog.open) dialog.showModal()
      try {
        const overview = await request<GitOverview>(`/api/projects/${encodeURIComponent(projectId)}/git?path=${encodeURIComponent(path)}`, {
          environment,
        })
        if (version !== gitVersion.current || !dialog.open) return
        setGitOverview(overview)
        setGitSelectedPath(path || overview.project.path)
        if (section === "branches" || section === "commit") {
          requestAnimationFrame(() => {
            const content = dialog.querySelector<HTMLElement>("#gitContent")
            if (content && version === gitVersion.current) scrollToGitSection(content, section)
          })
        }
      } catch (cause) {
        if (version !== gitVersion.current) return
        setGitError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        if (version === gitVersion.current) setGitLoading(false)
      }
    },
    [environment, request],
  )

  const openWorktreeModal = useCallback(
    async (projectId: string) => {
      const dialog = worktreeDialogRef.current
      if (!dialog) return
      const version = ++worktreeVersion.current
      setWorktreeOverview(null)
      const errEl = dialog.querySelector<HTMLElement>("#worktreeError")
      const form = dialog.querySelector<HTMLFormElement>("#worktreeForm")
      const loading = dialog.querySelector<HTMLElement>("#worktreeLoading")
      if (errEl) errEl.hidden = true
      if (form) {
        form.reset()
        const branch = form.querySelector<HTMLInputElement>("#worktreeBranch")
        if (branch) delete branch.dataset.edited
        syncWorktreeMode(form)
        form.hidden = true
      }
      if (loading) loading.hidden = false
      if (!dialog.open) dialog.showModal()
      try {
        const overview = await request<GitOverview>(`/api/projects/${encodeURIComponent(projectId)}/git`, {
          environment,
        })
        if (version !== worktreeVersion.current || !dialog.open) return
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
        if (version !== worktreeVersion.current) return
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
    mergePlan.current = null
    const target = dialog.querySelector<HTMLSelectElement>("#gitMergeTarget")
    if (target) {
      const targets = gitOverview.branches.filter((b) => b.kind === "local" && b.name !== t?.branch)
      target.replaceChildren(...targets.map((b) => new window.Option(b.name, b.ref)))
      target.disabled = !targets.length
    }
    const active = dialog.querySelector<HTMLElement>("#gitMergeActive")
    const form = dialog.querySelector<HTMLElement>("#gitMergeForm")
    if (active && form) {
      active.hidden = t?.operation !== "merge"
      form.hidden = !active.hidden
      const status = active.querySelector<HTMLElement>("#gitMergeStatus")
      if (status) status.textContent = t?.conflicts?.join("\n") || t?.operation || ""
    }
    for (const button of dialog.querySelectorAll<HTMLButtonElement>(
      '[data-action="git-merge"],[data-action="git-merge-into"]',
    ))
      button.disabled = true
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
    if (!gitOverview) return
    const frame = requestAnimationFrame(syncGitControls)
    return () => cancelAnimationFrame(frame)
  }, [gitOverview, syncGitControls])

  useEffect(() => {
    const content = gitDialogRef.current?.querySelector<HTMLElement>("#gitContent")
    if (content) content.inert = !!gitProgress
  }, [gitProgress])

  const runGitAction = useCallback(
    async (body: Record<string, unknown>, title: string) => {
      if (!gitOverview) return
      const id = gitOverview.project.id
      const path = (body.path as string) || gitSelectedPath || gitOverview.project.path
      const t = gitOverview.project.worktrees.find((w) => w.path === path)
      const version = gitVersion.current
      const selectedPath = gitDialogRef.current?.querySelector<HTMLSelectElement>("#gitWorktree")?.value
      if (
        !t ||
        !gitDialogRef.current?.open ||
        !latest.current.active ||
        gitProgress ||
        selectedPath !== path ||
        latest.current.environment !== environment ||
        parseProjectRoute(latest.current.route).projectId !== id
      )
        return
      const payload = {
        ...body,
        ...(body.action !== "fetch" && body.action !== "fetch_terminal" && body.action !== "fast_forward"
          ? {path, ...(t?.branch ? {expected_branch: t.branch} : {})}
          : {}),
      }
      setGitError("")
      setGitAuthHelp(false)
      setGitProgress(`${title}${uiText("，请稍候…")}`)
      try {
        const endpoint = `/api/projects/${encodeURIComponent(id)}/git`
        const send = (data: typeof payload & {allow_shared?: boolean}) =>
          request<{
            message?: string
            output?: string
            expected_head?: string
            source_commit?: string
            target_commit?: string
          }>(endpoint, {
            method: "POST",
            environment,
            body: JSON.stringify(data),
          })
        const res = await send(payload).catch((error) => {
          if (
            body.action === "switch" &&
            version === gitVersion.current &&
            gitDialogRef.current?.open &&
            String(error.message).includes(uiText("多个对话关联了此目录，请确认切换分支会影响这些对话")) &&
            window.confirm(error.message)
          )
            return send({...payload, allow_shared: true})
          throw error
        })
        if (latest.current.environment !== environment) return
        if (body.action === "merge_preview" || body.action === "merge_into_preview") {
          if (version !== gitVersion.current) return
          const into = body.action === "merge_into_preview"
          const dialog = gitDialogRef.current
          const button = dialog?.querySelector<HTMLButtonElement>(
            into ? '[data-action="git-merge-into"]' : '[data-action="git-merge"]',
          )
          mergePlan.current = {
            ...payload,
            action: into ? "merge_into" : "merge",
            expected_head: res.expected_head,
            source_commit: res.source_commit,
            target_commit: res.target_commit,
          }
          if (button) button.disabled = false
          setGitResult({title: res.message || title, output: res.output || uiText("无新增提交")})
          return res
        }
        void loadState(false)
        const current = parseProjectRoute(latest.current.route)
        if (current.projectId === id && path === (current.directory || gitOverview.project.path))
          refreshFiles((v) => v + 1)
        if (version !== gitVersion.current) return
        setGitResult({title: res.message || uiText("Git 操作已完成"), output: res.output || ""})
        const updated = await request<GitOverview>(
          `/api/projects/${encodeURIComponent(id)}/git?path=${encodeURIComponent(path)}`,
          {
            environment,
          },
        )
        if (version !== gitVersion.current) return
        setGitOverview(updated)
        return res
      } catch (cause) {
        if (version !== gitVersion.current) return
        const err = cause as Error & {code?: string}
        setGitError(err.message || String(cause))
        setGitAuthHelp(err.code === "authentication_required")
      } finally {
        if (version === gitVersion.current) setGitProgress("")
      }
    },
    [environment, gitOverview, gitProgress, gitSelectedPath, loadState, request],
  )

  const handlePickAddProjectDirectory = useCallback(async () => {
    const dlg = addDialogRef.current
    if (!dlg || dlg.dataset.mutation) return
    const envSel = dlg.querySelector<HTMLSelectElement>("#projectEnvironmentSelect")
    if ((envSel?.value || "local") !== "local") return
    const button = dlg.querySelector<HTMLButtonElement>("#chooseProjectDirectory")
    const errEl = dlg.querySelector<HTMLElement>("#projectError")
    if (errEl) errEl.hidden = true
    if (button) {
      button.disabled = true
      button.textContent = uiText("正在选择…")
    }
    try {
      const result = await request<{path?: string}>("/api/dialogs/directory", {
        environment: "local",
        method: "POST",
        body: "{}",
      })
      if (result.path && (envSel?.value || "local") === "local") {
        const pathInput = dlg.querySelector<HTMLInputElement>("#projectPath")
        if (pathInput) {
          pathInput.value = result.path
          pathInput.dispatchEvent(new Event("input", {bubbles: true}))
          pathInput.focus()
        }
      }
    } catch (cause) {
      if (errEl) {
        errEl.textContent = cause instanceof Error ? cause.message : String(cause)
        errEl.hidden = false
      }
    } finally {
      if (button) button.textContent = uiText("选择文件夹…")
      syncProjectDialogPicker(dlg)
    }
  }, [request])

  // Delegated click & change handlers scoped to this Projects instance
  useEffect(() => {
    const container = rootRef.current
    if (!container) return

    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (!target) return

      if (target.closest("#chooseProjectDirectory")) {
        void handlePickAddProjectDirectory()
        return
      }
      if (target.closest("#projectRescan")) {
        setScanResult(null)
        const dlg = addDialogRef.current
        if (dlg) syncProjectDialogSource(dlg, null)
        return
      }

      const sectionLink=target.closest<HTMLAnchorElement>(".git-section-navigation a")
      if(sectionLink && gitDialogRef.current){
        event.preventDefault()
        scrollToGitSection(gitDialogRef.current,sectionLink.hash.slice(5))
        return
      }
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
      if (action === "project-commit-plan" && id && itemPath) {
        void openGitModal(id, itemPath, "commit")
        return
      }
      if (action === "directory-commit") {
        setCommit(selectedProject?.worktrees.find((t) => t.path === itemPath))
        return
      }
      if ((action === "project-directory-select" || action === "directory-changes") && id && itemPath) {
        if (action === "directory-changes") {
          fileHistory.current.set(JSON.stringify([environment, id, itemPath]), {mode: "working", file: ""})
          if (parsed.directory === itemPath || (!parsed.directory && selectedProject?.path === itemPath))
            refreshFiles((v) => v + 1)
        }
        gitDialogRef.current?.close()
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
        actionEl.closest<HTMLElement>("[popover]")?.hidePopover()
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
        const cwd = itemPath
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
        latest.current.onNavigate(`/tasks/new?${new URLSearchParams({project: id})}`, environment)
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
          fileHistory.current.set(JSON.stringify([environment, id, itemPath]), {
            mode: actionEl.dataset.mode || "working",
            file: "",
          })
          refreshFiles((v) => v + 1)
          setFilesExpanded(true)
        }
        return
      }
      if (action === "new-project") {
        setScanResult(null)
        suggestedCloneDirRef.current = ""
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
          syncProjectDialogSource(dlg, null)
          syncProjectDialogPicker(dlg)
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
        if (id === selectedProject?.id) removalDialogRef.current?.showModal()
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
        if (action === "git-use-source") {
          const source = dlg.querySelector<HTMLSelectElement>("#gitBranchSource")
          if (source) source.value = actionEl.dataset.ref || ""
          dlg.querySelector<HTMLInputElement>("#gitBranchName")?.focus()
        } else if (action === "git-fast-forward") {
          void runGitAction(
            {
              action: "fast_forward",
              name: dlg.querySelector<HTMLSelectElement>("#gitFFLocal")?.value,
              source: dlg.querySelector<HTMLSelectElement>("#gitFFSource")?.value,
            },
            uiText("快进更新本地分支"),
          )
        } else if (action === "git-reload") {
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
          const tree = gitOverview.project.worktrees.find((t) => t.path === gitSelectedPath)
          if (
            remote &&
            name &&
            tree &&
            window.confirm(
              uiText(
                "推送 {0} → {1}/{2}\n工作目录：{3}\n{4}",
                tree.branch || "",
                remote,
                name,
                tree.path,
                tree.dirty ? uiText("只推送已提交内容，未提交修改保留。") : "",
              ),
            )
          )
            void runGitAction({action: "push", remote, name, track}, uiText("正在推送当前分支"))
        } else if (action === "git-terminal") {
          void runGitAction({action: "terminal"}, uiText("正在打开 Git 终端"))
        } else if (action === "git-merge-preview" || action === "git-merge-into-preview") {
          const into = action === "git-merge-into-preview"
          const ref = dlg.querySelector<HTMLSelectElement>(
            into ? "#gitMergeTarget" : "#gitMergeSource",
          )?.value
          if (ref)
            void runGitAction(
              into ? {action: "merge_into_preview", target: ref} : {action: "merge_preview", source: ref},
              uiText("正在预览合并"),
            )
        } else if (action === "git-merge" || action === "git-merge-into") {
          const plan = mergePlan.current
          if (plan?.action === (action === "git-merge" ? "merge" : "merge_into"))
            void runGitAction(plan, uiText("正在合并分支"))
        } else if (action === "git-merge-ai") {
          const tree = gitOverview.project.worktrees.find((t) => t.path === gitSelectedPath)
          if (!tree?.merge_head || gitProgress || !dlg.open || !latest.current.active) return
          const version = gitVersion.current
          const key = JSON.stringify([environment, id, tree.path, tree.head, tree.merge_head])
          const requestID = mergeRequest.current.get(key) || crypto.randomUUID()
          mergeRequest.current.set(key, requestID)
          setGitProgress(uiText("正在合并分支"))
          void request<{session?: Session; message?: string}>(
            readOnly ? "/api/sessions/merge-terminal" : "/api/sessions/new",
            {
              method: "POST",
              environment,
              body: JSON.stringify({
                project_id: id,
                cwd: tree.path,
                merge_head: tree.merge_head,
                request_id: requestID,
                ...(!readOnly ? {provider: "codex", purpose: "merge_conflict"} : {}),
              }),
            },
          )
            .then((result) => {
              if (version !== gitVersion.current) return
              if (result.session) {
                dlg.close()
                latest.current.onPageOpen({
                  type: "workhub:page-open",
                  snapshot: {
                    route: "/sessions",
                    environment,
                    conversation: {
                      scope: {kind: "project", id, environment},
                      selected: conversationEnvironmentKey(environment, result.session.id),
                      pane: "detail",
                    },
                  },
                })
              } else if (result.message) notify(result.message)
            })
            .catch((e) => {
              if (version === gitVersion.current) setGitError(String(e))
            })
            .finally(() => {
              if (version === gitVersion.current) setGitProgress("")
            })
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
      } else if(target.id==="gitMergeTarget"||target.id==="gitMergeSource"){
        mergePlan.current=null
        for(const b of container.querySelectorAll<HTMLButtonElement>('[data-action="git-merge"],[data-action="git-merge-into"]'))b.disabled=true
      } else if (target.id === "gitWorktree") {
        if (gitOverview && !gitProgress) void openGitModal(gitOverview.project.id, (target as HTMLSelectElement).value)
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
    gitProgress,
    gitSelectedPath,
    handlePickAddProjectDirectory,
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
    selectedProject,
    parsed.directory,
    surface,
  ])

  const filteredProjects = useMemo(() => {
    const q = parsed.detailOpen ? "" : search.trim().toLowerCase()
    return q ? projects.filter((p) => `${p.name} ${p.path}`.toLowerCase().includes(q)) : projects
  }, [parsed.detailOpen, projects, search])

  const gitTree = gitOverview?.project.worktrees.find((t) => t.path === gitSelectedPath)
  const gitProps =
    gitTree && gitOverview
      ? {overview: gitOverview, tree: gitTree, environment, request, busy: !!gitProgress, run: runGitAction}
      : undefined
  const fileKey = JSON.stringify([environment, selectedProject?.id, selectedWorktree?.path])
  if (selectedWorktree && !positions.current.has(fileKey))
    positions.current.set(fileKey, {expanded: new Set()})
  const savedFile = fileHistory.current.get(fileKey)
  const status = !loaded ? "loading" : !projects.length ? "empty" : undefined

  useEffect(() => {
    const dlg = addDialogRef.current
    if (dlg?.open) syncProjectDialogSource(dlg, scanResult)
  }, [scanResult])

  const handleProjectFormSubmit = async (
    event: React.FormEvent,
    form: HTMLFormElement,
  ) => {
    event.preventDefault()
    const dlg = addDialogRef.current
    if (!dlg || dlg.dataset.mutation) return
    const errEl = dlg.querySelector<HTMLElement>("#projectError")
    if (errEl) errEl.hidden = true
    const submitBtn = dlg.querySelector<HTMLButtonElement>("#projectSubmit")
    const source = dlg.querySelector<HTMLSelectElement>("#projectSource")?.value || "local"
    const targetEnv = dlg.querySelector<HTMLSelectElement>("#projectEnvironmentSelect")?.value || environment
    dlg.dataset.mutation = "1"
    if (submitBtn) submitBtn.disabled = true
    try {
      const data = new FormData(form)
      if (source === "scan") {
        if (!scanResult) {
          const result = await request<React.ComponentProps<typeof ProjectScanResults>>("/api/projects/scan", {
            environment: targetEnv,
            method: "POST",
            body: JSON.stringify({path: String(data.get("path") || "").trim()}),
          })
          const nextScan = {
            ...result,
            repositories: result.repositories.map((r) => ({...r, selected: !r.project_id})),
          }
          setScanResult(nextScan)
          syncProjectDialogSource(dlg, nextScan)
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
    } finally {
      delete dlg.dataset.mutation
      if (dlg.open) syncProjectDialogSource(dlg, scanResult)
      else if (submitBtn) submitBtn.disabled = false
    }
  }

  const handleWorktreeFormSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const dlg = worktreeDialogRef.current
    if (!dlg?.open || !worktreeOverview || worktreeOverview.project.id !== parsed.projectId) return
    const errEl = dlg.querySelector<HTMLElement>("#worktreeError")
    if (errEl) errEl.hidden = true
    const version = worktreeVersion.current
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
      if (!dlg.open || version!==worktreeVersion.current || latest.current.environment!==environment) return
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
        <ResourceListHeader headerId="panelToolbar" id="panelTitle" title={uiText("项目")}
          className="panel-toolbar desktop-pane-header" actionsClass="toolbar-actions">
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
              <ListSearch input="search" label={uiText("搜索")} placeholder={uiText("搜索项目名称、目录…")}
                value={search} onChange={setSearch} filter={null}
                clear={{id:"clearListSearch", onClick:()=>setSearch("")}} />
            </div>
            <div id="projectAddButton">
              <ListCreateButton data-action="new-project" showLabel label={uiText("添加项目")} />
            </div>
        </ResourceListHeader>
      )}

      <div id="content" className="direct-projects-content">
        <Projects environment={environment}
          projects={filteredProjects}
          selectedID={parsed.projectId}
          openTool={openTool}
          filter={projectFilter}
          detailOpen={parsed.detailOpen}
          detailView={{
            interactive: DirectoryTable,
            filter: dirFilter,
            sort: dirSort,
            cards,
            conversations: projectSessions.projectId===parsed.projectId ? projectSessions : {sessions:[],loading:true},
            directory: parsed.directory ? conversationPathKey(parsed.directory) : undefined,
            missingExpanded,
            readOnly,
          }}
          searching={!!search.trim()}
          status={status}
          listMode={listMode}
          activity={activity}
        />
      </div>

      {commit && selectedProject && (
        <CommitDialog
          tree={commit}
          project={selectedProject.id}
          request={request}
          environment={environment}
          close={() => setCommit(undefined)}
        />
      )}
      {filesMountNode &&
        selectedProject &&
        selectedWorktree &&
        worktreeUsable &&
        createPortal(
          <ProjectFiles
            key={fileKey + fileRevision}
            position={positions.current.get(fileKey)}
            active={active}
            surface={surface}
            initialSplit={split.current}
            onLayout={(value) => {
              split.current = value
            }}
            initialFile={savedFile?.file}
            onSelectFile={(file, mode) => fileHistory.current.set(fileKey, {file, mode})}
            project={selectedProject.id}
            path={selectedWorktree.path}
            environment={environment}
            request={request}
            idPrefix="projectFiles"
            initialMode={savedFile?.mode || (selectedWorktree.dirty ? "working" : "all")}
            onOpenInPane={(file) => {
              latest.current.onPageOpen({
                type: "workhub:page-open",
                snapshot: {
                  route: "/files",
                  environment,
                  title: file.path?.split(/[\\/]/).pop() || uiText("文件预览"),
                  file: {
                    projectId: selectedProject.id,
                    cwd: selectedWorktree.path,
                    git: true,
                    ...file,
                    mode: file.mode === "working" || file.mode === "index" ? file.mode : "all",
                  },
                },
                placement: "split",
              })
            }}
          />,
          filesMountNode,
        )}

      {selectedProject && (
        <dialog key={JSON.stringify([environment, selectedProject.id])} ref={removalDialogRef}
          className="shadcn-scope" aria-labelledby="projectRemovalTitle">
          <ModalHeader id="projectRemovalTitle" title={uiText("移除项目登记")}
            closeButton={{onClick: () => removalDialogRef.current?.close()}} />
          <p className="dialog-description">{uiText("确定移除「{0}」的项目登记？仓库、工作目录和对话记录都会保留。", selectedProject.name)}</p>
          <ModalFooter closeButton={{onClick: () => removalDialogRef.current?.close()}}>
            <Button type="button" variant="destructive" onClick={() => {
              removalDialogRef.current?.close()
              void request(`/api/projects/${encodeURIComponent(selectedProject.id)}`, {method: "DELETE", environment})
                .then(() => {
                  notify(uiText("项目登记已移除"))
                  latest.current.onNavigate("/projects", environment)
                  void loadState(false)
                })
                .catch((cause) => notify(cause instanceof Error ? cause.message : String(cause), true))
            }}>{uiText("移除登记")}</Button>
          </ModalFooter>
        </dialog>
      )}

      <dialog
        ref={addDialogRef}
        id="projectDialog"
        className="shadcn-scope"
        aria-labelledby="projectDialogTitle"
        onChange={(e) => {
          const dlg = addDialogRef.current
          if (!dlg) return
          const target = e.target as HTMLElement
          if (target.id === "projectSource") {
            setScanResult(null)
            const errEl = dlg.querySelector<HTMLElement>("#projectError")
            if (errEl) errEl.hidden = true
            syncProjectDialogSource(dlg, null)
            return
          }
          if (target.id === "projectEnvironmentSelect") {
            setScanResult(null)
            syncProjectDialogPicker(dlg)
            syncProjectDialogSource(dlg, null)
            return
          }
          if (target.id === "projectScanSelectAll" && scanResult) {
            const checked = (target as HTMLInputElement).checked
            setScanResult({
              ...scanResult,
              repositories: scanResult.repositories.map((r) => (r.project_id ? r : {...r, selected: checked})),
            })
            return
          }
          if (target.hasAttribute("data-scan-select") && scanResult) {
            const idx = Number(target.getAttribute("data-scan-select"))
            const checked = (target as HTMLInputElement).checked
            setScanResult({
              ...scanResult,
              repositories: scanResult.repositories.map((r, i) => (i === idx ? {...r, selected: checked} : r)),
            })
          }
        }}
        onInput={(e) => {
          const dlg = addDialogRef.current
          if (!dlg) return
          const target = e.target as HTMLElement
          if (target.id === "projectCloneURL") {
            const dirField = dlg.querySelector<HTMLInputElement>("#projectCloneDirectory")
            const sourceURL = (target as HTMLInputElement).value.trim().split(/[?#]/)[0].replace(/\/+$/, "")
            const suggested = sourceURL.split(/[/:]/).pop()?.replace(/\.git$/, "") || ""
            if (dirField && (!dirField.value || dirField.value === suggestedCloneDirRef.current)) {
              dirField.value = suggested
            }
            suggestedCloneDirRef.current = suggested
          }
        }}
        onSubmit={(e) => {
          const form = (e.target as HTMLElement).closest("form")
          if (form?.id === "projectForm") void handleProjectFormSubmit(e, form)
        }}
      >
        <ProjectForm />
        {scanResult && (
          <div className="mt-3 px-6 pb-4">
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
          worktreeVersion.current++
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
            if (target.id === "worktreeMode") syncWorktreeMode(dlg)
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
        onSubmit={(event) => {
          event.preventDefault()
          const form = event.target as HTMLFormElement
          if (form.id === "gitCreateForm")
            void runGitAction(
              {
                action: "create_branch",
                name: form.querySelector<HTMLInputElement>("#gitBranchName")?.value,
                source: form.querySelector<HTMLSelectElement>("#gitBranchSource")?.value,
                track: form.querySelector<HTMLInputElement>("#gitTrack")?.checked,
              },
              uiText("创建本地分支"),
            )
        }}
        className="git-dialog shadcn-scope"
        aria-labelledby="gitTitle"
        onClose={() => {
          gitVersion.current++
          setGitOverview(null)
          setGitProgress("")
          if (parsed.tool === "git" && parsed.projectId) {
            latest.current.onNavigate(`/projects/${encodeURIComponent(parsed.projectId)}`, environment)
          }
        }}
      >
        <GitDialog progress={gitProgress} error={gitError} authHelp={gitAuthHelp} result={gitResult}>
          {gitLoading && <div className="git-loading">{uiText("正在读取分支与远端…")}</div>}
          {gitOverview && (
            <GitView
              overview={gitOverview}
              selection={gitProps && !readOnly && <GitSelection key={gitSelectedPath} {...gitProps} />}
              comparison={
                gitProps && <BranchComparison key={gitSelectedPath + gitTree?.head} {...gitProps} />
              }
            />
          )}
        </GitDialog>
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
                  <ProjectIcon identity={"project:"+p.id} environment={environment} name={p.name} size={20}/>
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
  flushSync(() => root.render(<DirectProjectsView key={context.environment} {...context} />))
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

function CommitDialog({
  tree,
  project,
  environment,
  request,
  close,
}: {
  tree: Worktree
  project: string
  environment: string
  request: BrowserRequest
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  type Detail = {author: string; time: string; message: string; text: string; truncated: boolean}
  const [data, setData] = useState<Detail>()
  const [error, setError] = useState("")
  useEffect(() => {
    const abort = new AbortController()
    dialog.current?.showModal()
    const params = new URLSearchParams({path: tree.path, commit: tree.head || ""})
    void request<Detail>(`/api/projects/${encodeURIComponent(project)}/changes?${params}`, {
      environment,
      signal: abort.signal,
    })
      .then((value) => {
        if (!abort.signal.aborted) setData(value)
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(String(cause))
      })
    return () => abort.abort()
  }, [tree, project, environment, request])
  return (
    <dialog
      className="matrix-commit shadcn-scope"
      ref={dialog}
      onClose={close}
      aria-labelledby="commitHeading"
    >
      <ModalHeader id="commitHeading" title={uiText("最近提交")} />
      <code>{tree.head}</code>
      {data ? (
        <>
          <p>
            {data.author} · {new Date(data.time).toLocaleString()}
          </p>
          <pre>{data.message}</pre>
          {data.truncated && <p>{uiText("差异超过 256 KiB，已显示部分纯文本；请在 IDE 中查看完整内容。")}</p>}
          {data.text && (
            <FileContent
              id="commitPatch"
              split={false}
              preview={{...data, format: "patch", name: tree.head || ""}}
            />
          )}
        </>
      ) : (
        <p>{error || "…"}</p>
      )}
    </dialog>
  )
}

function syncWorktreeMode(root: HTMLElement) {
  const existing = root.querySelector<HTMLSelectElement>("#worktreeMode")?.value === "existing"
  for (const field of root.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
    "#worktreeBranch,#worktreeSource,#worktreeExisting",
  )) {
    field.disabled = field.id === "worktreeExisting" ? !existing : existing
  }
  for (const group of root.querySelectorAll<HTMLElement>("#worktreeExistingField,#worktreeNewFields")) {
    group.hidden = group.id === "worktreeExistingField" ? !existing : existing
  }
}
