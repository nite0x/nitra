import {uiText} from "@/shared/i18n"

export interface DirectSettingsPageContext {
  active: boolean
  environment: string
  section?: string
  onEnvironmentChange?: (environment: string) => void
}

interface SettingsPageModule {
  settingsPageUI: {
    renderSettingsPage: (container: HTMLElement, context: DirectSettingsPageContext) => void
    unmountSettingsPage: (container: HTMLElement) => void
    disposeSettingsPages: () => void
  }
}

let loading: Promise<SettingsPageModule> | undefined
let loaded: SettingsPageModule | undefined
let disposed = false
const pending = new WeakMap<HTMLElement, DirectSettingsPageContext>()

function load() {
  if (!loading) {
    const path = "/ui/settings-page.js"
    loading = import(/* @vite-ignore */ path)
      .then((module: SettingsPageModule) => {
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

function render(container: HTMLElement, context: DirectSettingsPageContext) {
  if (disposed || (!context.active && !pending.has(container))) return
  pending.set(container, context)
  const mount = (module: SettingsPageModule) => {
    if (disposed || pending.get(container) !== context) return
    module.settingsPageUI.renderSettingsPage(container, context)
  }
  if (loaded) {
    mount(loaded)
    return
  }
  if (context.active && !container.firstChild) {
    const status = document.createElement("div")
    status.className = "task-loading"
    status.setAttribute("role", "status")
    status.textContent = uiText("正在加载资源…")
    container.append(status)
  }
  void load()
    .then(mount)
    .catch(() => {
      if (disposed || pending.get(container) !== context || !context.active) return
      const message = document.createElement("div")
      message.className = "task-query-error"
      message.setAttribute("role", "alert")
      message.textContent = uiText("资源加载失败，请重试或关闭此标签页。")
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
      loaded?.settingsPageUI.disposeSettingsPages()
    },
    {once: true},
  )
}

export const settingsPageUI = {
  renderSettingsPage: (container: HTMLElement, context: DirectSettingsPageContext) =>
    render(container, context),
  unmountSettingsPage: (container: HTMLElement) => {
    pending.delete(container)
    loaded?.settingsPageUI.unmountSettingsPage(container)
  },
}
