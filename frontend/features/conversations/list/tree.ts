import {uiText} from "@/shared/i18n"
import type {Session} from "@/entities/conversations/catalog"
import type {ShortcutIcon} from "@/shared/ui/resource-icons"
import {conversationStatusMatches} from "@/entities/conversations/status"
import {conversationEnvironmentKey, conversationPathKey} from "@/shared/lib/workspace-identity"

type CollectionKind = "project" | "independent" | "cloud" | "nitra-assistant"
export const projectConversationPreview = 5
export const projectConversationStep = 5

export interface ConversationGroup {
  key: string
  name: string
  environment: string
  environmentName?: string
  href?: string
  icon?: ShortcutIcon
  identity?: string
  iconName?: string
  collection?: CollectionKind
  projectID?: string
  projectPath?: string
  containsSelection?: boolean
  running?: boolean
  waiting?: boolean
  failed?: boolean
  unread?: boolean
  collapsed: boolean
  total: number
  shown: number
  showContext: boolean
}
export type ConversationTreeRow = { key: string; group: ConversationGroup } & (
  { kind: "group" } | { kind: "session"; session: Session; projectName?: string } | { kind: "more"; showLess: boolean }
)
type NavigatorDirectory = {cwd: string; key: string; environment: string; environmentName?: string; name: string; projectID?: string; projectName?: string; projectRoot?: boolean; appearance?: ShortcutIcon}
export interface RailProject {
  group: ConversationGroup
  sessions: Session[]
  waiting: number
  focused: boolean
  appearance?: ShortcutIcon
}
interface TreeOptions {
  projects?: RailProject[]
  selected?: string | null
  selectedSession?: Session
  parallelSessions?: string[]
  reveal?: string | null
  limits: Record<string, number>
  collapsed: string[]
  filtered: boolean
  recent?: boolean
  showNitraAssistant?: boolean
  navigator?: {
    directories: NavigatorDirectory[]
    projectOrder?: string[]
  }
}

const sessionIdentity = (session: Session) => session.browser_key || conversationEnvironmentKey(session.environment_id || "local", session.id)
const projectGroupKey = (directory: NavigatorDirectory) => JSON.stringify([directory.environment, "project", directory.projectID || conversationPathKey(directory.cwd)])

export function conversationProjectOrder(directories: NavigatorDirectory[], saved: string[] = []) {
  const isNitra = (directory: NavigatorDirectory) => (directory.projectName || directory.name).trim().toLowerCase() === "nitra"
  const defaults = [...directories.filter(isNitra), ...directories.filter(directory => !isNitra(directory))]
  return [...new Set([...saved, ...defaults.map(projectGroupKey)])]
}

function projectBadgeAppearance(directory: NavigatorDirectory): ShortcutIcon {
  if (directory.appearance?.icon && directory.appearance.icon !== "auto") {
    return {icon: directory.appearance.icon, color: "theme"}
  }
  return {icon: "folder", color: "theme"}
}

export function conversationTree(sessions: Session[], options: TreeOptions): ConversationTreeRow[] {
  const visibleSessions = sessions.filter(session => !session.yolu_assistant)
  const recentRows = (): ConversationTreeRow[] => {
    const group = {key: "recent", name: "", environment: "", showContext: false, collapsed: false, total: visibleSessions.length, shown: visibleSessions.length}
    return visibleSessions.map(session => ({key: JSON.stringify(["recent", sessionIdentity(session)]), group, kind: "session", session, projectName: session.context?.project}))
  }
  if (options.recent && !options.projects) return recentRows()
  const parallelSet = new Set((options.parallelSessions || []).filter(Boolean))
  const isHighlighted = (session: Session) => {
    const id = sessionIdentity(session)
    return id === options.selected || parallelSet.has(id)
  }
  const groups = new Map<string, { group: ConversationGroup; sessions: Session[] }>()
  const filed = new Set<string>()
  const cloud = visibleSessions.filter(session => session.provider === "codex-cloud")
  for (const session of cloud) filed.add(sessionIdentity(session))
  const directories = options.navigator?.directories || []
  const projectGroups = new Map<string, {group: ConversationGroup; sessions: Session[]}>()
  let selectedInProject = false
  for (const directory of directories) {
    const {cwd, environment, projectID, projectName, projectRoot} = directory
    const path = conversationPathKey(cwd)
    const matchesDirectory = (session: Session) => {
      if (session.provider === "codex-cloud" || session.yolu_assistant) return false
      if ((session.environment_id || "local") !== environment) return false
      const owner = session.primary_project_id || session.terminal?.projectID || session.context?.projectID
      return owner ? owner === projectID && (!!projectRoot || conversationPathKey(session.cwd) === path) : conversationPathKey(session.cwd) === path
    }
    const matching = visibleSessions.filter(session => !filed.has(sessionIdentity(session)) && matchesDirectory(session))
      .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))
    for (const session of matching) filed.add(sessionIdentity(session))
    if (options.selectedSession && matchesDirectory(options.selectedSession)) selectedInProject = true
    if (!matching.length) continue
    const key = projectGroupKey(directory)
    const name = projectName || directory.name
    const href = projectID ? `#/projects/${encodeURIComponent(projectID)}` : undefined
    projectGroups.set(key, {group: {key, name, environment, environmentName:directory.environmentName, collapsed:options.collapsed.includes(key), total:0, shown:0, showContext:false,
      collection:"project", projectID, projectPath:cwd, href, icon:projectBadgeAppearance(directory), identity:projectID ? `project:${projectID}` : directory.key, iconName:directory.name,
      containsSelection:(options.selectedSession ? matchesDirectory(options.selectedSession) : false) || matching.some(isHighlighted)}, sessions:matching})
  }
  const appendCloudGroups = (checkHighlighted: (session: Session) => boolean) => {
    const byCloudEnv = new Map<string, {name: string; sessions: Session[]}>()
    for (const session of cloud) {
      const env = (session.cloud_environment || "").trim()
      const key = env ? `codex-cloud:${env}` : "codex-cloud"
      let bucket = byCloudEnv.get(key)
      if (!bucket) {
        bucket = {name: env || "Codex Cloud", sessions: []}
        byCloudEnv.set(key, bucket)
      }
      bucket.sessions.push(session)
    }
    const sortedCloud = [...byCloudEnv.entries()].map(([key, bucket]) => {
      bucket.sessions.sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))
      return [key, bucket] as const
    }).sort((a, b) => (b[1].sessions[0]?.updated_at || 0) - (a[1].sessions[0]?.updated_at || 0) || a[1].name.localeCompare(b[1].name))
    for (const [key, bucket] of sortedCloud) {
      groups.set(key, {
        group: {
          key, name: bucket.name, collection: "cloud", environment: "",
          containsSelection: bucket.sessions.some(checkHighlighted),
          collapsed: options.collapsed.includes(key), total: 0, shown: 0, showContext: false,
        },
        sessions: bucket.sessions,
      })
    }
  }
  if (options.navigator) {
    for (const key of conversationProjectOrder(directories, options.navigator.projectOrder)) {
      const project = projectGroups.get(key)
      if (!project) continue
      groups.set(key, project)
    }
    appendCloudGroups(isHighlighted)
    const independent = visibleSessions.filter(session => !filed.has(sessionIdentity(session)))
      .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))
    if (independent.length) {
      const key = "independent"
      const name = uiText("未绑定项目")
      groups.set(key, {group:{key, name, collection:"independent", environment:"", icon:{icon:"folder", color:"slate"}, identity:key, iconName:name,
        containsSelection:(options.selectedSession ? options.selectedSession.provider !== "codex-cloud" && !options.selectedSession.yolu_assistant && !selectedInProject : false) || independent.some(isHighlighted),
        collapsed:options.collapsed.includes(key), total:0, shown:0, showContext:true}, sessions:independent})
    }
  } else {
    for (const session of visibleSessions) {
      if (filed.has(sessionIdentity(session))) continue
      const environment = session.environment_id || "local"
      const projectID = session.primary_project_id || session.terminal?.projectID || session.context?.projectID
      const key = projectID ? JSON.stringify([environment,"project",projectID]) : "independent"
      let entry = groups.get(key)
      if (!entry) {
        entry = {group:{key,name:projectID ? (session.context?.project || uiText("未绑定项目")) : uiText("未绑定项目"),environment:projectID ? environment : "",environmentName:projectID ? session.environment_name : undefined,
          collapsed:options.collapsed.includes(key),total:0,shown:0,showContext:!projectID},sessions:[]}
        groups.set(key,entry)
      }
      entry.sessions.push(session)
    }
    appendCloudGroups(session => sessionIdentity(session) === options.selected)
  }
  const rows: ConversationTreeRow[] = []
  const revealed = options.reveal && [...groups.values()].find(({sessions}) =>
    sessions.some(session => sessionIdentity(session) === options.reveal))
  for (const { group, sessions } of groups.values()) {
    group.running = sessions.some(session => conversationStatusMatches(session, "running"))
    group.waiting = sessions.some(session => conversationStatusMatches(session, "waiting"))
    group.failed = sessions.some(session => session.chat_status === "failed" || !!session.error)
    group.unread = sessions.some(session => conversationStatusMatches(session, "unread"))
    options.projects?.push({
      group, sessions, appearance:group.icon,
      waiting:sessions.filter(item => conversationStatusMatches(item,"waiting")).length,
      focused:sessions.some(item => sessionIdentity(item) === options.selected),
    })
    if (options.recent) continue
    if (revealed && revealed.group === group) group.collapsed = false
    const limit = options.limits[group.key] || projectConversationPreview
    const preview = new Set(sessions.filter(session => {
      const identity = sessionIdentity(session)
      return identity === options.selected || parallelSet.has(identity) || identity === options.reveal || conversationStatusMatches(session, "running")
    }))
    const previewSize = Math.max(projectConversationPreview, preview.size)
    const showAll = options.filtered
    if (!showAll) {
      for (const session of sessions) {
        if (preview.size >= limit) break
        preview.add(session)
      }
    }
    const visible = showAll ? sessions : sessions.filter(session => preview.has(session))
    group.total = sessions.length
    group.shown = visible.length
    group.showContext = group.collection === "independent" || new Set(sessions.map(session => conversationPathKey(session.cwd))).size > 1
    rows.push({ key: JSON.stringify(["group", group.key]), kind: "group", group })
    if (group.collapsed) continue
    for (const session of visible) rows.push({ key: JSON.stringify(["session", group.key, sessionIdentity(session)]), kind: "session", group, session })
    const showLess = !showAll && visible.length > previewSize
    if (visible.length < sessions.length || showLess) rows.push({ key: JSON.stringify(["more", group.key]), kind: "more", group, showLess })
  }
  return options.recent ? recentRows() : rows
}
