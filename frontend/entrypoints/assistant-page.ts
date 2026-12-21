import {conversationPane} from "@/app/bridge/conversation-pane"
import {assistantUI as page} from "@/features/assistant/bridge"
import type {AssistantPageContext} from "@/features/assistant/model/types"
import {conversationEnvironmentKey} from "@/shared/lib/workspace-identity"

export const assistantUI = {
  ...page,
  renderAssistantPage(container: HTMLElement, context: AssistantPageContext) {
    page.renderAssistantPage(container, {
      ...context,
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
            context.openPage?.(message)
          },
          onPaneCommand(command) { if (command === "close") close() },
          onMissing: close, onActivity() {}, onFocus() {}, onState() {}, onRefresh: () => context.onDispatch?.(), onRestored() {}, onPaneDrag() {},
        })
        return () => queueMicrotask(() => conversationPane.unmount(host))
      },
    })
  },
}
