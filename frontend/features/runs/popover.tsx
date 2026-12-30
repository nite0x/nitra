import {setupPaneScrollbar} from "@/shared/lib/overlay-scrollbar"
import {previewSide,previewBusy,previewInUse,useNavigationOverlay} from "@/shared/lib/navigation-overlay"
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement } from "react"
import { Popover } from "radix-ui"
import { Maximize2 } from "lucide-react"
import { uiText as t } from "@/shared/i18n"
import { IconButton } from "@/shared/ui/actions/button"
import { keyOf, phase, priority as priorityOf, type Run } from "./model"
import "./popover.css"

export function useRunPreview(visible: boolean) {
  const [shown, setShown] = useState(false)
  const [side, setSide] = useState<ReturnType<typeof previewSide>>("right")
  const [decision, setDecision] = useState<{key:string; request?:string}>()
  const timer = useRef<number>(undefined)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const cancel = useCallback(() => clearTimeout(timer.current), [])
  const close = useCallback(() => {
    cancel()
    setShown(false)
    setDecision(undefined)
  }, [cancel])
  useLayoutEffect(() => {
    if (visible) close()
    return cancel
  }, [visible, close, cancel])
  useNavigationOverlay("runs",shown,close)
  const leave = () => {
    cancel()
    if (!shown) return
    timer.current = window.setTimeout(() => {
      if (!previewInUse() && !panel.current?.matches(":hover") && !trigger.current?.matches(":hover,:focus-visible")) close()
    }, 300)
  }
  const enter = (event: React.PointerEvent<HTMLButtonElement>) => {
    cancel()
    if (visible || shown || event.pointerType === "touch" || event.buttons) return
    const button = event.currentTarget
    trigger.current = button
    timer.current = window.setTimeout(() => {
      if (!button.isConnected || previewInUse()) return
      setSide(previewSide(button))
      setShown(true)
    }, 200)
  }
  useEffect(() => {
    if (shown) {
      const onDrop = (event:Event) => {
        const detail = (event as CustomEvent).detail
        if (detail?.preview && detail.type === "drop") close()
      }
      // Hover leaves focus in the composer, where Escape would stop the active turn.
      // Let Radix handle Escape inside the preview and its nested menus.
      const dismissFromOutside = (event:KeyboardEvent) => {
        if (event.key !== "Escape" || event.isComposing || event.defaultPrevented ||
            panel.current?.querySelector('.rc-card-tools [aria-expanded=true], [data-dragging]') ||
            (event.target instanceof Element && (panel.current?.contains(event.target) ||
              event.target.closest('[role=menu], dialog[open], [role=dialog]')))) return
        event.preventDefault()
        event.stopPropagation()
        close()
      }
      window.addEventListener("keydown",dismissFromOutside,true)
      document.addEventListener("nitra:run-drag",onDrop)
      return () => {
        window.removeEventListener("keydown",dismissFromOutside,true)
        document.removeEventListener("nitra:run-drag",onDrop)
      }
    }
    if (visible) return
    const cancelOnEscape = (e: KeyboardEvent) => { if (e.key === "Escape") cancel() }
    document.addEventListener("keydown",cancelOnEscape)
    document.addEventListener("pointerdown",cancel,true)
    return () => {
      document.removeEventListener("keydown",cancelOnEscape)
      document.removeEventListener("pointerdown",cancel,true)
    }
  }, [visible,shown,cancel,close])
  return {open:shown && !visible, close, cancel, enter, leave, panel, side, decision, setDecision}
}

function PreviewRows({rows, render}: {rows:Run[]; render:(items:Run[])=>ReactElement}) {
  // Keep the mounted order while interacting, even when the feed changes timestamps.
  const order = useRef(new Map<string,number>())
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => setupPaneScrollbar(list.current), [])
  const held = list.current?.matches(':hover, :focus-within, :has([aria-expanded=true]), :has([data-dragging])')
  const items = rows.filter(row => phase(row) !== "unknown")
  const rank = (row:Run) => order.current.get(keyOf(row)) ?? order.current.size
  const priority = (row:Run) => priorityOf[phase(row)]
  items.sort((a,b) => (!held && priority(a)-priority(b)) || rank(a)-rank(b))
  useLayoutEffect(() => { order.current = new Map(items.map((row,i) => [keyOf(row),i])) })
  return <div ref={list} className="rc-preview-list">
    {items.length ? render(items) : <div role="status">{t("暂无运行中的任务")}</div>}
  </div>
}

type Props = {
  preview: ReturnType<typeof useRunPreview>
  anchor: ReactElement
  rows: Run[]
  running: number
  launch: () => void
  error: string
  loaded: boolean
  children: (items:Run[]) => ReactElement
}

export function RunCenterPopover({preview, anchor, rows, running, launch, error, loaded, children}:Props) {
  return <Popover.Root open={preview.open} onOpenChange={open => { if (!open) preview.close() }}>
    <Popover.Anchor asChild>{anchor}</Popover.Anchor>
    <Popover.Portal>
      <Popover.Content ref={preview.panel} side={preview.side} collisionPadding={8}
        aria-label={t("运行中心")} className="rc-preview shadcn-scope"
        onOpenAutoFocus={event => event.preventDefault()} onCloseAutoFocus={event => event.preventDefault()}
        onFocusOutside={event => event.preventDefault()}
        onInteractOutside={event => { if (previewBusy()) event.preventDefault() }}
        onBlur={preview.leave} onPointerEnter={preview.cancel} onPointerLeave={preview.leave}>
        <div className="rc-preview-body">
          <header><strong>{t("运行中心")}</strong>{t("{0} 个运行中",running)}
            <IconButton size="icon-xs" label={t("打开运行中心")} onClick={launch}><Maximize2 /></IconButton>
          </header>
          {error && <div role="alert">{error}</div>}
          {loaded ? <PreviewRows rows={rows} render={children}/> : !error && <div role="status">{t("加载中…")}</div>}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}
