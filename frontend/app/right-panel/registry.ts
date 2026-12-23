import type {PageSnapshot} from "@/core/page-protocol"
import {uiText} from "@/shared/i18n"
import type {ResourceKind, RightPanelTab, RightPanelTabInput} from "./types"

export function normalizeResourcePath(value: string): string {
  const path = value.replace(/\\/g, "/")
  const prefix = path.startsWith("//") ? "//" : path.startsWith("/") ? "/" : ""
  const parts: string[] = []
  for (const part of path.split("/")) {
    if (!part || part === ".") continue
    if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop()
    else if (part !== ".." || !prefix) parts.push(part)
  }
  return prefix + parts.join("/")
}

type ResourceReference = Pick<RightPanelTab, "kind" | "cwd" | "path" | "projectId" | "mode" | "sessionId" | "bindingId" | "resourceId">
interface ResourceDefinition {
  view: "files" | "page"
  title: () => string
  defaultWidth: number
  valid: (input: RightPanelTabInput) => boolean
  identity: (input: ResourceReference) => string[]
  route?: (input: ResourceReference) => string
}
const projectValid = (input: RightPanelTabInput) => typeof input.projectId === "string" && /^[\w-]+$/.test(input.projectId)
const directoryRoute = (input: ResourceReference) => input.cwd ? `?${new URLSearchParams({directory: input.cwd})}` : ""
const projectRoute = (input: ResourceReference) => `/projects/${input.projectId}`

// Identity, rendering and suggested geometry are registered together. Business
// records remain in the existing feature controllers, never in tab metadata.
export const resourceRegistry: Record<ResourceKind, ResourceDefinition> = {
  file: {
    view: "files", title: () => uiText("文件预览"), defaultWidth: 500,
    valid: input => !!input.cwd?.trim() && !!(input.projectId || input.sessionId),
    identity: input => {
      const cwd = normalizeResourcePath(input.cwd)
      const path = input.path ? normalizeResourcePath(/^(?:\/|[a-z]:[\\/])/i.test(input.path) ? input.path : `${cwd}/${input.path}`) : ""
      // Access references remain available to the backend, but conversation
      // membership does not define the identity of a file in a checkout.
      return [cwd, path, path ? input.mode || "all" : input.mode && input.mode !== "all" ? "changes" : "all"]
    },
  },
  "project-list": {view: "page", title: () => uiText("项目"), defaultWidth: 620, valid: () => true, identity: () => [], route: () => "/projects"},
  project: {view: "page", title: () => uiText("项目"), defaultWidth: 680, valid: projectValid, identity: input => [input.projectId || ""], route: projectRoute},
  worktree: {view: "page", title: () => uiText("工作目录"), defaultWidth: 680, valid: input => projectValid(input) && !!input.cwd?.trim(), identity: input => [input.projectId || "", normalizeResourcePath(input.cwd)], route: input => projectRoute(input) + directoryRoute(input)},
  "project-git": {view: "page", title: () => uiText("Git 操作 · 分支管理"), defaultWidth: 760, valid: projectValid, identity: input => [input.projectId || "", normalizeResourcePath(input.cwd)], route: input => `${projectRoute(input)}/git${input.cwd ? `?${new URLSearchParams({path:input.cwd})}` : ""}`},
  "project-worktrees": {view: "page", title: () => uiText("工作目录"), defaultWidth: 680, valid: projectValid, identity: input => [input.projectId || "", normalizeResourcePath(input.cwd)], route: input => `${projectRoute(input)}/worktrees${directoryRoute(input)}`},
  "issue-list": {view: "page", title: () => "Issues", defaultWidth: 620, valid: () => true, identity: () => [], route: () => "/issues"},
  issue: {view: "page", title: () => "Issue", defaultWidth: 680, valid: input => typeof input.resourceId === "string" && /^[\w-]+$/.test(input.resourceId), identity: input => [input.resourceId || ""], route: input => `/issues/${input.resourceId}`},
  task: {view: "page", title: () => uiText("任务"), defaultWidth: 760, valid: input => typeof input.resourceId === "string" && /^[\w-]+$/.test(input.resourceId), identity: input => [input.resourceId || ""], route: input => `/tasks/${input.resourceId}`},
}

export function isResourceKind(value: unknown): value is ResourceKind {
  return typeof value === "string" && Object.hasOwn(resourceRegistry, value)
}

export function resourceSnapshot(tab: RightPanelTab): PageSnapshot {
  return {route: tab.route || resourceRegistry[tab.kind].route?.(tab) || "/files", environment: tab.environment, title: tab.title, resourceView: tab.viewState}
}

export function resourceFromSnapshot(snapshot: PageSnapshot): RightPanelTabInput | null {
  const [route, query] = snapshot.route.split("?")
  const base = {environment: snapshot.environment, title: snapshot.title, cwd: "", route: snapshot.route}
  if (route === "/files" && snapshot.file) return {...base, ...snapshot.file, kind: "file"}
  if (route === "/projects") return {...base, kind: "project-list"}
  if (route === "/issues") return {...base, kind: "issue-list"}
  const taskIssue = route.match(/^\/(issues|tasks)\/([\w-]+)$/)
  if (taskIssue) return {...base, kind: taskIssue[1] === "tasks" ? "task" : "issue", resourceId: taskIssue[2]}
  const match = route.match(/^\/projects\/([\w-]+)(?:\/(git|worktrees))?$/)
  if (!match) return null
  const params = new URLSearchParams(query)
  const cwd = (match[2] === "git" ? params.get("path") : null) || params.get("directory") || ""
  return {...base, cwd, projectId: match[1], kind: match[2] === "git" ? "project-git" : match[2] === "worktrees" ? "project-worktrees" : cwd ? "worktree" : "project"}
}


export function validResourceRoute(tab: ResourceReference, route: unknown): string | undefined {
  if (tab.kind === "file" || typeof route !== "string" || route.length > 4096) return undefined
  const parsed = resourceFromSnapshot({route})
  if (!parsed || parsed.kind !== tab.kind) return undefined
  return JSON.stringify(resourceRegistry[tab.kind].identity({...parsed, kind: tab.kind})) === JSON.stringify(resourceRegistry[tab.kind].identity(tab)) ? route : undefined
}
