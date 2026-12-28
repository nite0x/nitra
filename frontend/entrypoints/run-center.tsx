import { createRecoverableRoot } from "@/shared/ui/feedback/root"
import type { OpenRunResource } from "@/core/page-protocol"
import { assistantPageUI } from "@/app/bridge/assistant-page"
import { RunAssistant } from "@/features/runs/bot"
import { RunCenter } from "@/features/runs/center"
import "@/features/runs/center.css"

export function mount(container: HTMLElement, open: OpenRunResource) {
  const root = createRecoverableRoot(container)
  return {
    render: (target: HTMLElement | null, side: "left" | "right" | "bottom" | "top") => root.render(
      <RunAssistant.Provider value={assistantPageUI}><RunCenter side={side} navigate={open} target={target} /></RunAssistant.Provider>
    ),
    unmount: () => root.unmount(),
  }
}
