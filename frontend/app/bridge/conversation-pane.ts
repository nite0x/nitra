import type {ConversationPaneProps} from "@/features/conversations/ui/pane"
import {uiText} from "@/shared/i18n"

type Module = typeof import("@/features/conversations/ui/pane")
const pending = new WeakMap<HTMLElement, ConversationPaneProps>()
let loaded: Module | undefined
let loading: Promise<Module> | undefined

export const conversationPane = {
  render(host: HTMLElement, props: ConversationPaneProps) {
    if (loaded) return loaded.renderConversationPane(host, props)
    const waiting = pending.has(host)
    pending.set(host, props)
    if (waiting) return
    const path = "/chat/assistant.js"
    loading ??= import(/* @vite-ignore */ path)
    void loading.then(
      (module) => {
        loaded = module
        const current = pending.get(host)
        pending.delete(host)
        if (current) module.renderConversationPane(host, current)
      },
      () => {
        loading = undefined
        const current = pending.get(host)
        if (!current) return
        const retry = document.createElement("button")
        retry.textContent = uiText("重试")
        retry.onclick = () => {
          const next = pending.get(host)
          pending.delete(host)
          if (next) conversationPane.render(host, next)
        }
        host.replaceChildren(retry)
        current.onRestored()
      },
    )
  },
  unmount(host: HTMLElement) {
    pending.delete(host)
    loaded?.unmountConversationPane(host)
  },
}
