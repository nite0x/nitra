import {useEffect, useState} from "react"
import type {SidebarMode} from "./sidebar-layout"
import type {ProjectRailState} from "@/features/conversations/list/sidebar-controller"

const pinsKey = "nitra:rail-pins:v1"
function readPins(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(pinsKey) || "[]")
    if (Array.isArray(value)) return value.filter(key => typeof key === "string")
  } catch {}
  return []
}

export function useRailDensity(mode:SidebarMode, rail?:ProjectRailState) {
  const [focus,setFocus] = useState(() => {
    try {return localStorage.getItem("nitra:focus-toolbar")==="true"} catch {return false}
  })
  const toggleFocus = () => {
    setFocus(!focus)
    try {localStorage.setItem("nitra:focus-toolbar",String(!focus))} catch {}
  }
  const [pins,setPins] = useState(readPins)
  const [short,setShort] = useState(() => window.innerHeight < 420)
  useEffect(() => {
    const resize = () => setShort(last => window.innerHeight < (last ? 460 : 420))
    window.addEventListener("resize",resize)
    return () => window.removeEventListener("resize",resize)
  },[])
  const togglePin = (key:string) => {
    const current = readPins()
    const next = current.includes(key) ? current.filter(item => item !== key) : [...current,key]
    setPins(next)
    try { localStorage.setItem(pinsKey,JSON.stringify(next)) } catch {}
  }
  const projects = rail?.projects ?? []
  const pinned = (key:string) => pins.includes(key)
  const minimal = mode === "floating" && (focus || short)
  // Conversations represents all groups in both compact and floating toolbars.
  const waiting = projects.reduce((sum,item) => sum+item.waiting,0)
  const status = waiting ? "waiting" : (["failed","unread","running"] as const).find(key => projects.some(item => item.group[key]))
  return {focus,toggleFocus,projects,pinned,togglePin,minimal,waiting,status}
}
