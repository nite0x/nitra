import {useEffect, useMemo, useRef, useState} from "react"
import {projectsPageUI} from "@/app/bridge/projects-page"
import {taskPagesUI} from "@/app/bridge/task-pages"
import {createAPIClient} from "@/core/api-client"
import type {PageMessage, PageSnapshot} from "@/core/page-protocol"
import type {Project} from "@/entities/projects/model"
import type {TaskPageContext} from "@/entities/tasks/model"
import {uiText} from "@/shared/i18n"
import {conversationEnvironmentKey} from "@/shared/lib/workspace-identity"
import {resourceSnapshot, validResourceRoute} from "./registry"
import type {RightPanelTab} from "./types"

export function isDirectTaskOrIssueTab(kind: RightPanelTab["kind"]): boolean {
  return kind === "task" || kind === "issue" || kind === "issue-list"
}

export function isDirectProjectTab(kind: RightPanelTab["kind"]): boolean {
  return (
    kind === "project" ||
    kind === "project-list" ||
    kind === "worktree" ||
    kind === "project-git" ||
    kind === "project-worktrees"
  )
}

export interface DirectResourcePageProps {
  tab: RightPanelTab
  active: boolean
  onCloseTab: (tabId: string) => void
  onPageOpen: (message: Extract<PageMessage, {type: "workhub:page-open"}>) => void
  onConversationsOpen?: (message: Extract<PageMessage, {type: "workhub:conversations-open"}>) => void
  onPageState: (tabId: string, snapshot: PageSnapshot) => void
}

const projectCache = new Map<string, Project[]>()

export function DirectResourcePage(props: DirectResourcePageProps) {
  const container = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  latest.current = props
  const {tab, active} = props
  const isTask = tab.kind === "task"
  const isProject = isDirectProjectTab(tab.kind)
  const initialRoute = resourceSnapshot(tab).route
  const [route, setRoute] = useState(initialRoute)
  const titleRef = useRef(tab.title)
  titleRef.current = tab.title
  const routeRef = useRef(route)
  routeRef.current = route
  const [projects, setProjects] = useState<Project[]>(() => projectCache.get(tab.environment) || [])

  useEffect(() => {
    setRoute(initialRoute)
  }, [initialRoute])

  const request = useMemo(
    () =>
      createAPIClient({
        token: document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content || "",
        context: () => ({environment: tab.environment, revision: 0}),
        read: (path, options) => fetch(path, options),
        text: uiText,
      }),
    [tab.environment],
  )

  useEffect(() => {
    if (!active || isProject) return
    const abort = new AbortController()
    void request<{projects?: Project[]}>("/api/state", {signal: abort.signal})
      .then((data) => {
        if (abort.signal.aborted || !Array.isArray(data?.projects)) return
        projectCache.set(tab.environment, data.projects)
        setProjects(data.projects)
      })
      .catch(() => {
        /* Keep cached projects if state refresh fails. */
      })
    return () => abort.abort()
  }, [active, isProject, request, tab.environment])

  useEffect(() => {
    const node = container.current
    if (!node) return
    if (isProject) {
      projectsPageUI.renderProjectsPage(node, {
        active,
        route,
        environment: tab.environment,
        surface: "side",
        initialViewState: tab.viewState,
        onNavigate(nextRoute, nextEnv) {
          const same = validResourceRoute(latest.current.tab, nextRoute)
          if (same && (!nextEnv || nextEnv === tab.environment)) {
            setRoute(same)
            latest.current.onPageState(tab.id, {
              route: same,
              environment: tab.environment,
              title: titleRef.current,
            })
            return
          }
          latest.current.onPageOpen({
            type: "workhub:page-open",
            snapshot: {route: nextRoute, environment: nextEnv || tab.environment},
          })
        },
        onPageOpen(message) {
          latest.current.onPageOpen(message)
        },
        onTitleChange(nextTitle) {
          if (!nextTitle || nextTitle === titleRef.current) return
          titleRef.current = nextTitle
          latest.current.onPageState(tab.id, {
            route: routeRef.current,
            environment: tab.environment,
            title: nextTitle,
          })
        },
        onViewStateChange(resourceView) {
          latest.current.onPageState(tab.id, {
            route: routeRef.current,
            environment: tab.environment,
            title: titleRef.current,
            resourceView,
          })
        },
      })
      return
    }
    const conversationSnapshot = (id: string): PageSnapshot => ({
      route: "/sessions",
      environment: tab.environment,
      title: uiText("对话"),
      conversation: {
        scope: {kind: "all"},
        selected: conversationEnvironmentKey(tab.environment, id),
        pane: "detail",
      },
    })
    const context: TaskPageContext = {
      request,
      environment: tab.environment,
      route,
      active,
      surface: "side",
      projects,
      closeResource: () => latest.current.onCloseTab(tab.id),
      publishTitle(nextTitle) {
        if (!nextTitle || nextTitle === titleRef.current) return
        titleRef.current = nextTitle
        latest.current.onPageState(tab.id, {
          route: routeRef.current,
          environment: tab.environment,
          title: nextTitle,
        })
      },
      navigate(nextRoute) {
        const same = validResourceRoute(latest.current.tab, nextRoute)
        if (same) {
          setRoute(same)
          latest.current.onPageState(tab.id, {
            route: same,
            environment: tab.environment,
            title: titleRef.current,
          })
          return
        }
        latest.current.onPageOpen({
          type: "workhub:page-open",
          snapshot: {route: nextRoute, environment: tab.environment},
        })
      },
      openConversation(id, options) {
        const snapshot = conversationSnapshot(id)
        const dockResource = options?.dockTask
          ? {
              route: `/tasks/${options.dockTask.id}`,
              environment: tab.environment,
              title: options.dockTask.title || uiText("任务"),
            }
          : undefined
        latest.current.onPageOpen({
          type: "workhub:page-open",
          snapshot,
          ...(options?.placement ? {placement: options.placement} : {}),
          ...(dockResource ? {dockResource} : {}),
        })
      },
      openTaskWorkspace(task, conversationIds) {
        const uniqueIds = [...new Set((conversationIds || []).filter(Boolean))]
        if (!uniqueIds.length) return
        latest.current.onConversationsOpen?.({
          type: "workhub:conversations-open",
          snapshots: uniqueIds.map(conversationSnapshot),
          dockResource: {
            route: `/tasks/${task.id}`,
            environment: tab.environment,
            title: task.title || uiText("任务"),
          },
        })
      },
      dockInSidePanel(nextRoute, title) {
        latest.current.onPageOpen({
          type: "workhub:page-open",
          snapshot: {route: nextRoute, environment: tab.environment, ...(title ? {title} : {})},
          target: "side",
        })
      },
      openInMainPage(nextRoute, title) {
        latest.current.onPageOpen({
          type: "workhub:page-open",
          snapshot: {route: nextRoute, environment: tab.environment, ...(title ? {title} : {})},
          target: "main",
        })
      },
    }
    if (isTask) taskPagesUI.renderTaskPage(node, context)
    else taskPagesUI.renderIssuePage(node, context)
  }, [active, isProject, isTask, projects, request, route, tab.environment, tab.id, tab.viewState])

  useEffect(() => {
    const node = container.current
    if (!node) return
    return () => {
      if (isProject) projectsPageUI.unmountProjectsPage(node)
      else if (isTask) taskPagesUI.unmountTaskPage(node)
      else taskPagesUI.unmountIssuePage(node)
    }
  }, [isProject, isTask])

  return (
    <div
      ref={container}
      className={
        isProject
          ? "resource-direct-host workspace-projects-host shadcn-scope"
          : "resource-direct-host task-page-root shadcn-scope"
      }
      data-resource-direct={isProject ? "projects" : isTask ? "tasks" : "issues"}
    />
  )
}
