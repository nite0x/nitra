import type {TaskPageContext} from "@/entities/tasks/model"
import {uiText} from "@/shared/i18n"

interface TaskPagesModule {
  taskUI: {
    renderTaskPage: (container: HTMLElement, context: TaskPageContext) => void
    unmountTaskPage?: (container: HTMLElement) => void
    disposeTaskPages: () => void
  }
  issueUI: {
    renderIssuePage: (container: HTMLElement, context: TaskPageContext) => void
    unmountIssuePage?: (container: HTMLElement) => void
    disposeIssuePages: () => void
  }
}
let loading: Promise<TaskPagesModule> | undefined
let loaded: TaskPagesModule | undefined
let disposed = false
const pending = new WeakMap<HTMLElement, {kind: "tasks" | "issues"; context: TaskPageContext}>()
function load() {
  if (!loading) {
    const path = "/ui/task-pages.js"
    loading = import(/* @vite-ignore */ path).then((module: TaskPagesModule) => {loaded = module; return module}).catch(error => {loading = undefined; throw error})
  }
  return loading
}
function render(container: HTMLElement, context: TaskPageContext, kind: "tasks" | "issues") {
  if (disposed || !context.active && !pending.has(container)) return
  const current = {kind, context}
  pending.set(container, current)
  const mount = (module: TaskPagesModule) => {
    if (disposed || pending.get(container) !== current) return
    if (kind === "tasks") module.taskUI.renderTaskPage(container, context)
    else module.issueUI.renderIssuePage(container, context)
  }
  if (loaded) {mount(loaded); return}
  if (context.active && !container.firstChild) {
    const status = document.createElement("div")
    status.className = "task-loading"; status.setAttribute("role", "status"); status.textContent = uiText("正在加载资源…")
    container.append(status)
  }
  void load().then(mount).catch(() => {
    if (disposed || pending.get(container) !== current || !context.active) return
    const message = document.createElement("div")
    message.className = "task-query-error"; message.setAttribute("role", "alert"); message.textContent = uiText("资源加载失败，请重试或关闭此标签页。")
    const retry = document.createElement("button")
    retry.type = "button"; retry.textContent = uiText("重试"); retry.onclick = () => render(container, context, kind)
    message.append(retry); container.replaceChildren(message)
  })
}
if (typeof window !== "undefined") window.addEventListener("pagehide", () => {disposed = true; loaded?.taskUI.disposeTaskPages(); loaded?.issueUI.disposeIssuePages()}, {once: true})
export const taskPagesUI = {
  renderTaskPage: (container: HTMLElement, context: TaskPageContext) => render(container, context, "tasks"),
  renderIssuePage: (container: HTMLElement, context: TaskPageContext) => render(container, context, "issues"),
  unmountTaskPage: (container: HTMLElement) => {
    pending.delete(container)
    loaded?.taskUI.unmountTaskPage?.(container)
  },
  unmountIssuePage: (container: HTMLElement) => {
    pending.delete(container)
    loaded?.issueUI.unmountIssuePage?.(container)
  },
}
