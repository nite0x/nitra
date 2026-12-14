import type {Root} from "react-dom/client"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"
import type {TaskPageContext} from "@/entities/tasks/model"
import {TasksPage} from "./ui/page"

const roots = new Map<HTMLElement, Root>()
export const taskUI = {
  disposeTaskPages() {for (const root of roots.values()) root.unmount(); roots.clear()},
  unmountTaskPage(container: HTMLElement) {
    const root = roots.get(container)
    if (!root) return
    roots.delete(container)
    root.unmount()
  },
  renderTaskPage(container: HTMLElement, context: TaskPageContext) {
    let root = roots.get(container)
    if (!root && !context.active) return
    if (!root) {root = createRecoverableRoot(container); roots.set(container, root)}
    root.render(<TasksPage key={context.environment} context={context} />)
  },
}
