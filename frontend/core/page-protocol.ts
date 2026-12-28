export interface ResourceViewState {
  listMode?: "list" | "card"
  missingExpanded?: boolean
  search?: string
  filter?: string
  sort?: string
  scrollTop?: number
  expanded?: string[]
}

export function sanitizeResourceViewState(value: unknown): ResourceViewState | undefined {
  if (!record(value)) return undefined
  // Keep optional view metadata small enough for the shared 64 KiB layout
  // envelope; oversized collections must never prevent tab/layout persistence.
  let expandedBudget = 1024
  const expanded = Array.isArray(value.expanded) ? value.expanded.filter(string).filter(path => {
    expandedBudget -= 4
    for (const character of path) {
      const code = character.charCodeAt(0)
      expandedBudget -= code < 0x80 ? 1 : code < 0x800 ? 2 : character.length === 2 ? 4 : 3
    }
    return expandedBudget >= 0
  }).slice(0, 40) : undefined
  return {
    ...(value.listMode === "list" || value.listMode === "card" ? {listMode:value.listMode} : {}),
    ...(typeof value.missingExpanded === "boolean" ? {missingExpanded:value.missingExpanded} : {}),
    ...(string(value.search) ? {search: value.search.slice(0, 128)} : {}),
    ...(string(value.filter) && ["all", "dirty", "error", "running", "missing", "active", "clean", "issues"].includes(value.filter) ? {filter: value.filter} : {}),
    ...(string(value.sort) && ["recent", "name", "changes"].includes(value.sort) ? {sort: value.sort} : {}),
    ...(typeof value.scrollTop === "number" && Number.isFinite(value.scrollTop) ? {scrollTop: Math.max(0, Math.min(10000000, value.scrollTop))} : {}),
    ...(expanded ? {expanded} : {}),
  }
}

// The host owns navigation and pane placement. Readers own drafts, selection
// restoration and subscriptions. Runtime/provider state remains on the backend.
// A one-shot, in-memory destination. Never persist an operation or provider
// payload in a navigation snapshot or a saved pane group.
export interface RunFocus {
  preview?: boolean
  environment: string
  session: string
  run: string
  turn?: string
  request?: string
  intent: "active" | "result" | "review" | "details" | "continue"
  edge?: "left" | "right" | "top" | "bottom"
}
export type OpenRunResource = (snapshot: PageSnapshot, focus?: RunFocus) => void

export interface AssistantHostContext {
  runQuery?: {
    references: () => string
    summary?: {text: string; consume: () => void}
  }
  active: boolean
  csrfToken: string
  openProject?: (projectId: string, directory?: string, environment?: string) => void
  openPage?: (message: {snapshot: PageSnapshot; placement?: "current" | "split"}) => void
  openSession?: (sessionId: string, environment?: string, run?: string) => void
  openTask?: (taskId: string) => void
  onDispatch?: () => void
  onUnreadChange?: (count: number) => void
}

export interface PageSnapshot {
  route: string
  resourceView?: ResourceViewState
  environment?: string
  title?: string
  kind?: string
  conversation?: {draftId?: string; selected?: string | null; creating?: boolean; creatingNitraAssistant?: boolean; draftExecution?: "local" | "cloud"; historyAnchor?: string; scope?: object; directory?: string; creationDirectory?: string; environmentFilter?: string; pane?: string; session?: unknown; creationBindings?: unknown; creationLocalDirectories?: unknown} | null
  terminal?: {id?: string; cwd?: string; projectID?: string; sessionID?: string; bindingID?: string}
  file?: {cwd: string; path?: string; projectId?: string; sessionId?: string; bindingId?: string; line?: number; git?: boolean; mode?: 'all' | 'working' | 'index'}
  context?: string
  draftTitle?: string
  status?: string
  sessionEnvironment?: string
}
export interface ProjectDragContext {
  id: string
  cwd: string
  environment: string
  name: string
}
export interface PageMessages {
  'workhub:page-ready': object
  'workhub:page-restored': object
  'workhub:page-focus': object
  'workhub:page-closing': object
  'workhub:page-navigation': object
  'workhub:global-search': object
  'workhub:terminals-changed': object
  'workhub:page-state': {snapshot: PageSnapshot}
  'workhub:page-open': {snapshot: PageSnapshot; placement?: 'current' | 'split'; create?: boolean; target?: 'main' | 'side'; dockResource?: PageSnapshot}
  'workhub:conversations-open': {snapshots: PageSnapshot[]; dockResource?: PageSnapshot}
  'workhub:conversation-select': {snapshot: PageSnapshot; initial?: boolean}
  'workhub:conversation-add': {snapshot: PageSnapshot}
  'workhub:conversation-kind': {snapshot: PageSnapshot; kind: 'ui' | 'terminal' | 'cloud'}
  'workhub:page-restore': {snapshot: PageSnapshot; active: boolean}
  'workhub:page-active': {active: boolean}
  'workhub:page-pane': {split: boolean; shared?: boolean}
  'workhub:page-pane-command': {command: 'close' | 'zoom' | 'split-left' | 'split-right' | 'split-up' | 'split-down'}
  'workhub:page-pane-drag': {phase: 'start' | 'move' | 'end' | 'cancel'; clientX?: number; clientY?: number}
  'workhub:conversation-drag': {phase: 'start' | 'move' | 'end' | 'cancel'; snapshot?: PageSnapshot; clientX?: number; clientY?: number}
  'workhub:project-drag': {phase: 'start' | 'move' | 'end' | 'cancel'; project?: ProjectDragContext; clientX?: number; clientY?: number}
  'workhub:conversation-missing': {sessionId: string; environment?: string}
  'workhub:assistant-unread': {count: number}
  'workhub:navigation-modal': {open: boolean}
  'workhub:navigation-route': {route: string}
  'workhub:page-navigate': {route: string}
  'workhub:page-chrome': {chrome: {left: number; top: number}}
  'workhub:parallel-layout': {split?: boolean; focused?: boolean; zoomed?: boolean; compact?: boolean; canZoom?: boolean; canSplit?: boolean; canSplitRight?: boolean; canSplitDown?: boolean; canSplitLeft?: boolean; canSplitUp?: boolean; canClose?: boolean}
  'workhub:conversation-group': {sessions: (string | null | undefined)[]; selected?: string | null; target?: PageSnapshot; targetTitle?: string; full?: boolean; split?: boolean; canSplit?: boolean; listWidth?: number; autoSelect?: boolean; createdConversation?: boolean}
}
export type PageMessage = {[K in keyof PageMessages]: {type: K} & PageMessages[K]}[keyof PageMessages]
type RecordValue = Record<string, unknown>
const record = (value: unknown): value is RecordValue => !!value && typeof value === 'object' && !Array.isArray(value)
const optional = (value: unknown, test: (value: unknown) => boolean) => value === undefined || test(value)
const string = (value: unknown): value is string => typeof value === 'string'
const bool = (value: unknown) => typeof value === 'boolean'
const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value)
const route = (value: unknown) => string(value) && /^\/(assistant|projects(?:\/[\w-]+(?:\/(?:git|worktrees))?)?|sessions|files|terminals|settings|runs|issues(?:\/[\w-]+)?|tasks\/[\w-]+)(?:\?[^#]*)?$/.test(value)

export function isPageSnapshot(value: unknown): value is PageSnapshot {
  if (!record(value) || !route(value.route) || !optional(value.environment, string) || !optional(value.title, string)) return false
  if (value.file !== undefined) {
    const file = value.file
    if (!record(file) || !string(file.cwd) || !file.cwd.trim() || !['path', 'projectId', 'sessionId', 'bindingId'].every(key => optional(file[key], string))
      || !optional(file.line, v => typeof v === 'number' && Number.isSafeInteger(v) && v > 0) || !optional(file.git, bool)
      || !optional(file.mode, v => v === 'all' || v === 'working' || v === 'index') || !(file.projectId || file.sessionId)) return false
  }
  if (value.route === '/files' && value.file === undefined) return false
  if (value.conversation != null) {
    const view = value.conversation
    if (!record(view) || !optional(view.draftId, string) || !optional(view.selected, v => v === null || string(v)) || !optional(view.creating, bool) || !optional(view.creatingNitraAssistant, bool) || !optional(view.draftExecution, v => v === 'local' || v === 'cloud')) return false
    if (!optional(view.historyAnchor, v => string(v) && v.length <= 2000)) return false
    if (view.scope !== undefined && (!record(view.scope) || !['all', 'project', 'directory'].includes(String(view.scope.kind)))) return false
  }
  const terminal = value.terminal
  return terminal === undefined || record(terminal) && ['id', 'cwd', 'projectID', 'sessionID', 'bindingID'].every(key => optional(terminal[key], string))
}

// Validate at both receiving boundaries, after origin/source checks. Unknown
// message types are ignored, so independent terminal/readers can evolve safely.
export function readPageMessage(value: unknown): PageMessage | null {
  if (!record(value) || !string(value.type)) return null
  const snapshot = () => isPageSnapshot(value.snapshot)
  let valid = false
  switch (value.type) {
    case 'workhub:page-ready': case 'workhub:page-restored': case 'workhub:page-focus':
    case 'workhub:page-closing': case 'workhub:page-navigation': case 'workhub:global-search': case 'workhub:terminals-changed': valid = true; break
    case 'workhub:page-state': case 'workhub:conversation-add': valid = snapshot(); break
    case 'workhub:conversation-select': valid = snapshot() && optional(value.initial, bool); break
    case 'workhub:page-open': valid = snapshot() && optional(value.placement, v => v === 'current' || v === 'split') && optional(value.create, bool) && optional(value.target, v => v === 'main' || v === 'side') && optional(value.dockResource, isPageSnapshot); break
    case 'workhub:conversations-open': valid = Array.isArray(value.snapshots) && value.snapshots.length > 0 && value.snapshots.length <= 6 && value.snapshots.every(isPageSnapshot) && optional(value.dockResource, isPageSnapshot); break
    case 'workhub:conversation-kind': valid = snapshot() && (value.kind === 'ui' || value.kind === 'terminal' || value.kind === 'cloud'); break
    case 'workhub:page-restore': valid = snapshot() && bool(value.active); break
    case 'workhub:page-active': valid = bool(value.active); break
    case 'workhub:page-pane': valid = bool(value.split) && optional(value.shared, bool); break
    case 'workhub:page-pane-command': valid = ['close', 'zoom', 'split-left', 'split-right', 'split-up', 'split-down'].includes(String(value.command)); break
    case 'workhub:page-pane-drag': valid = ['start', 'move', 'end', 'cancel'].includes(String(value.phase)) && optional(value.clientX, finite) && optional(value.clientY, finite); break
    case 'workhub:conversation-drag': valid = ['start', 'move', 'end', 'cancel'].includes(String(value.phase)) && optional(value.snapshot, isPageSnapshot) && optional(value.clientX, finite) && optional(value.clientY, finite); break
    case 'workhub:project-drag': valid = ['start', 'move', 'end', 'cancel'].includes(String(value.phase))
      && (value.phase !== 'start' || record(value.project))
      && optional(value.project, project => record(project) && ['id', 'cwd', 'environment', 'name'].every(key => string(project[key]) && project[key].trim().length > 0))
      && optional(value.clientX, finite) && optional(value.clientY, finite); break
    case 'workhub:conversation-missing': valid = string(value.sessionId) && optional(value.environment, string); break
    case 'workhub:assistant-unread': valid = finite(value.count); break
    case 'workhub:navigation-modal': valid = bool(value.open); break
    case 'workhub:navigation-route': case 'workhub:page-navigate': valid = route(value.route); break
    case 'workhub:page-chrome': valid = record(value.chrome) && finite(value.chrome.left) && finite(value.chrome.top); break
    case 'workhub:parallel-layout': valid = ['focused', 'zoomed', 'compact', 'canZoom', 'canSplit', 'canSplitRight', 'canSplitDown', 'canSplitLeft', 'canSplitUp', 'canClose', 'split'].every(key => optional(value[key], bool)); break
    case 'workhub:conversation-group': valid = Array.isArray(value.sessions) && value.sessions.every(v => v == null || string(v))
      && optional(value.selected, v => v === null || string(v)) && optional(value.targetTitle, string) && optional(value.target, isPageSnapshot)
      && optional(value.listWidth, finite) && ['full', 'split', 'canSplit', 'autoSelect', 'createdConversation'].every(key => optional(value[key], bool)); break
  }
  return valid ? value as unknown as PageMessage : null
}

export function postPageMessage<K extends keyof PageMessages>(target: Pick<Window, 'postMessage'>, origin: string, type: K, detail: PageMessages[K]) {
  const message = {type, ...detail}
  if (!readPageMessage(message)) throw new TypeError(`Invalid page message: ${type}`)
  target.postMessage(message, origin)
}
