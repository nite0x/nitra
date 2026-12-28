import type {ChatController} from "../runtime/controller"

export function highlightResult(node:HTMLElement) {
  const mark = String(performance.now())
  node.dataset.resultHighlight = mark
  window.setTimeout(()=>{
    if (node.dataset.resultHighlight === mark) delete node.dataset.resultHighlight
  },1500)
}

const frame = () => new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()))

export async function locateFailure(button:HTMLButtonElement,id:string,controller:ChatController) {
  const viewport = button.closest('[data-slot="aui_thread-viewport"]')
  const summary = button.closest<HTMLElement>("[data-turn-summary]")
  if (!viewport || !summary) return false
  const findBlock = () => [...viewport.querySelectorAll<HTMLElement>("[data-failed-steps]")].find(node =>
    node.dataset.runId===summary.dataset.runId && node.dataset.turnId===summary.dataset.turnId &&
    (JSON.parse(node.dataset.failedSteps || "[]") as string[]).includes(id))
  let block = findBlock()
  // A page can start in the middle of the turn containing the result.
  while (!block && button.isConnected) {
    const {cursor} = controller.getSnapshot()
    if (!cursor) return false
    await controller.history(true)
    await frame()
    if (controller.getSnapshot().cursor === cursor) return false
    block = findBlock()
  }
  if (!block || !button.isConnected) return false
  controller.reading.bottom = false
  const process = block.closest("details")
  if (process) process.open = true
  block.querySelector<HTMLButtonElement>('[data-slot="tool-group-trigger"][aria-expanded=false]')?.click()
  for (let attempts=0;attempts<10 && block.isConnected;attempts++) {
    await frame()
    const step = [...block.querySelectorAll<HTMLElement>("[data-step-id]")].find(node=>node.dataset.stepId===id)
    if (!step) continue
    step.querySelector<HTMLButtonElement>('[data-slot="tool-fallback-trigger"][aria-expanded=false]')?.click()
    // The shared disclosure locks the scroll anchor during its expansion.
    await new Promise(resolve=>window.setTimeout(resolve,180))
    if (!step.isConnected) return false
    step.scrollIntoView({block:"center",behavior:"instant"})
    viewport.dispatchEvent(new Event("scroll"))
    highlightResult(step)
    return true
  }
  return false
}
