// Injected only by web:watch. Keep edits outside React and the saved preferences.
const root = document.documentElement
const changes = new Map()
const presets = {
  Flat: {
    "--layout-padding": "0px", "--layout-gap": "0px", "--panel-radius": "0px",
    "--panel-border-width": "0px", "--panel-shadow": "none", "--panel-active-shadow": "none",
    "--layout-separator": "var(--panel-divider-color)",
  },
  Cards: {},
  "Content Cards": {
    "--sidebar-panel-background": "transparent", "--sidebar-panel-radius": "0px",
    "--sidebar-panel-border-width": "0px", "--sidebar-panel-shadow": "none",
  },
}
const inspector = document.createElement("section")
inspector.id = "panel-inspector"
inspector.hidden = true
inspector.style.cssText = "position:fixed;right:18px;bottom:18px;z-index:100000;display:grid;gap:10px;padding:16px;border-radius:14px;background:var(--nitra-surface);color:var(--nitra-foreground);box-shadow:var(--nitra-elevation-float);max-height:90vh;overflow:auto"
document.body.append(inspector)
document.addEventListener("keydown", event => {
  if (event.altKey && event.shiftKey && event.code === "KeyP") {
    event.preventDefault()
    inspector.hidden = !inspector.hidden
  }
})
function apply(key, value) {
  if (value) {
    changes.set(key, value)
    root.style.setProperty(key, value)
  } else {
    changes.delete(key)
    root.style.removeProperty(key)
  }
}
function button(text, action) {
  const el = document.createElement("button")
  el.style.cssText = "padding:4px 7px;border:1px solid var(--nitra-border);border-radius:7px;background:var(--nitra-subtle);color:inherit"
  el.textContent = text
  el.onclick = action
  return el
}
function select(options, current, change) {
  const el = document.createElement("select")
  for (const [label, value] of Object.entries(options)) el.add(new Option(label, value))
  el.value = current
  el.onchange = () => change(el.value)
  return el
}
let target = ""
function loadPreset(values) {
  for (const key of changes.keys()) apply(key, "")
  for (const [key, value] of Object.entries(values)) apply(key, value)
  render()
}
function render() {
  const presetsRow = document.createElement("div")
  presetsRow.style.cssText = "display:flex;gap:6px"
  for (const [name, values] of Object.entries(presets)) {
    presetsRow.append(button(name, () => loadPreset(values)))
  }
  inspector.replaceChildren(presetsRow, select({
    Global: "", Sidebar: "sidebar-", Conversation: "conversation-", Resource: "resource-", Terminal: "terminal-",
  }, target, value => { target = value; render() }))
  const prefix = "--" + target + "panel-"
  function row(label, key, control) {
    const line = document.createElement("label")
    line.style.cssText = "display:grid;grid-template-columns:120px 140px 32px;gap:6px;align-items:center"
    const reset = button("↺", () => { apply(key, ""); render() })
    reset.title = "Inherit " + (control.getAttribute("aria-label") || label)
    line.append(label, control, reset)
    inspector.append(line)
  }
  function range(label, key, max, fallback, format = n => n + "px") {
    const input = document.createElement("input")
    input.type = "range"
    input.max = max
    input.min = 0
    input.step = max === 20 ? "0.5" : "1"
    const style = getComputedStyle(root)
    const css = style.getPropertyValue(key) || style.getPropertyValue(fallback)
    input.value = max === 20 ? css.match(/([\d.]+)%/)?.[1] || "0" : parseFloat(css) || 0
    const caption = document.createElement("span")
    const update = () => { caption.textContent = label+" · "+input.value }
    update()
    input.setAttribute("aria-label", label)
    input.oninput = () => {
      update()
      apply(key, format(input.value))
    }
    row(caption, key, input)
  }
  range("Window edge", target ? prefix+"edge" : "--layout-padding", 16, "--layout-padding")
  range("Global gap", "--layout-gap", 16)
  range("Radius", prefix+"radius", 24, "--panel-radius")
  range("Border", prefix+"border-width", 2, "--panel-border-width")
  range("Opacity %", prefix+"border-color", 20, "--panel-border-color", n => "rgb(var(--panel-ink) / "+n+"%)")
  function choices(label, name, options) {
    const key = prefix+name
    row(label, key, select({Inherit:"", ...options}, changes.get(key) || "", value => apply(key, value)))
  }
  choices("Shadow", "shadow", {None:"none", Faint:"0 1px 3px #00000006", Light:"0 2px 6px #00000010", Medium:"0 4px 14px #00000020"})
  choices("Background", "background", {Panel:"var(--panel-surface)", Application:"var(--layout-background)", Transparent:"transparent"})
  choices("Active border", "active-border-color", {Weak:"rgb(var(--panel-ink) / 7%)", Off:"transparent"})
  const copy = button("Copy CSS", async () => {
    const css = Array.from(changes, ([name,value]) => "  "+name+": "+value+";").join("\n")
    try {
      await navigator.clipboard.writeText(":root {\n"+css+"\n}")
      copy.textContent = "Copied"
      setTimeout(() => { copy.textContent = "Copy CSS" }, 1200)
    } catch {
      const field = document.createElement("textarea")
      field.value = css
      inspector.append(field)
      field.select()
    }
  })
  inspector.append(copy, button("Reset all", () => loadPreset(presets.Cards)), button("Close", () => { inspector.hidden = true }))
}
render()
