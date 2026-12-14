import type {TerminalPaneProps} from "@/features/terminal/ui/pane"
import {uiText} from "@/shared/i18n"

interface TerminalPaneModule {
  renderTerminalPane: (container: HTMLElement, props: TerminalPaneProps) => void
  unmountTerminalPane: (container: HTMLElement) => void
}

let loading: Promise<TerminalPaneModule> | undefined
let loaded: TerminalPaneModule | undefined
let cssLoaded = false
const pending = new WeakMap<HTMLElement, TerminalPaneProps>()

function ensureTerminalCSS() {
  if (cssLoaded || typeof document === "undefined") return
  cssLoaded = true
  if (document.querySelector('link[href="/ui/terminal-pane.css"]')) return
  const link = document.createElement("link")
  link.rel = "stylesheet"
  link.href = "/ui/terminal-pane.css"
  document.head.append(link)
}

function load() {
  ensureTerminalCSS()
  if (!loading) {
    const path = "/ui/terminal-pane.js"
    loading = import(/* @vite-ignore */ path)
      .then((module: TerminalPaneModule) => {
        loaded = module
        return module
      })
      .catch((error) => {
        loading = undefined
        throw error
      })
  }
  return loading
}

export const terminalPane = {
  render(container: HTMLElement, props: TerminalPaneProps) {
    pending.set(container, props)
    if (loaded) {
      loaded.renderTerminalPane(container, props)
      return
    }
    if (!container.firstChild) {
      const status = document.createElement("div")
      status.className = "task-loading"
      status.setAttribute("role", "status")
      status.textContent = uiText("正在加载终端…")
      container.append(status)
    }
    void load()
      .then((module) => {
        const latest = pending.get(container)
        if (!latest) return
        module.renderTerminalPane(container, latest)
      })
      .catch(() => {
        if (!pending.has(container)) return
        const message = document.createElement("div")
        message.className = "task-query-error"
        message.setAttribute("role", "alert")
        message.textContent = uiText("终端加载失败，请重试。")
        const retry = document.createElement("button")
        retry.type = "button"
        retry.textContent = uiText("重试")
        retry.onclick = () => {
          const latest = pending.get(container)
          if (latest) terminalPane.render(container, latest)
        }
        message.append(retry)
        container.replaceChildren(message)
      })
  },
  unmount(container: HTMLElement) {
    pending.delete(container)
    loaded?.unmountTerminalPane(container)
  },
}
