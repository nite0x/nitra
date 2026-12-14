import { createRecoverableRoot } from "@/shared/ui/feedback/root"
import type { PageSnapshot } from "@/core/page-protocol"
import { RunCenter } from "@/features/runs/center"
import "@/features/runs/center.css"

export function mount(container: HTMLElement, open: (snapshot: PageSnapshot) => void) {
  const root = createRecoverableRoot(container)
  root.render(<RunCenter navigate={open} />)
  return () => root.unmount()
}
