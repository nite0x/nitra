import type {ResourceViewState} from "@/core/page-protocol"

export type ResourceKind = "file" | "project-list" | "project" | "worktree" | "project-git" | "project-worktrees" | "issue-list" | "issue" | "task"
export type ResourceDisplayMode = "side" | "expanded" | "focus"

export type RightPanelFileMode = "all" | "working" | "index"

export interface RightPanelTab {
  id: string
  kind: ResourceKind
  environment: string
  title: string
  cwd: string
  route?: string
  path?: string
  resourceId?: string
  projectId?: string
  sessionId?: string
  bindingId?: string
  line?: number
  git?: boolean
  mode?: RightPanelFileMode
  viewState?: ResourceViewState
  pinned?: boolean
  lastAccessedAt?: number
  /** Monotonic counter bumped when jumping to a line in an already-open tab. */
  version?: number
}

export interface RightPanelTabInput {
  kind?: ResourceKind
  environment?: string
  title?: string
  cwd: string
  route?: string
  path?: string
  resourceId?: string
  projectId?: string
  sessionId?: string
  bindingId?: string
  line?: number
  git?: boolean
  mode?: RightPanelFileMode
}

export interface RightPanelState {
  open: boolean
  width: number
  docked?: boolean
  focusReturnMode?: "side" | "expanded"
  displayMode?: ResourceDisplayMode
  widthCustomized?: boolean
  activeTabId: string | null
  tabs: RightPanelTab[]
}

export interface PersistedRightPanelState {
  open: boolean
  width: number
  docked?: boolean
  focusReturnMode?: "side" | "expanded"
  displayMode?: ResourceDisplayMode
  widthCustomized?: boolean
  activeTabId: string | null
  tabs: Omit<RightPanelTab, "version">[]
}

export const DEFAULT_RIGHT_PANEL_WIDTH = 500
export const MIN_RIGHT_PANEL_WIDTH = 320
export const MAX_RIGHT_PANEL_WIDTH = 960
export const MAX_RIGHT_PANEL_TABS = 24
