import type {PageSnapshot} from "@/core/page-protocol"
export type AssistantProvider = "codex" | "agy" | "cursor" | "opencode" | "pi"

export type MemoryCategory = "preference" | "goal" | "workflow" | "fact" | "project_note"

export interface ProactiveConfig {
  session_completion: boolean
  approval_stalled: boolean
  dirty_worktree: boolean
  daily_briefing: boolean
  briefing_time?: string
}

export interface AssistantProfile {
  provider: AssistantProvider
  model?: string
  reasoning_effort?: string
  active_segment_id?: string
  proactive: ProactiveConfig
  last_read_item_id: number
  unread_count: number
  memory_count: number
  updated_at: number
}

export interface ToolActivity {
  id?: string
  name: string
  status: string
  summary?: string
}

export interface MemoryUpdateRef {
  id: number
  action: "created" | "updated" | "deleted"
  title: string
  category?: string
}

export interface ActionProposal {
  id: string
  action: string
  status: "pending" | "confirmed" | "rejected" | "failed"
  title: string
  summary?: string
  arguments?: Record<string, unknown>
  result_url?: string
  error?: string
}

export interface DispatchState {
  delegation_id?: string
  linked?: boolean
  title?: string
  mode?: "investigate" | "edit"
  evidence?: string
  baseline?: string
  verification?: string
  references?: string
  acceptance?: string
  stage?: string
  round?: number
  run_id?: string
  turn_id?: string
  started_at?: number
  worktree_id?: string
  session_id: string
  environment_id?: string
  project_id?: string
  project_name?: string
  directory?: string
  branch?: string
  provider?: string
  status: string
  summary?: string
  open_url?: string
}

export interface ProactiveAlert {
  rule_kind: string
  severity?: string
  title: string
  open_url?: string
}

export interface TimelinePayload {
  provider?: string
  model?: string
  status?: string
  error?: string
  tools?: ToolActivity[]
  memory_updates?: MemoryUpdateRef[]
  proposal?: ActionProposal
  dispatch?: DispatchState
  group?: DispatchGroup
  alert?: ProactiveAlert
}

export interface TimelineItem {
  id: number
  segment_id?: string
  kind:
    | "user_message"
    | "assistant_reply"
    | "proactive_alert"
    | "briefing"
    | "action_proposal"
    | "dispatch_card"
    | "topic_divider"
  content: string
  payload: TimelinePayload
  created_at: number
  updated_at: number
}

export interface PersonalMemory {
  id: number
  topic_key?: string
  category: MemoryCategory
  title: string
  content: string
  pinned: boolean
  excluded?: boolean
  source: "auto" | "manual"
  source_item_id?: number
  created_at: number
  updated_at: number
}

export interface AssistantWatch {
  id: string
  kind: string
  title: string
  config: Record<string, unknown>
  status: string
  next_run_at?: number
  last_triggered_at?: number
  created_at: number
  updated_at: number
}

export interface AssistantLiveState {
  approval?: import("@/entities/conversations/approval").Approval
  dispatch_revision?: number
  revision: number
  busy: boolean
  status: string
  provider: AssistantProvider
  model?: string
  active_item_id?: number
  stream_text?: string
  tools?: ToolActivity[]
  memory_updates?: MemoryUpdateRef[]
  error?: string
  unread_count: number
  memory_count: number
  latest_item_id?: number
}

export interface AssistantStateResponse {
  profile: AssistantProfile
  live: AssistantLiveState
  items: TimelineItem[]
  has_more: boolean
  watches: AssistantWatch[]
}

export interface ProviderModelOption {
  model: string
  displayName?: string
  defaultReasoningEffort?: string
}

export interface AssistantPageContext {
  active: boolean
  csrfToken: string
  openProject?: (projectId: string, directory?: string, environment?: string) => void
  openPage?: (message: {snapshot: PageSnapshot; placement?: "current" | "split"}) => void
  previewSession?: (host: HTMLElement, dispatch: DispatchState, close: () => void) => () => void
  openSession?: (sessionId: string, environment?: string) => void
  openTask?: (taskId: string) => void
  onDispatch?: () => void
  onUnreadChange?: (count: number) => void
}

export interface DispatchGroup {
  id: string
  title: string
  status: string
  summary?: string
  steps: {
    id: string
    title: string
    status: string
    stage: string
    agent: string
    attempt: number
    error?: string
    dispatch?: DispatchState
  }[]
}

export interface AssistantAccess {
  history: boolean
  delegate: boolean
  edit: boolean
  memory: boolean
  auto_memory: boolean
  all_projects: boolean
  projects: string[]
  once: string[]
  active?: string[]
  feedback: string
  bound: string
}

export interface AccessResponse {
  access: AssistantAccess
  projects: {id: string; name: string; environment_id: string; path: string}[]
  links: DispatchState[]
}
