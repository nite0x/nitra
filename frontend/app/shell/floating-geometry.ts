export const positions = ["top-left","middle-left","bottom-left","top-right","middle-right","bottom-right"] as const
export const variants = ["mini","compact","full"] as const
export type Preferences = {
  position: typeof positions[number]
  orientation: "horizontal" | "vertical"
  variant: typeof variants[number]
}
export type Point = {x: number; y: number}
type Box = Pick<DOMRect, "left" | "right" | "top" | "bottom">
export type Area = {width: number; height: number; header: number; obstacles: Box[]}
const buffer = 16
const upper = .3
const lower = .7
const margin = 12

export function normalize(value?: Partial<Preferences>): Preferences {
  const position = positions.find(item => item === value?.position) ?? "top-left"
  return {
    position,
    orientation: !position.startsWith("middle") && value?.orientation === "horizontal" ? "horizontal" : "vertical",
    variant: variants.find(item => item === value?.variant) ?? "compact",
  }
}

export function restore(raw: string | null) {
  try { return normalize(JSON.parse(raw ?? "{}")) }
  catch { return normalize({position: positions.find(item => item === raw)}) }
}

export function snap({x,y}: Point, {width,height,header}: Area, previous: Preferences): Preferences {
  const left = Math.abs(x-width/2) <= buffer ? previous.position.endsWith("left") : x < width/2
  const top = Math.max(0,y-header)
  const bottom = Math.max(0,height-y)
  const delta = Math.min(x,width-x) - Math.min(top,bottom)
  const orientation = Math.abs(delta) <= buffer ? previous.orientation : delta > 0 ? "horizontal" : "vertical"
  const available = height-header
  const band = orientation === "horizontal"
    ? (Math.abs(top-bottom) <= 2*buffer ? previous.position.startsWith("top") : top < bottom) ? "top" : "bottom"
    : top < available*upper + (previous.position.startsWith("top") ? buffer : -buffer) ? "top"
    : top > available*lower + (previous.position.startsWith("bottom") ? -buffer : buffer) ? "bottom" : "middle"
  return {...previous, position: `${band}-${left ? "left" : "right"}`, orientation}
}

// Border and padding total 10px. Actions, controls, grip and dividers have fixed, square-axis metrics.
export function lengthFor(variant: Preferences["variant"], local: boolean, tight: boolean) {
  if (variant === "mini") return 68
  const full = variant === "full"
  const actions = (full ? 10 : 6) - Number(!local)
  return 10 + actions*34 + 16 + (full ? 24 : 48) + (full ? 18 : 9) + (tight ? 0 : 2*(actions+3))
}

export function placement(pref: Preferences, area: Area, local = true) {
  const left = pref.position.endsWith("left")
  const top = pref.position.startsWith("top")
  const middle = pref.position.startsWith("middle")
  function fit(horizontal: boolean) {
    const x = left ? margin : area.width-margin-44
    const y = top ? area.header+margin : area.height-margin-44
    const start = horizontal ? margin : area.header+margin
    const end = (horizontal ? area.width : area.height)-margin
    let ranges = [[start,end]]
    for (const box of area.obstacles) {
      if (horizontal ? box.bottom <= y || box.top >= y+44 : box.right <= x || box.left >= x+44) continue
      const before = (horizontal ? box.left : box.top)-margin
      const after = (horizontal ? box.right : box.bottom)+margin
      ranges = ranges.flatMap(([a,b]) => [[a,Math.min(b,before)],[Math.max(a,after),b]]).filter(([a,b]) => b-a >= 44)
    }
    const normal = lengthFor(pref.variant,local,false)
    const minimum = lengthFor(pref.variant,local,true)
    const anchor = middle ? (start+end)/2 : (horizontal ? left : top) ? start : end
    const candidates = (ranges.length ? ranges : [[start,end]]).map(([a,b]) => {
      const tight = b-a < normal
      const length = Math.max(1,Math.min(b-a,tight ? minimum : normal))
      const offset = middle ? length/2 : anchor === start ? 0 : length
      const origin = Math.max(a,Math.min(b-length,anchor-offset))
      return {origin,length,tight, distance: Math.abs(origin+offset-anchor)}
    })
    const best = candidates.sort((a,b) => b.length-a.length || a.distance-b.distance)[0]
    return {
      x: horizontal ? best.origin : x, y: horizontal ? y : best.origin,
      width: horizontal ? best.length : 44, height: horizontal ? 44 : best.length,
      horizontal, tight: best.tight, fits: !!ranges.length && best.length >= minimum,
    }
  }
  const primary = fit(!middle && pref.orientation === "horizontal")
  if (!middle && !primary.fits) {
    const other = fit(!primary.horizontal)
    if (other.fits) return other
  }
  return primary
}
