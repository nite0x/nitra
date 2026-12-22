import { ChevronsUpDown, Check, ChevronUp } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { uiText } from "@/shared/i18n"

export interface NarrowPaneOption {
  paneId: string
  label: string
  status?: string
  agent?: string
  preview?: () => { prompt?: string; reply?: string }
}

export function PaneStack({ options, active, onSelect }: {
  options: readonly NarrowPaneOption[]
  active: string
  onSelect?: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const behind = options.find(item => item.paneId !== active)
  const title = uiText("查看并列组合中的页面")
  const close = useCallback(() => {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    if (!open) return
    const root = trigger.current?.parentElement
    const doc = root?.ownerDocument
    if (!doc) return
    function dismiss(event: Event) {
      if (!root?.contains(event.target as Node)) setOpen(false)
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    doc.addEventListener("pointerdown", dismiss, true)
    doc.addEventListener("focusin", dismiss, true)
    doc.addEventListener("keydown", handleEscape, true)
    return () => {
      doc.removeEventListener("pointerdown", dismiss, true)
      doc.removeEventListener("focusin", dismiss, true)
      doc.removeEventListener("keydown", handleEscape, true)
    }
  }, [open, close])
  return (
    <div className="pane-stack" data-open={open || undefined} data-no-window-drag="">
      <button id="workspaceNarrowPanes" ref={trigger} type="button"
        aria-controls="pane-stack-list" aria-expanded={open} aria-label={open ? uiText("收起") : title}
        onClick={() => setOpen(!open)}>
        {open ? <ChevronUp size={15}/> : <ChevronsUpDown size={15}/>}
        <strong>{options.length}</strong>
        <span>{open ? title : behind?.label}</span>
        {!open && behind?.agent && <small>{behind.agent}</small>}
        {!open && behind?.status && <small>{behind.status}</small>}
      </button>
      {open && <div id="pane-stack-list">
        {options.map(item => {
          const preview = item.preview?.()
          return <button type="button" key={item.paneId} className="pane-stack-card"
            aria-current={active === item.paneId} onClick={() => {
              close()
              if (item.paneId !== active) onSelect?.(item.paneId)
            }}>
            <span className="pane-stack-meta">
              {item.agent && <strong>{item.agent}</strong>}
              {item.status}
              {active === item.paneId && <Check size={16}/>}
            </span>
            <strong>{item.label}</strong>
            {preview?.prompt && preview.prompt !== item.label && <span className="pane-stack-prompt">{preview.prompt}</span>}
            {preview?.reply && <span className="pane-stack-preview">{preview.reply}</span>}
          </button>
        })}
      </div>}
    </div>
  )
}
