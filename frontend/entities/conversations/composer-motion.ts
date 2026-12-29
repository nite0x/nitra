import type {ComposerActivityEffect} from "./composer-activity"

type Draw = (phase: number) => void
type Frame = {ctx: CanvasRenderingContext2D; w: number; h: number; r: number; blue: string}

// Cache points about one CSS pixel apart along the straight edges and quarter circles.
function flowBorder({ctx, w, h, r}: Frame): Draw {
  const arc = (Math.PI * r) / 2
  const length = 2 * (w + h - 4 * r) + 4 * arc
  const count = Math.ceil(length)
  const points = Array.from({length: count}, (_, i) => {
    let distance = (i * length) / count
    let x = r,
      y = r
    for (let side = 0; side < 4; side++) {
      const straight = (side % 2 ? h : w) - 2 * r
      const angle = (side * Math.PI) / 2
      const dx = Math.cos(angle),
        dy = Math.sin(angle)
      if (distance <= straight) return [x + dx * distance + dy * r, y + dy * distance - dx * r]
      x += dx * straight
      y += dy * straight
      distance -= straight
      if (distance <= arc)
        return [x + r * Math.sin(angle + distance / r), y - r * Math.cos(angle + distance / r)]
      distance -= arc
    }
    return [r, 0]
  })
  const segments = Math.ceil((count * 0.3) / 3)
  const band = Array.from({length: segments}, (_, i) => {
    const u = (i + 0.5) / segments
    return {color: `hsl(${258 - 60 * u} 95% 59%)`, alpha: Math.sin(Math.PI * u) ** 2}
  })
  return (phase) => {
    const start = (phase + 0.03) * count
    const index = Math.floor(start),
      fraction = start - index
    ctx.lineWidth = 1.6
    for (let i = 0; i < segments; i++) {
      const j = index + i * 3
      const a = points[j % count],
        b = points[(j + 1) % count]
      const c = points[(j + 3) % count],
        d = points[(j + 4) % count]
      ctx.strokeStyle = band[i].color
      ctx.globalAlpha = band[i].alpha
      ctx.beginPath()
      ctx.moveTo(a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction)
      ctx.lineTo(c[0] + (d[0] - c[0]) * fraction, c[1] + (d[1] - c[1]) * fraction)
      ctx.stroke()
    }
  }
}

function breatheBorder({ctx, w, h, r, blue}: Frame): Draw {
  const path = new Path2D()
  path.roundRect(0, 0, w, h, r)
  return (phase) => {
    ctx.globalAlpha = 0.16 + 0.63 * (0.5 + 0.5 * Math.sin(2 * Math.PI * phase))
    ctx.strokeStyle = blue
    ctx.lineWidth = 1.3
    ctx.stroke(path)
  }
}

function waveBorder({ctx, w, r}: Frame): Draw {
  const width = Math.min(w * 0.32, w - 2 * r)
  const gradient = ctx.createLinearGradient(0, 0, width, 0)
  ;["#569bff00", "#539aff80", "#007bff", "#678cff80", "#678cff00"].forEach((color, i) => {
    gradient.addColorStop(i / 4, color)
  })
  return (phase) => {
    const x = r + (w - width - 2 * r) * (0.5 - 0.5 * Math.cos(2 * Math.PI * (phase + 0.29)))
    ctx.save()
    ctx.translate(x, 0)
    ctx.fillStyle = gradient
    ctx.fillRect(0, -1, width, 2)
    ctx.restore()
  }
}

const effects = {flow: flowBorder, breathe: breatheBorder, wave: waveBorder}

export function animate(
  canvas: HTMLCanvasElement,
  effect: ComposerActivityEffect,
  rate: {current: number},
  phase: {current: number},
) {
  const ctx = canvas.getContext("2d")
  if (!ctx) return
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)")
  const duration = effect === "breathe" ? 3600 : 6000
  let visible = false,
    request = 0,
    previous = 0
  let draw: Draw | undefined
  let width = 0,
    height = 0
  function tick(now: number) {
    if (!draw || !ctx) return
    if (previous)
      phase.current = (phase.current + (Math.min(now - previous, 64) * rate.current) / duration) % 1
    previous = now
    ctx.clearRect(-2, -2, width + 2, height + 2)
    draw(phase.current)
    request = requestAnimationFrame(tick)
  }
  function sync() {
    cancelAnimationFrame(request)
    previous = 0
    if (
      visible &&
      draw &&
      !document.hidden &&
      !motion.matches &&
      !document.documentElement.hasAttribute("data-workspace-inactive")
    )
      request = requestAnimationFrame(tick)
  }
  function resize() {
    if (!canvas || !ctx || width < 4 || height < 4) {
      draw = undefined
      return
    }
    const style = getComputedStyle(canvas.parentElement ?? canvas)
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    const x = canvas.width / width,
      y = canvas.height / height
    // Include one pixel of overscan on each side for strokes wider than the static border.
    ctx.setTransform(x, 0, 0, y, x * 1.5, y * 1.5)
    const r = Math.max(
      0,
      Math.min(Number.parseFloat(style.borderTopLeftRadius), width / 2 - 1, height / 2 - 1) - 0.5,
    )
    draw = effects[effect]({ctx, w: width - 3, h: height - 3, r, blue: style.color})
    if (visible && !document.hidden && !motion.matches) draw(phase.current)
  }
  const size = new ResizeObserver(([entry]) => {
    width = entry.contentRect.width
    height = entry.contentRect.height
    const initialized = !!draw
    resize()
    if (!initialized || !draw) sync()
  })
  const view = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    sync()
  })
  const host = new MutationObserver(() => {
    resize()
    sync()
  })
  host.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-workspace-inactive", "data-color-scheme", "data-accent"],
  })
  size.observe(canvas)
  view.observe(canvas)
  motion.addEventListener("change", sync)
  document.addEventListener("visibilitychange", sync)
  window.addEventListener("resize", checkScale)
  function checkScale() {
    if (canvas && canvas.width !== Math.round(width * window.devicePixelRatio)) resize()
  }
  return () => {
    cancelAnimationFrame(request)
    size.disconnect()
    view.disconnect()
    host.disconnect()
    motion.removeEventListener("change", sync)
    document.removeEventListener("visibilitychange", sync)
    window.removeEventListener("resize", checkScale)
  }
}
