import {setupPaneScrollbar} from "@/shared/lib/overlay-scrollbar"
import {ExternalLink, FolderOpen} from "lucide-react"
import {type HTMLAttributes, useEffect, useLayoutEffect, useRef, useState} from "react"
import {createPortal} from "react-dom"
import {uiText} from "@/shared/i18n"

export type FileAction = "reveal" | "open"

function fileRow(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLButtonElement>("button[data-change-file]:enabled") : null
}

export function FileContextMenu({onAction, ...props}: HTMLAttributes<HTMLElement> & {
  onAction?: (file: string, action: FileAction) => void
}) {
  const [menu, setMenu] = useState<{row: HTMLButtonElement; x: number; y: number}>()
  const surface = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const element = surface.current
    if (!menu || !element) return
    const {width, height} = element.getBoundingClientRect()
    const viewport = element.ownerDocument.documentElement
    element.style.left = `${Math.max(8, Math.min(menu.x, viewport.clientWidth - width - 8))}px`
    element.style.top = `${Math.max(8, Math.min(menu.y, viewport.clientHeight - height - 8))}px`
    element.querySelector("button")?.focus({preventScroll: true})
  }, [menu])

  useEffect(() => {
    if (!menu) return
    const doc = menu.row.ownerDocument
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !surface.current?.contains(event.target)) setMenu(undefined)
    }
    const resize = () => {
      setMenu(undefined)
      menu.row.focus({preventScroll: true})
    }
    doc.addEventListener("pointerdown", dismissOutside, true)
    doc.addEventListener("scroll", dismissOutside, true)
    doc.defaultView?.addEventListener("resize", resize)
    return () => {
      doc.removeEventListener("pointerdown", dismissOutside, true)
      doc.removeEventListener("scroll", dismissOutside, true)
      doc.defaultView?.removeEventListener("resize", resize)
    }
  }, [menu])

  const close = () => {
    setMenu(undefined)
    menu?.row.focus({preventScroll: true})
  }
  const run = (action: FileAction) => {
    const file = menu?.row.isConnected && menu.row.dataset.changeFile
    close()
    if (file) onAction?.(file, action)
  }

  return <>
    <nav ref={setupPaneScrollbar} {...props} onContextMenu={event => {
      const row = onAction && fileRow(event.target)
      if (!row) return
      event.preventDefault()
      setMenu({row, x: event.clientX, y: event.clientY})
    }} onKeyDown={event => {
      if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return
      const row = onAction && fileRow(event.target)
      if (!row) return
      event.preventDefault()
      const {left, bottom} = row.getBoundingClientRect()
      setMenu({row, x: left, y: bottom})
    }} />
    {menu && createPortal(
      <div ref={surface} role="menu" aria-label={uiText("文件操作")} className="shadcn-scope ui-menu-content file-context-menu"
        onKeyDown={event => {
          if (event.key === "Escape" || event.key === "Tab") {
            if (event.key === "Escape") {
              event.preventDefault()
              event.stopPropagation()
            }
            close()
            return
          }
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
          event.preventDefault()
          const buttons = event.currentTarget.querySelectorAll("button")
          const first = event.key === "Home" || (event.key !== "End" && event.target !== buttons[0])
          buttons[first ? 0 : buttons.length - 1]?.focus({preventScroll: true})
        }}>
        <button type="button" role="menuitem" tabIndex={-1} className="ui-menu-item" onClick={() => run("reveal")}>
          <FolderOpen aria-hidden="true" />{uiText("在访达中显示")}
        </button>
        <button type="button" role="menuitem" tabIndex={-1} className="ui-menu-item" onClick={() => run("open")}>
          <ExternalLink aria-hidden="true" />{uiText("用默认应用打开")}
        </button>
      </div>,
      menu.row.closest("dialog") || menu.row.ownerDocument.body,
    )}
  </>
}
