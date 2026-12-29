import type {BindingInput, SessionTarget} from "@/entities/conversations/bindings"
export type {BindingInput, SessionTarget} from "@/entities/conversations/bindings"
import type {ConversationOverview} from "@/entities/conversations/context"
import type {AgentProvider, ChatState, Entry, HistoryPush, ProviderCapabilities, Session, TurnSettings, ChatContext, ChatModel} from "../model/messages"
import type {ConversationDefaults} from "../model/settings"

export interface ChatOptions {
  pane?: {
    host: HTMLElement
    command: (name:string) => void
    files: () => void
    choose: (cwd:string, project?:string) => void
  }
  overview?: ConversationOverview;
  target?: SessionTarget; session: Session | null; environment: string; environmentName?: string;
  draftTarget?: SessionTarget;
  draftId?: string;
  historyAnchor?: string;
  draftExecution?: "local" | "cloud";
  updateDraftBindings?: (bindings: BindingInput[]) => void;
  readOnly?: boolean; persistDraft?: boolean; focusComposer?: boolean;
  request: <T>(path: string, options?: RequestInit) => Promise<T>;
  stream: (path: string, signal: AbortSignal) => Promise<Response>;
  created: (session: Session) => void;
  loaded?: (session: Session) => void;
  activity?: (session: string, chat: ChatState) => void;
  close: () => void;
  newConversation?: () => void;
  openTask?: (id?: string) => void;
  openCheckout?: (project: string, directory: string, section?: string, ref?: string) => void;
  openProject?: (id: string, path?: string, environment?: string) => void;
  attachTerminal?: (id:string) => void;
  openTerminal?: (binding: {id:string; project_id?:string; directory:string}) => void;
  managed?: (session: Session, action: string) => void;
}

export interface Snapshot {
  session: Session | null; provider: AgentProvider; capabilities: ProviderCapabilities; entries: Entry[]; chat: ChatState; project: string; draft: string;
  error: string; connectionFailure?: string; historyError: string; loading: boolean; submitting: boolean; stopping: boolean;
  historyErrorCode?: string; historyErrorOlder?: boolean;
  answering: string | null; cursor: string | null;
  composer?: {commands?: ChatState["commands"]; native?: ChatState["commands"]; modes?: string[]; skills?: boolean; plugins?:boolean; mcp?:boolean}; draftRestore: number; settings: TurnSettings; defaults: ConversationDefaults; context?: ChatContext; models: ChatModel[]; modes: string[]; optionsLoading: boolean; draftNotice: string; nativeResumeNotice?: string; search: string; searching: boolean; searchError: string; managing: boolean;
  cloudEnvironment?: string;
  terminal?: HistoryPush;
}
