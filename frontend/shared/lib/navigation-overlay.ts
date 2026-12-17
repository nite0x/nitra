import {useLayoutEffect, useRef} from "react"

// Shell islands and Run Center live in separate bundles and React roots.
const eventName = "nitra:navigation-overlay"
export function useNavigationOverlay(name:string, open:boolean, dismiss:()=>void) {
  const latest = useRef(dismiss)
  latest.current = dismiss
  useLayoutEffect(() => {
    const receive = (event: Event) => {
      if ((event as CustomEvent).detail !== name) latest.current()
    }
    window.addEventListener(eventName,receive)
    return () => window.removeEventListener(eventName,receive)
  },[name])
  useLayoutEffect(() => {
    if (open) window.dispatchEvent(new CustomEvent(eventName,{detail:name}))
  },[name,open])
}
