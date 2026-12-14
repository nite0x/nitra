import type {DirectProjectsPageContext} from "@/app/projects/direct-projects-page"
import {uiText} from "@/shared/i18n"

interface ProjectsPageModule {
  projectsPageUI: {
    renderProjectsPage: (container: HTMLElement, context: DirectProjectsPageContext) => void
    unmountProjectsPage: (container: HTMLElement) => void
    disposeProjectsPages: () => void
  }
}

let loading: Promise<ProjectsPageModule> | undefined
let loaded: ProjectsPageModule | undefined
let disposed = false
const pending = new WeakMap<HTMLElement, DirectProjectsPageContext>()

function load() {
  if (!loading) {
    const path = "/ui/projects-page.js"
    loading = import(/* @vite-ignore */ path)
      .then((module: ProjectsPageModule) => {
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

function render(container: HTMLElement, context: DirectProjectsPageContext) {
  if (disposed || (!context.active && !pending.has(container))) return
  pending.set(container, context)
  const mount = (module: ProjectsPageModule) => {
    if (disposed || pending.get(container) !== context) return
    module.projectsPageUI.renderProjectsPage(container, context)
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
      loaded?.projectsPageUI.disposeProjectsPages()
    },
    {once: true},
  )
}

export const projectsPageUI = {
  renderProjectsPage: (container: HTMLElement, context: DirectProjectsPageContext) =>
    render(container, context),
  unmountProjectsPage: (container: HTMLElement) => {
    pending.delete(container)
    loaded?.projectsPageUI.unmountProjectsPage(container)
  },
}
