import {useEffect, useState} from "react"
import type {SidebarMode} from "./sidebar-layout"
import type {ProjectRailState} from "@/features/conversations/list/sidebar-controller"

export function useRailDensity(mode:SidebarMode, rail?:ProjectRailState) {
  const [focus,setFocus] = useState(() => {
    try {return localStorage.getItem("nitra:focus-toolbar")==="true"} catch {return false}
  })
  const toggleFocus = () => {
    setFocus(!focus)
    try {localStorage.setItem("nitra:focus-toolbar",String(!focus))} catch {}
  }
  const [short,setShort] = useState(() => window.innerHeight < 420)
  useEffect(() => {
    const resize = () => setShort(last => window.innerHeight < (last ? 460 : 420))
    window.addEventListener("resize",resize)
    return () => window.removeEventListener("resize",resize)
  },[])
  const projects = rail?.projects ?? []
  const minimal = mode !== "docked" && (focus || short)
  // Conversations represents all groups in the floating toolbar.
  const waiting = projects.reduce((sum,item) => sum+item.waiting,0)
  const status = waiting ? "waiting" : (["failed","unread","running"] as const).find(key => projects.some(item => item.group[key]))
  return {focus,toggleFocus,minimal,waiting,status}
}
