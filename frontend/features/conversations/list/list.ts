import type {Session} from "@/entities/conversations/catalog"
import {setupOverlayScrollbar} from "@/shared/lib/overlay-scrollbar"
import type {ConversationTreeRow} from "./tree"

interface ListState {
  listItems?: Session[]
  listRows?: ConversationTreeRow[]
  loadedCount: number
  windowStart: number
  listHeights?: Map<string, number>
  locateSelection?: string | null
  loading?: boolean
  checkedAt?: number
}

// List mechanics depend on one DOM container and explicit view callbacks. They
// do not own conversation requests, filters or the selected runtime environment.
export function createConversationList({list, sessionKey, render, remember}: {
  list: HTMLElement
  sessionKey: (session: Session) => string
  render: () => void
  remember: () => void
}) {
  const disposeScrollbar = setupOverlayScrollbar(list)
  list.ownerDocument.defaultView?.addEventListener("pagehide", event => {
    if (!event.persisted) disposeScrollbar()
  })
  const batchSize = 20
  function windowSize(view: ListState) {
    // Cover the viewport plus a batch on each side, even for compact rows in
    // tall windows. A fixed sixty-row window can evict rows still on screen.
    let rowHeight = 44
    for (const measured of view.listHeights?.values() || []) if (measured > 0) rowHeight = Math.min(rowHeight, measured)
    return Math.max(60, Math.ceil(list.clientHeight / rowHeight / batchSize) * batchSize + batchSize * 2)
  }
  const rows = (view: ListState) => view.listRows || view.listItems || []
  const rowKey = (row: ConversationTreeRow | Session) => "kind" in row ? row.key : sessionKey(row)
  const elements = () => [...list.querySelectorAll<HTMLElement>("[data-conversation-list-row], [data-conversation-session]:not([data-conversation-list-row])")]
  const elementKey = (element: HTMLElement) => element.dataset.conversationListRow || element.dataset.conversationSession
  function height(view: ListState, start: number, end: number) {
    const items = rows(view)
    let height = 0
    for (let i = start; i < end; i++) {
      const item = items[i]
      const estimate = "kind" in item && item.kind === "more" ? 30 : 44
      height += view.listHeights?.get(rowKey(item)) || estimate
    }
    return height
  }
  function range(view: ListState) {
    const items = rows(view)
    view.listHeights ||= new Map()
    let scrollTarget: string | undefined
    if (view.locateSelection) {
      const index = items.findIndex(item => "kind" in item ? item.kind === "session" && sessionKey(item.session) === view.locateSelection : sessionKey(item) === view.locateSelection)
      if (index >= 0) {
        view.loadedCount = Math.max(view.loadedCount, Math.ceil((index + 1) / batchSize) * batchSize)
        view.windowStart = Math.max(0, Math.floor(index / batchSize) * batchSize - batchSize)
        scrollTarget = view.locateSelection
        if (!view.loading) view.locateSelection = null
      }
    }
    // Partial results must not erase a restored scroll window.
    if (!view.loading && view.checkedAt) {
      view.loadedCount = Math.max(batchSize, Math.min(view.loadedCount, items.length))
      view.windowStart = Math.min(view.windowStart, Math.max(0, Math.ceil(items.length / batchSize) * batchSize - batchSize))
    }
    const loaded = Math.min(view.loadedCount, items.length)
    const start = Math.min(view.windowStart, Math.max(0, Math.ceil(loaded / batchSize) * batchSize - batchSize))
    const end = Math.min(loaded, start + windowSize(view))
    return {loaded, start, end, before: height(view, 0, start), after: height(view, end, loaded), scrollTarget}
  }
  let settled: {view: ListState; top: number; height: number} | undefined
  return {
    batchSize, range,
    reset(view: ListState) {
      view.loadedCount = batchSize
      view.windowStart = 0
      view.listHeights = new Map()
      view.locateSelection = null
      list.scrollTop = 0
    },
    sync(view: ListState | null) {
      if (!view) return
      const items = rows(view)
      // When the complete list is mounted there is no virtual window to
      // advance. Reading clientHeight here would force layout in the same
      // frame in which the host is also resizing both conversation readers.
      if (!items.length || (list.dataset.windowStart === "0" && Number(list.dataset.windowEnd) === items.length && view.loadedCount >= items.length)) return
      if (!list.clientHeight) return
      const previousLoadedCount = view.loadedCount
      const loaded = Math.min(view.loadedCount, items.length)
      const append = list.scrollTop + list.clientHeight >= list.scrollHeight - 100 && loaded < items.length
      // Anchor corrections can themselves dispatch scroll events. Do not let
      // those events shift the window again without new user scrolling.
      if (!append && settled?.view === view && settled.top === list.scrollTop && settled.height === list.clientHeight) return
      if (append) view.loadedCount = Math.min(loaded + batchSize, items.length)
      const bounds = list.getBoundingClientRect()
      const mounted = elements()
      const mountedStart = Number(list.dataset.windowStart) || 0
      const mountedEnd = Number(list.dataset.windowEnd) || 0
      const visible = mounted.map((el, index) => ({index: mountedStart + index, rect: el.getBoundingClientRect()}))
        .filter(item => item.rect.bottom > bounds.top && item.rect.top < bounds.top + list.clientHeight)
      let start = view.windowStart
      if (append) {
        // Mount the new batch immediately without briefly exposing a spacer.
        start = Math.max(0, Math.ceil((view.loadedCount - windowSize(view)) / batchSize) * batchSize)
        if (visible.length) start = Math.min(start, Math.floor(visible[0].index / batchSize) * batchSize)
      } else if (visible.length) {
        // Keep a buffer on both sides to avoid bouncing at batch boundaries.
        const first = visible[0].index, last = visible[visible.length - 1].index
        if (mountedEnd < loaded && last >= mountedEnd - 5 && first >= mountedStart + batchSize + 5) start += batchSize
        else if (mountedStart > 0 && first < mountedStart + 5 && last < mountedEnd - batchSize - 5) start = Math.max(0, start - batchSize)
      } else {
        // A scrollbar jump can land entirely inside a spacer.
        let first = 0, offset = 0
        while (first < loaded && offset + height(view, first, first + 1) <= list.scrollTop) {
          offset += height(view, first, first + 1)
          first++
        }
        start = Math.max(0, Math.floor(first / batchSize) * batchSize - batchSize)
      }
      if (view.windowStart !== start || view.loadedCount !== previousLoadedCount) {
        view.windowStart = start
        render()
        remember()
      }
      settled = {view, top: list.scrollTop, height: list.clientHeight}
    },
    focus(view: ListState | null, index: number, behavior: ScrollBehavior = "auto") {
      if (!view || !rows(view).length) return
      const items = rows(view)
      index = Math.max(0, Math.min(index, items.length - 1))
      view.loadedCount = Math.max(view.loadedCount, Math.ceil((index + 1) / batchSize) * batchSize)
      view.windowStart = Math.max(0, Math.floor(index / batchSize) * batchSize - batchSize)
      view.locateSelection = null
      render()
      const target = elements().find(el => elementKey(el) === rowKey(items[index]))
      target?.focus({preventScroll: true})
      target?.scrollIntoView({block: "nearest", behavior})
    },
  }
}

export function patchConversationList(list: HTMLElement, markup: string) {
  const template = list.ownerDocument.createElement("template")
  template.innerHTML = markup
  const key = (node: HTMLElement) => {
    if (node.matches(".session-browser-group")) return "group:" + (node.dataset.conversationGroup || node.getAttribute("aria-label"))
    if (node.matches("details.session-item-menu")) return "item-menu"
    if (node.tagName === "LI") return "session:" + node.querySelector<HTMLElement>("[data-conversation-session]")?.dataset.conversationSession
    return node.dataset.listSpacer || node.className || node.tagName
  }
  // Action-menu islands are owned by interactions.tsx. Keep their hosts and
  // native sources mounted when a surviving conversation row is unchanged.
  const children = (node: ParentNode) => ([...node.children] as HTMLElement[]).filter(child => !child.classList.contains("ui-action-host"))
  function sync(parent: HTMLElement, desired: ParentNode) {
    const next = children(desired), existing = new Map(children(parent).map(node => [key(node), node]))
    const keys = new Set(next.map(key))
    // Keep surviving rows mounted so window shifts retain keyboard focus.
    for (const node of children(parent)) if (!keys.has(key(node))) node.remove()
    next.forEach((incoming, index) => {
      let node = existing.get(key(incoming)) || incoming
      if (node.matches("details.session-item-menu") && incoming.matches("details.session-item-menu")) {
        const menu = incoming as HTMLDetailsElement
        menu.classList.toggle("ui-native-menu", node.classList.contains("ui-native-menu"))
        menu.open = (node as HTMLDetailsElement).open
      }
      if (node !== incoming && !node.isEqualNode(incoming)) {
        if (node.matches(".session-browser-groups,.session-browser-group,.session-browser-items,.session-workspace-heading,.session-collection-actions,li")) {
          node.className = incoming.className
          if (node.matches(".session-browser-group")) {
            const label = incoming.getAttribute("aria-label")
            if (label === null) node.removeAttribute("aria-label")
            else node.setAttribute("aria-label", label)
          }
          sync(node, incoming)
        }
        else if (node.hasAttribute("data-list-spacer")) node.style.height = incoming.style.height
        else { node.replaceWith(incoming); node = incoming }
      }
      const at = children(parent)[index]
      if (at !== node) parent.insertBefore(node, at || null)
    })
  }
  sync(list, template.content)
}
