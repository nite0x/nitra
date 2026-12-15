import type {AssistantPageContext} from "@/features/assistant/model/types"
import {uiText} from "@/shared/i18n"

interface AssistantPageModule {
  assistantUI: {
    renderAssistantPage: (container: HTMLElement, context: AssistantPageContext) => void
    unmountAssistantPage?: (container: HTMLElement) => void
    disposeAssistantPages: () => void
  }
}

let loading: Promise<AssistantPageModule> | undefined
let loaded: AssistantPageModule | undefined
let disposed = false
const pending = new WeakMap<HTMLElement, AssistantPageContext>()

function load() {
  if (!loading) {
    const path = "/ui/assistant-page.js"
    loading = import(/* @vite-ignore */ path)
      .then((module: AssistantPageModule) => {
        loaded = module
        return module
      })
      .catch(error => {
        loading = undefined
        throw error
      })
  }
  return loading
}

function render(container: HTMLElement, context: AssistantPageContext) {
  if (disposed || (!context.active && !pending.has(container))) return
  pending.set(container, context)
  const mount = (module: AssistantPageModule) => {
    if (disposed || pending.get(container) !== context) return
    module.assistantUI.renderAssistantPage(container, context)
  }
  if (loaded) {
    mount(loaded)
    return
  }
  if (context.active && !container.firstChild) {
    const status = document.createElement("div")
    status.className = "task-loading"
    status.setAttribute("role", "status")
    status.textContent = uiText("正在加载 Nitra 助手…")
    container.append(status)
  }
  void load()
    .then(mount)
    .catch(() => {
      if (disposed || pending.get(container) !== context || !context.active) return
      const message = document.createElement("div")
      message.className = "task-query-error"
      message.setAttribute("role", "alert")
      message.textContent = uiText("Nitra 助手加载失败，请重试。")
      const retry = document.createElement("button")
      retry.type = "button"
      retry.textContent = uiText("重试")
      retry.onclick = () => render(container, context)
      message.append(retry)
      container.replaceChildren(message)
    })
}

if (typeof window !== "undefined") {
  window.addEventListener(
    "pagehide",
    () => {
      disposed = true
      loaded?.assistantUI.disposeAssistantPages()
    },
    {once: true},
  )
}

export const assistantPageUI = {
  renderAssistantPage: (container: HTMLElement, context: AssistantPageContext) => render(container, context),
  unmountAssistantPage: (container: HTMLElement) => {
    pending.delete(container)
    loaded?.assistantUI.unmountAssistantPage?.(container)
  },
}
