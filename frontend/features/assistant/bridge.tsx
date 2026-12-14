import type {Root} from "react-dom/client"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"
import type {AssistantPageContext} from "./model/types"
import {AssistantPage} from "./ui/page"

const roots = new Map<HTMLElement, Root>()

export const assistantUI = {
  disposeAssistantPages() {
    for (const root of roots.values()) root.unmount()
    roots.clear()
  },
  unmountAssistantPage(container: HTMLElement) {
    const root = roots.get(container)
    if (!root) return
    roots.delete(container)
    root.unmount()
  },
  renderAssistantPage(container: HTMLElement, context: AssistantPageContext) {
    let root = roots.get(container)
    if (!root && !context.active) return
    if (!root) {
      root = createRecoverableRoot(container)
      roots.set(container, root)
    }
    root.render(<AssistantPage context={context} />)
  },
}
