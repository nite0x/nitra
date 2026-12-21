import {conversationPane} from "@/app/bridge/conversation-pane"
import {useEffect, useMemo, useRef, useState} from "react"
import {assistantPageUI} from "@/app/bridge/assistant-page"
import {projectsPageUI} from "@/app/bridge/projects-page"
import {settingsPageUI} from "@/app/bridge/settings-page"
import {taskPagesUI} from "@/app/bridge/task-pages"
import {createAPIClient} from "@/core/api-client"
import type {PageMessage, PageSnapshot} from "@/core/page-protocol"
import type {Project} from "@/entities/projects/model"
import type {TaskPageContext} from "@/entities/tasks/model"
import {uiText} from "@/shared/i18n"
import {conversationEnvironmentKey} from "@/shared/lib/workspace-identity"

export type DirectMainKind = "runs" | "assistant" | "projects" | "tasks" | "issues" | "settings"

export function directMainKind(route?: string): DirectMainKind | null {
  if (typeof route !== "string") return null
  const [pathname] = route.split("?")
  if (pathname === "/runs") return "runs"
  if (pathname === "/assistant") return "assistant"
  if (pathname === "/projects" || pathname.startsWith("/projects/")) return "projects"
  if (pathname === "/tasks" || pathname.startsWith("/tasks/")) return "tasks"
  if (pathname === "/issues" || pathname.startsWith("/issues/")) return "issues"
  if (pathname === "/settings") return "settings"
  return null
}

export function isDirectMainRoute(route?: string): boolean {
  return directMainKind(route) !== null
}

export interface MainWorkspaceProps {
  active: boolean
  snapshot: PageSnapshot
  onPageOpen: (message: Extract<PageMessage, {type: "workhub:page-open"}>) => void
  onConversationsOpen: (message: Extract<PageMessage, {type: "workhub:conversations-open"}>) => void
  onNavigate: (route: string, environment?: string) => void
  onTitleChange: (title: string) => void
  onAssistantDispatch?: () => void
  onAssistantUnread: (count: number) => void
}

const projectCache = new Map<string, Project[]>()

export function MainWorkspace(props: MainWorkspaceProps) {
  const {active, snapshot} = props
  const latest = useRef(props)
  latest.current = props
  const kind = directMainKind(snapshot.route)
  const environment = snapshot.environment || "local"
  const [projects, setProjects] = useState<Project[]>(() => projectCache.get(environment) || [])
  const [documentVisible, setDocumentVisible] = useState(
    () => typeof document === "undefined" || !document.hidden,
  )

  const assistantHost = useRef<HTMLDivElement>(null)
  const projectsHost = useRef<HTMLDivElement>(null)
  const tasksHost = useRef<HTMLDivElement>(null)
  const issuesHost = useRef<HTMLDivElement>(null)
  const settingsHost = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onVisibility = () => setDocumentVisible(!document.hidden)
    document.addEventListener("visibilitychange", onVisibility)
    return () => document.removeEventListener("visibilitychange", onVisibility)
  }, [])

  const csrfToken = useMemo(
    () => document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content || "",
    [],
  )

  const request = useMemo(
    () =>
      createAPIClient({
        token: csrfToken,
        context: () => ({environment, revision: 0}),
        read: (path, options) => fetch(path, options),
        text: uiText,
      }),
    [csrfToken, environment],
  )

  const visible = active && documentVisible

  useEffect(() => {
    if (!visible || (kind !== "tasks" && kind !== "issues")) return
    const abort = new AbortController()
    void request<{projects?: Project[]}>("/api/state", {signal: abort.signal})
      .then((data) => {
        if (abort.signal.aborted || !Array.isArray(data?.projects)) return
        projectCache.set(environment, data.projects)
        setProjects(data.projects)
      })
      .catch(() => {
        /* Keep cached projects if state refresh fails. */
      })
    return () => abort.abort()
  }, [environment, kind, request, visible])

  const taskOrIssueContext = useMemo<Omit<TaskPageContext, "active">>(() => {
    const conversationSnapshot = (id: string): PageSnapshot => ({
      route: "/sessions",
      environment,
      title: uiText("对话"),
      conversation: {
        scope: {kind: "all"},
        selected: conversationEnvironmentKey(environment, id),
        pane: "detail",
      },
    })
    return {
      request,
      environment,
      route: snapshot.route,
      surface: "main",
      projects,
      publishTitle(title) {
        if (title) latest.current.onTitleChange(title)
      },
      navigate(nextRoute) {
        latest.current.onNavigate(nextRoute, environment)
      },
      openConversation(id, options) {
        const target = conversationSnapshot(id)
        const dockResource = options?.dockTask
          ? {
              route: `/tasks/${options.dockTask.id}`,
              environment,
              title: options.dockTask.title || uiText("任务"),
            }
          : undefined
        latest.current.onPageOpen({
          type: "workhub:page-open",
          snapshot: target,
          ...(options?.placement ? {placement: options.placement} : {}),
          ...(dockResource ? {dockResource} : {}),
        })
      },
      openTaskWorkspace(task, conversationIds) {
        const uniqueIds = [...new Set((conversationIds || []).filter(Boolean))]
        if (!uniqueIds.length) return
        latest.current.onConversationsOpen({
          type: "workhub:conversations-open",
          snapshots: uniqueIds.map(conversationSnapshot),
          dockResource: {
            route: `/tasks/${task.id}`,
            environment,
            title: task.title || uiText("任务"),
          },
        })
      },
      dockInSidePanel(nextRoute, title) {
        latest.current.onPageOpen({
          type: "workhub:page-open",
          snapshot: {route: nextRoute, environment, ...(title ? {title} : {})},
          target: "side",
        })
      },
      openInMainPage(nextRoute, title) {
        latest.current.onPageOpen({
          type: "workhub:page-open",
          snapshot: {route: nextRoute, environment, ...(title ? {title} : {})},
          target: "main",
        })
      },
    }
  }, [environment, projects, request, snapshot.route])

  useEffect(() => {
    if (tasksHost.current) {
      taskPagesUI.renderTaskPage(tasksHost.current, {
        ...taskOrIssueContext,
        active: visible && kind === "tasks",
      })
    }
    if (issuesHost.current) {
      taskPagesUI.renderIssuePage(issuesHost.current, {
        ...taskOrIssueContext,
        active: visible && kind === "issues",
      })
    }
  }, [kind, taskOrIssueContext, visible])

  useEffect(() => {
    const node = assistantHost.current
    if (!node) return
    assistantPageUI.renderAssistantPage(node, {
      active: visible && kind === "assistant",
      csrfToken,
      openProject(projectId, directory, env = "local") {
        const query = new URLSearchParams()
        if (directory) query.set("directory", directory)
        const route = `/projects/${encodeURIComponent(projectId)}${query.toString() ? `?${query.toString()}` : ""}`
        latest.current.onPageOpen({
          type: "workhub:page-open",
          snapshot: {route, environment: env},
          target: "main",
        })
      },
      previewSession(host, dispatch, close) {
        const {session_id: session, environment_id: environment = "local", run_id: run, turn_id: turn} = dispatch
        conversationPane.render(host, {
          snapshot: {
            route: "/sessions", environment, title: dispatch.title,
            conversation: {selected: conversationEnvironmentKey(environment, session), pane: "detail"},
          },
          runFocus: run ? {preview: true, session, environment, run, turn, intent: "active"} : undefined,
          active: true, read: (path, options) => fetch(path, options), layout: {},
          onOpenPage(message) {
            close()
            latest.current.onPageOpen({type: "workhub:page-open", ...message})
          },
          onPaneCommand(command) { if (command === "close") close() },
          onMissing: close, onActivity() {}, onFocus() {}, onState() {}, onRefresh: () => latest.current.onAssistantDispatch?.(), onRestored() {}, onPaneDrag() {},
        })
        return () => queueMicrotask(() => conversationPane.unmount(host))
      },
      openSession(sessionId, env = "local") {
        latest.current.onPageOpen({
          type: "workhub:page-open",
          snapshot: {
            route: "/sessions",
            environment: env,
            title: uiText("对话"),
            conversation: {
              scope: {kind: "all"},
              selected: conversationEnvironmentKey(env, sessionId),
              pane: "detail",
            },
          },
        })
      },
      openTask(taskId) {
        latest.current.onPageOpen({
          type: "workhub:page-open",
          snapshot: {route: `/tasks/${encodeURIComponent(taskId)}`, environment},
          target: "main",
        })
      },
      onDispatch: () => latest.current.onAssistantDispatch?.(),
      onUnreadChange(count) {
        latest.current.onAssistantUnread(count)
      },
    })
  }, [csrfToken, environment, kind, visible])

  const settingsSection = useMemo(() => {
    if (kind !== "settings") return undefined
    const query = snapshot.route.split("?")[1] || ""
    return new URLSearchParams(query).get("section") || undefined
  }, [kind, snapshot.route])

  useEffect(() => {
    const node = projectsHost.current
    if (!node) return
    projectsPageUI.renderProjectsPage(node, {
      active: visible && kind === "projects",
      route: kind === "projects" ? snapshot.route : "/projects",
      environment,
      surface: "main",
      onNavigate(nextRoute, nextEnv) {
        latest.current.onNavigate(nextRoute, nextEnv || environment)
      },
      onPageOpen(message) {
        latest.current.onPageOpen(message)
      },
      onTitleChange(title) {
        if (title) latest.current.onTitleChange(title)
      },
    })
  }, [environment, kind, snapshot.route, visible])

  useEffect(() => {
    const node = settingsHost.current
    if (!node) return
    settingsPageUI.renderSettingsPage(node, {
      active: visible && kind === "settings",
      environment,
      section: settingsSection,
      onEnvironmentChange(nextEnv) {
        latest.current.onNavigate("/settings", nextEnv)
      },
    })
  }, [environment, kind, settingsSection, visible])

  useEffect(() => {
    const assistant = assistantHost.current
    const projectsNode = projectsHost.current
    const tasks = tasksHost.current
    const issues = issuesHost.current
    const settings = settingsHost.current
    return () => {
      if (assistant) assistantPageUI.unmountAssistantPage(assistant)
      if (projectsNode) projectsPageUI.unmountProjectsPage(projectsNode)
      if (tasks) taskPagesUI.unmountTaskPage(tasks)
      if (issues) taskPagesUI.unmountIssuePage(issues)
      if (settings) settingsPageUI.unmountSettingsPage(settings)
    }
  }, [])

  return (
    <div className="workspace-main-views">
      <div id="runsPage" className="workspace-main-pane shadcn-scope" hidden={kind !== "runs"} />
      <div
        ref={assistantHost}
        id="assistantPage"
        className="workspace-main-pane assistant-page-root shadcn-scope"
        hidden={kind !== "assistant"}
      />
      <div
        ref={projectsHost}
        id="projectsPage"
        className="workspace-main-pane workspace-projects-host shadcn-scope"
        hidden={kind !== "projects"}
      />
      <div
        ref={tasksHost}
        id="tasksPage"
        className="workspace-main-pane task-page-root shadcn-scope"
        hidden={kind !== "tasks"}
      />
      <div
        ref={issuesHost}
        id="issuesPage"
        className="workspace-main-pane task-page-root shadcn-scope"
        hidden={kind !== "issues"}
      />
      <div
        ref={settingsHost}
        className="workspace-main-pane workspace-settings-host shadcn-scope"
        hidden={kind !== "settings"}
      />
    </div>
  )
}
