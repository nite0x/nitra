import {ListTodo, FolderGit2, MessagesSquare} from "lucide-react"
import {renderToStaticMarkup} from "react-dom/server"
import {setupResourceIcons} from "@/shared/ui/project-icon-picker"
import {mountCodexUsage} from "@/features/conversations/usage/codex-usage"

export function mountWorkspaceSidebar() {
  const sidebar = document.querySelector<HTMLElement>(".sidebar")
  if (!sidebar) return
  sidebar.id = "workspaceSidebar"
  for (const [view, Icon] of [["sessions", MessagesSquare], ["projects", FolderGit2], ["issues", ListTodo], ["tasks", ListTodo]] as const) {
    const icon = sidebar.querySelector(`[data-view="${view}"] .nav-icon`)
    if (icon) icon.innerHTML = renderToStaticMarkup(<Icon aria-hidden="true" size={18} />)
  }
  const unified = document.documentElement.hasAttribute("data-workspace-navigation")
  if (unified) sidebar.querySelector("nav")?.after(document.getElementById("sessionsPage")!)
  const disposeIcons = setupResourceIcons(document.body)
  const hosted = document.documentElement.hasAttribute("data-workspace-page")
  const disposeUsage = hosted ? () => {} : mountCodexUsage(sidebar)
  window.addEventListener("pagehide", () => { disposeUsage(); disposeIcons() }, { once: true })
}
