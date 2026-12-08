// Native project controllers render static sections. Keep stable section/card
// boundaries and the nested file reader rather than replacing the whole page.
const rendered = new WeakMap<Element, string>()
// These shells have static attributes within one project. Patch their child
// sections while preserving geometry attributes owned by native controllers.
const containers = new Set([
  "project-detail-content", "project-detail-heading", "project-detail-workspace", "project-detail-body",
  "project-studio-layout", "project-main-pane", "project-right-rail",
  "project-directory-canvas", "project-worktree-nav", "project-conversations-pane",
  "project-directories-section", "project-directories-heading", "working-directory-cards",
])
const isContainer = (node: Element) => [...node.classList].some(name => containers.has(name))
const isFileSurface = (node: Element) => node.id === "projectFilesPane" || node.id === "projectFilesResize"
const children = (node: Element) => [...node.children].filter(child => !child.matches(".ui-action-host, .ui-select-host"))
const key = (node: Element) => node.id ? `id:${node.id}`
  : node.hasAttribute("data-directory-path") ? `directory:${node.getAttribute("data-directory-path")}`
    : `${node.tagName}:${node.classList[0] || ""}`

function remember(node: Element) {
  rendered.set(node, node.outerHTML)
  if (isContainer(node)) for (const child of children(node)) remember(child)
}

function patchChildren(target: Element, source: Element) {
  const available = new Map<string, Element[]>()
  for (const child of children(target)) {
    const identity = key(child), bucket = available.get(identity) || []
    bucket.push(child); available.set(identity, bucket)
  }
  const next = children(source)
  let at: Element | null = children(target)[0] || null
  for (const incoming of next) {
    const existing = available.get(key(incoming))?.shift()
    let node = existing || incoming
    const markup = incoming.outerHTML
    if (!existing) remember(incoming)
    else if (isFileSurface(existing)) {
      // syncProjectFiles owns visibility, geometry and the nested React root.
    } else if (rendered.get(existing) !== markup) {
      if (isContainer(existing) && isContainer(incoming) && existing.tagName === incoming.tagName) {
        patchChildren(existing, incoming)
        rendered.set(existing, markup)
      } else {
        remember(incoming); existing.replaceWith(incoming); node = incoming
      }
    }
    if (existing === at) at = node
    if (at !== node) target.insertBefore(node, at || null)
    at = node.nextElementSibling
    while (at?.matches(".ui-action-host, .ui-select-host")) at = at.nextElementSibling
  }
  for (const bucket of available.values()) for (const child of bucket) child.remove()
}

export function patchProjectDetail(target: HTMLElement, source: HTMLElement) {
  if (target === source) {
    for (const child of children(target)) remember(child)
  } else patchChildren(target, source)
}
