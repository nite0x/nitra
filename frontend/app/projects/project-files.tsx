import {useEffect, useRef, useState} from "react"
import {Copy, Search, PanelLeft} from "lucide-react"
import {FileBrowser, type BrowserProps} from "@/features/files/ui/browser"
import {uiText} from "@/shared/i18n"
import {IconButton} from "@/shared/ui/actions/button"
import {Input} from "@/shared/ui/primitives/input"

export type BrowserPosition = {expanded: Set<string>; treeTop?: number; previewTop?: number}
type Props = BrowserProps & {position?: BrowserPosition; active: boolean; surface: "side" | "main"}

// Restore after the shared lazy file renderer or nested tree has mounted.
// Once the user starts scrolling, never reposition the viewport under them.
function restorePosition(host: HTMLElement, selector: string, top = 0) {
  if (!top) return
  const observer = new MutationObserver(restore)
  const timer = setTimeout(stop, 5000)
  function stop() {
    clearTimeout(timer)
    observer.disconnect()
    host.removeEventListener("wheel", stop)
  }
  function restore() {
    const area = host.querySelector<HTMLElement>(selector)
    if (!area || area.scrollHeight - area.clientHeight < top - 1) return
    area.scrollTop = top
    stop()
  }
  host.addEventListener("wheel", stop, {passive: true})
  observer.observe(host, {childList: true, subtree: true})
  restore()
  return stop
}

export function ProjectFiles({position, active, surface, onSelectFile, ...props}: Props) {
  const host = useRef<HTMLDivElement>(null)
  const [term, search] = useState<string>()
  const [filter, applyFilter] = useState("")
  const [hidden, hide] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const current = useRef(props.initialFile)
  useEffect(() => {
    const node = host.current
    if (!node || !position) return
    const tree = restorePosition(node, ".browser-files", position.treeTop)
    const preview = restorePosition(node, ".changes-text", position.previewTop)
    return () => {
      tree?.()
      preview?.()
    }
  }, [position])
  useEffect(() => {
    if (term === undefined) {
      applyFilter("")
      return
    }
    input.current?.focus()
    const timer = setTimeout(() => applyFilter(term.trim()), 200)
    return () => clearTimeout(timer)
  }, [term])
  useEffect(() => {
    if (!active) return
    const key = (event: KeyboardEvent) => {
      const node = host.current
      if (
        !node ||
        event.defaultPrevented ||
        event.key !== "/" ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      )
        return
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("input,textarea,[contenteditable=true],dialog,[popover]")
      )
        return
      if (surface === "side" && !node.contains(event.target as Node)) return
      if (!node.querySelector('[data-mode="all"]') || !node.getClientRects().length) return
      event.preventDefault()
      hide(false)
      search("")
      input.current?.focus()
    }
    document.addEventListener("keydown", key)
    return () => document.removeEventListener("keydown", key)
  }, [active, surface])
  return (
    <div
      ref={host}
      className="project-file-reader"
      data-hide-tree={hidden}
      onScrollCapture={(e) => {
        if (!position || !(e.target instanceof HTMLElement)) return
        if (e.target.classList.contains("browser-files")) position.treeTop = e.target.scrollTop
        if (e.target.classList.contains("changes-text")) position.previewTop = e.target.scrollTop
      }}
    >
      <FileBrowser
        {...props}
        compactContext
        expandedPaths={position?.expanded}
        onSelectFile={(file, mode) => {
          if (position && file !== current.current) position.previewTop = 0
          current.current = file
          if (mode !== "all") search(undefined)
          onSelectFile?.(file, mode)
        }}
        treeFilter={{
          term: filter,
          field: term !== undefined && (
            <Input
              ref={input}
              type="search"
              value={term}
              placeholder={uiText("查找文件")}
              aria-label={uiText("查找文件")}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault()
                  e.stopPropagation()
                  search(undefined)
                }
              }}
            />
          ),
        }}
        toolbarActions={(file, mode) => (
          <>
            <IconButton
              size="icon-sm"
              label={uiText("显示或隐藏文件列表")}
              aria-pressed={hidden}
              onClick={() => hide(!hidden)}
            >
              <PanelLeft />
            </IconButton>
            {mode === "all" && (
              <IconButton
                size="icon-sm"
                label={uiText("查找文件")}
                onClick={() => {
                  hide(false)
                  search(term === undefined ? "" : undefined)
                }}
              >
                <Search />
              </IconButton>
            )}
            {file && (
              <IconButton
                size="icon-sm"
                label={uiText("复制相对路径")}
                data-action="copy-path"
                data-path={file}
              >
                <Copy />
              </IconButton>
            )}
          </>
        )}
      />
    </div>
  )
}
