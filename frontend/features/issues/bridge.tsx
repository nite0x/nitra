import type {Root} from "react-dom/client"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"
import type {TaskPageContext} from "@/entities/tasks/model"
import {IssuesPage} from "./ui/page"

const roots = new Map<HTMLElement, Root>()
export const issueUI = {
  disposeIssuePages() {for (const root of roots.values()) root.unmount(); roots.clear()},
  unmountIssuePage(container: HTMLElement) {
    const root = roots.get(container)
    if (!root) return
    roots.delete(container)
    root.unmount()
  },
  renderIssuePage(container: HTMLElement, context: TaskPageContext) {
    let root = roots.get(container)
    if (!root && !context.active) return
    if (!root) {root = createRecoverableRoot(container); roots.set(container, root)}
    root.render(<IssuesPage key={context.environment} context={context} />)
  },
}
