const key = "nitra:toolbar-order:v1"
const defaults = ["assistant", "runs", "projects", "issues", "features", "search", "new", "conversations"]

function readOrder() {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "[]")
    if (Array.isArray(saved)) return [...new Set([...saved.filter(id => defaults.includes(id)), ...defaults])]
  } catch {}
  return defaults
}

// Keep the buttons in their original React roots, including the More apps menu.
export function setupToolbarOrder() {
  const toolbar = document.querySelector<HTMLElement>(".floating-toolbar")
  if (!toolbar) return
  const bar = toolbar
  let order = readOrder()
  const items = new Map<string, HTMLElement>()
  function layout() {
    items.clear()
    for (const el of bar.querySelectorAll<HTMLElement>(".rail-activity > [data-view], .run-dock, [data-tool], .window-conversations-trigger, .window-functions")) {
      const id = el.dataset.view || el.dataset.tool || (el.matches(".run-dock") ? "runs" : el.matches(".window-functions") ? "features" : "conversations")
      if (order.includes(id)) items.set(id, el)
    }
    const density = bar.dataset.density
    let index = 0
    for (const id of order) {
      const item = items.get(id)
      if (!item) continue
      const group = density !== "minimal" && index === 2
      item.style.order = String(++index)
      item.toggleAttribute("data-group-start",group)
    }
  }
  bar.dataset.sortable = ""
  layout()
  const observer = new MutationObserver(layout)
  observer.observe(bar, {childList:true, subtree:true, attributes:true, attributeFilter:["data-density"]})
  const events = new AbortController()
  const options = {capture:true, signal:events.signal}
  let drag: {id:string, pointer:number, x:number, y:number, target:string, after:boolean, marker?:HTMLElement} | undefined
  let suppress = false
  function cancel() {
    if (drag && bar.hasPointerCapture(drag.pointer)) bar.releasePointerCapture(drag.pointer)
    drag?.marker?.remove()
    bar.removeAttribute("data-sorting")
    drag = undefined
  }
  window.addEventListener("pointerdown", event => {
    if (!event.isPrimary) return
    cancel()
    suppress = false
    if (event.button || event.ctrlKey || !(event.target instanceof Element)) return
    const button = event.target.closest("button:enabled")
    if (!button) return
    for (const [id, el] of items) {
      if (el.contains(button)) drag = {id, pointer:event.pointerId, x:event.clientX, y:event.clientY, target:id, after:false}
    }
  }, options)
  bar.addEventListener("dragstart", event => { if (drag) event.preventDefault() }, options)
  window.addEventListener("pointermove", event => {
    if (!drag || drag.pointer !== event.pointerId) return
    if (!drag.marker) {
      if (Math.hypot(event.clientX-drag.x,event.clientY-drag.y) < 6) return
      suppress = true
      bar.dataset.sorting = ""
      bar.setPointerCapture(event.pointerId)
      drag.marker = document.createElement("div")
      drag.marker.className = "toolbar-drop-line"
      document.body.append(drag.marker)
    }
    event.preventDefault()
    let distance = Infinity
    for (const [id, el] of items) {
      const rect = el.getBoundingClientRect()
      const horizontal = bar.hasAttribute("data-horizontal")
      const delta = horizontal ? event.clientX - rect.left - rect.width/2 : event.clientY - rect.top - rect.height/2
      if (!rect.height || Math.abs(delta) >= distance) continue
      distance = Math.abs(delta)
      drag.target = id
      drag.after = delta > 0
      drag.marker.toggleAttribute("data-horizontal",horizontal)
      drag.marker.style.left = `${horizontal ? drag.after ? rect.right+1 : rect.left-3 : rect.left}px`
      drag.marker.style.top = `${horizontal ? rect.top : drag.after ? rect.bottom+1 : rect.top-3}px`
    }
  }, options)
  window.addEventListener("pointerup", event => {
    if (!drag || drag.pointer !== event.pointerId) return
    const {id, target, after, marker} = drag
    cancel()
    if (!marker || id === target) return
    order = order.filter(value => value !== id)
    order.splice(order.indexOf(target) + Number(after), 0, id)
    layout()
    try { localStorage.setItem(key, JSON.stringify(order)) } catch {}
  }, options)
  window.addEventListener("click", event => {
    if (suppress && event.detail) {
      suppress = false
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }, options)
  window.addEventListener("keydown", event => { if (event.key === "Escape") cancel() }, options)
  window.addEventListener("pointercancel", cancel, options)
  window.addEventListener("blur", cancel, {signal:events.signal})
  return () => { cancel(); events.abort(); observer.disconnect(); delete bar.dataset.sortable }
}
