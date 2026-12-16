import {useEffect, useLayoutEffect, useRef, useState} from "react"
import {type ComposerActivityEffect, useComposerActivity} from "./composer-activity"

function ActivityCanvas({effect, speed}: {effect: ComposerActivityEffect; speed: number}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const rate = useRef(speed)
  const phase = useRef(0)
  useLayoutEffect(() => {
    rate.current = speed
  }, [speed])
  useLayoutEffect(() => {
    const canvas = ref.current
    if (!canvas || !window.CanvasRenderingContext2D || !window.ResizeObserver || !window.IntersectionObserver) return
    let disposed = false
    let stop: (() => void) | undefined
    const path = "/ui/composer-motion.js"
    import(/* @vite-ignore */ path)
      .then((motion: typeof import("./composer-motion")) => {
        if (!disposed) stop = motion.animate(canvas, effect, rate, phase)
      })
      .catch(() => {
        if (!disposed) canvas.dataset.static = "true"
      })
    return () => {
      disposed = true
      stop?.()
    }
  }, [effect])
  return <canvas ref={ref} />
}

export function ComposerActivityBorder({
  active,
  preview,
}: {
  active: boolean
  preview?: ComposerActivityEffect
}) {
  const settings = useComposerActivity()
  const [retained, setRetained] = useState(false)
  useEffect(() => {
    if (active) {
      setRetained(true)
      return
    }
    if (!retained) return
    const timer = window.setTimeout(() => setRetained(false), 300)
    return () => window.clearTimeout(timer)
  }, [active, retained])
  if (!settings.enabled || (!active && !retained)) return null
  return (
    <span
      aria-hidden="true"
      className="composer-activity"
      data-active={active}
      data-effect={preview ?? settings.effect}
    >
      <span>
        <span style={{opacity: settings.brightness}}>
          <ActivityCanvas effect={preview ?? settings.effect} speed={settings.speed} />
        </span>
      </span>
    </span>
  )
}
