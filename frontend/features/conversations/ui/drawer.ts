import type {PageSnapshot} from "@/core/page-protocol"

export interface ConversationDrawer {
  snapshot: PageSnapshot
  readOnly: boolean
  close: () => void
  expand: () => void
  navigate: (snapshot: PageSnapshot) => void
  refresh: () => void
  onRun: (id: string | undefined, busy: boolean) => void
}

export type MountConversationDrawer = (host: HTMLElement, options: ConversationDrawer) => () => void
