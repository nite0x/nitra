import type {APIOptions} from "@/core/api-client"
import type {Project} from "@/entities/projects/model"

export type ResourceRequest = <T>(path: string, input?: APIOptions) => Promise<T>
export interface TaskPageContext {
  request: ResourceRequest
  environment: string
  route: string
  active: boolean
  surface?: "main" | "side"
  projects: Project[]
  closeResource?: () => void
  publishTitle?: (title: string) => void
  navigate: (route: string) => void
  openConversation: (id: string, options?: {placement?: "current" | "split"; dockTask?: {id: string; title: string}}) => void
  openTaskWorkspace?: (task: {id: string; title: string}, conversationIds: string[]) => void
  dockInSidePanel?: (route: string, title?: string) => void
  openInMainPage?: (route: string, title?: string) => void
}
export interface Task {
  id: string
  parent_id?: string
  title: string
  objective: string
  acceptance_criteria: string[]
  status: string
  stage: string
  archived: boolean
  revision: number
  created_at: string
  updated_at: string
  completed_at?: string
}
export interface TaskPlan {
  id: string
  version: number
  text: string
  confirmed: boolean
  subtasks?: {title: string; objective: string; acceptance_criteria: string[]; depends_on?: number[]}[]
  created_at: string
}
export interface TaskAssignment {
  provider: string
  profile?: string
  permission?: string
  model?: string
  worktree_path?: string
}
export interface TaskSnapshot {
  id: string
  task_id?: string
  issue_id: string
  title: string
  description: string
  identifier: string
  content_hash: string
  source_updated_at: string
  created_at: string
  changed: boolean
  current_title?: string
  current_description?: string
}
export interface TaskRun {
  id: string
  task_id: string
  request_id: string
  conversation_id: string
  provider: string
  status: string
  purpose: string
  error?: string
  cwd?: string
  started_at: string
  ended_at?: string
  context_hash?: string
}
export interface TaskArtifact {
  id: string
  kind: string
  title: string
  uri: string
  summary: string
  verified: boolean
  task_id?: string
  created_at: string
}
export interface TaskDelivery {
  id: string
  issue_id: string
  status: string
  comment: string
  error?: string
  created_at: string
}
export interface TaskContext {
  task: Task
  parent?: Task
  issues: {issue_id: string; identifier: string; title: string; url: string; status: string}[]
  requirements: TaskSnapshot[]
  plan?: TaskPlan
  active_plan?: TaskPlan
  subtasks: Task[]
  dependencies: Task[]
  projects: Project[]
  worktrees: {project_id: string; path: string; mode: string}[]
  assignment?: TaskAssignment
  conversations: {conversation_id: string; name: string; provider: string}[]
  runs: TaskRun[]
  artifacts: TaskArtifact[]
  memory_refs: {memory_id: string; title: string}[]
  acceptance: {id: string; accepted: boolean; summary: string; created_at: string}[]
  events: {id: number; kind: string; message: string; created_at: string}[]
  deliveries: TaskDelivery[]
}
