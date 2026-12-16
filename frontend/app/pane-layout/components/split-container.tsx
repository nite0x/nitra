import {createResizeFrame, onResizeWindowBlur} from "@/shared/lib/resize-frame"
import { uiText } from "@/shared/i18n"
import { memo, useEffect, useRef, type ReactNode } from "react"
import {
  computeSplitPixelMetrics,
  ratioFromKeyboardDelta,
  ratioFromPointerCoordinate,
} from "../interactions/resize"
import type { LayoutConstraints, LayoutNode, SplitNode } from "../model/types"

export interface SplitContainerProps {
  node: SplitNode
  root: LayoutNode
  container: HTMLElement | null
  constraints: LayoutConstraints
  resizingSplitId: string | null
  onResizeStart: (splitId: string, direction: "horizontal" | "vertical") => void
  onResize: (splitId: string, ratio: number) => void
  onResizeCommit: (splitId: string) => void
  onResetRatio: (splitId: string) => void
  first: ReactNode
  second: ReactNode
}

export const SplitContainer = memo(function SplitContainer({
  node,
  root,
  container,
  constraints,
  resizingSplitId,
  onResizeStart,
  onResize,
  onResizeCommit,
  onResetRatio,
  first,
  second,
}: SplitContainerProps) {
  const handleRef = useRef<HTMLDivElement>(null)
  const latestRoot = useRef(root)
  latestRoot.current = root
  const latestNode = useRef(node)
  latestNode.current = node
  const callbacksRef = useRef({
    onResizeStart,
    onResize,
    onResizeCommit,
    onResetRatio,
  })
  callbacksRef.current = {
    onResizeStart,
    onResize,
    onResizeCommit,
    onResetRatio,
  }

  const isHorizontal = node.direction === "horizontal"
  const firstPercent = `${(node.ratio * 100).toFixed(4)}%`
  const secondPercent = `${((1 - node.ratio) * 100).toFixed(4)}%`
  const activeResize = resizingSplitId === node.id

  useEffect(() => {
    const handle = handleRef.current
    if (!handle || !container) return
    const ownerDocument = handle.ownerDocument
    const ownerWindow = ownerDocument.defaultView
    if (!ownerWindow) return

    let drag: {
      pointerId: number
      metrics: NonNullable<ReturnType<typeof computeSplitPixelMetrics>>
      startCoordinate: number
      startRatio: number
      nextRatio: number | null
      applied: number
    } | undefined

    const paint = (ratio: number) => {
      const first = `${(ratio * 100).toFixed(4)}%`
      const second = `${((1 - ratio) * 100).toFixed(4)}%`
      const before = handle.previousElementSibling as HTMLElement | null
      const after = handle.nextElementSibling as HTMLElement | null
      if (before) before.style.flexBasis = first
      if (after) after.style.flexBasis = second
      handle.style[latestNode.current.direction === "horizontal" ? "left" : "top"] = first
      handle.setAttribute("aria-valuenow", String(Math.round(ratio * 100)))
      callbacksRef.current.onResize(latestNode.current.id, ratio)
    }
    const frames = createResizeFrame(ownerWindow, ratio => {
      if (!drag || ratio === drag.applied) return
      drag.applied = ratio
      paint(ratio)
    })
    const finish = (pointerId?: number, commit = false) => {
      if (!drag || (pointerId !== undefined && pointerId !== drag.pointerId)) return
      if (commit) frames.flush()
      else frames.cancel()
      const current = drag
      drag = undefined
      if (!commit && current.applied !== current.startRatio) paint(current.startRatio)
      container.removeAttribute("data-split-resizing")
      if (handle.hasPointerCapture?.(current.pointerId)) handle.releasePointerCapture(current.pointerId)
      callbacksRef.current.onResizeCommit(commit && current.applied !== current.startRatio ? latestNode.current.id : "")
    }

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || drag) return
      const box = container.getBoundingClientRect()
      const metrics = computeSplitPixelMetrics(
        latestRoot.current,
        latestNode.current.id,
        latestNode.current.direction,
        box,
        constraints,
      )
      if (!metrics) return
      event.preventDefault()
      handle.focus({ preventScroll: true })
      const horizontal = latestNode.current.direction === "horizontal"
      drag = {
        pointerId: event.pointerId, metrics, startRatio: latestNode.current.ratio, nextRatio: null,
        startCoordinate: horizontal ? event.clientX : event.clientY,
        applied: latestNode.current.ratio,
      }
      // Measure and park distant messages before inherited drag styles
      // invalidate the full reader subtree in WebKit.
      callbacksRef.current.onResizeStart(latestNode.current.id, latestNode.current.direction)
      if (!drag) return
      container.dataset.splitResizing = horizontal ? "x" : "y"
      handle.setPointerCapture?.(event.pointerId)
    }

    const onPointerMove = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointerId) return
      const coord = latestNode.current.direction === "horizontal" ? event.clientX : event.clientY
      const original = drag.metrics.splitAxisStart + drag.startRatio * drag.metrics.splitAxisSize
      drag.nextRatio = ratioFromPointerCoordinate(original + coord - drag.startCoordinate, drag.metrics)
      frames.set(drag.nextRatio)
    }

    const onPointerEnd = (event: PointerEvent) => {
      if (event.type === "pointerup" && drag) {
        const coord = latestNode.current.direction === "horizontal" ? event.clientX : event.clientY
        if (drag.nextRatio !== null || coord !== drag.startCoordinate) onPointerMove(event)
      }
      finish(event.pointerId, event.type === "pointerup")
    }
    const disposeBlur = onResizeWindowBlur(ownerDocument, () => !!drag && !!handle.hasPointerCapture?.(drag.pointerId), () => finish())

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      const horizontal = latestNode.current.direction === "horizontal"
      const decKey = horizontal ? "ArrowLeft" : "ArrowUp"
      const incKey = horizontal ? "ArrowRight" : "ArrowDown"
      if (![decKey, incKey, "Home", "End"].includes(event.key)) return
      const box = container.getBoundingClientRect()
      const metrics = computeSplitPixelMetrics(
        latestRoot.current,
        latestNode.current.id,
        latestNode.current.direction,
        box,
        constraints,
      )
      if (!metrics) return
      event.preventDefault()
      if (event.key === "Home") {
        callbacksRef.current.onResize(latestNode.current.id, metrics.bounds.min)
      } else if (event.key === "End") {
        callbacksRef.current.onResize(latestNode.current.id, metrics.bounds.max)
      } else {
        const step = (event.key === decKey ? -1 : 1) * (event.shiftKey ? 40 : 12)
        const nextRatio = ratioFromKeyboardDelta(latestNode.current.ratio, step, metrics)
        callbacksRef.current.onResize(latestNode.current.id, nextRatio)
      }
      callbacksRef.current.onResizeCommit(latestNode.current.id)
    }

    const onDoubleClick = (event: MouseEvent) => {
      event.preventDefault()
      callbacksRef.current.onResetRatio(latestNode.current.id)
    }

    handle.addEventListener("pointerdown", onPointerDown)
    handle.addEventListener("keydown", onKeyDown)
    handle.addEventListener("dblclick", onDoubleClick)
    ownerDocument.addEventListener("pointermove", onPointerMove)
    ownerDocument.addEventListener("pointerup", onPointerEnd)
    ownerDocument.addEventListener("pointercancel", onPointerEnd)
    handle.addEventListener("lostpointercapture", onPointerEnd)

    return () => {
      finish()
      handle.removeEventListener("pointerdown", onPointerDown)
      handle.removeEventListener("keydown", onKeyDown)
      handle.removeEventListener("dblclick", onDoubleClick)
      ownerDocument.removeEventListener("pointermove", onPointerMove)
      ownerDocument.removeEventListener("pointerup", onPointerEnd)
      ownerDocument.removeEventListener("pointercancel", onPointerEnd)
      handle.removeEventListener("lostpointercapture", onPointerEnd)
      disposeBlur()
    }
  }, [container, constraints])

  return (
    <div
      className="pane-layout-split"
      data-split-id={node.id}
      data-direction={node.direction}
    >
      <div className="pane-layout-branch" style={{ flexBasis: firstPercent }}>
        {first}
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: Focusable resize separator adjusts split ratios via pointer and keyboard. */}
      <div
        ref={handleRef}
        role="separator"
        tabIndex={0}
        aria-orientation={isHorizontal ? "vertical" : "horizontal"}
        aria-valuemin={10}
        aria-valuemax={90}
        aria-valuenow={Math.round(node.ratio * 100)}
        aria-label={isHorizontal ? uiText("调整左右面板比例") : uiText("调整上下面板比例")}
        title={uiText("拖动调整面板比例，双击恢复默认")}
        className="pane-layout-divider"
        data-direction={node.direction}
        data-active={activeResize || undefined}
        style={isHorizontal ? { left: firstPercent } : { top: firstPercent }}
      />
      <div className="pane-layout-branch" style={{ flexBasis: secondPercent }}>
        {second}
      </div>
    </div>
  )
})
