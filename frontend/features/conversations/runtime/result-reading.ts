import {useMemo} from "react"
import type {ChatController} from "./controller"

interface Receipt {
  kind: string
  session: string
  id: string
  turn_id?: string
  read_at?: number
  unread?: boolean
  unread_at?: number
  status: string
}

export function resultQuery(session:string, run:string) {
  return `/api/runs?${new URLSearchParams({desk:"1", history:"1", cards:"1", summary:"1", agent:session, run})}`
}

export function resultVisible(node: HTMLElement) {
  const doc = node.ownerDocument
  if (!node.isConnected || doc.hidden || !doc.hasFocus() || doc.documentElement.hasAttribute("data-workspace-inactive") ||
    node.closest("[hidden],[inert],[aria-hidden=true]") ||
    node.checkVisibility?.({opacityProperty:true,visibilityProperty:true}) === false) return false
  const rect = node.getBoundingClientRect()
  const viewport = node.closest('[data-slot="aui_thread-viewport"]')?.getBoundingClientRect()
  const left = Math.max(0,rect.left,viewport?.left ?? 0)
  const top = Math.max(0,rect.top,viewport?.top ?? 0)
  const right = Math.min(doc.documentElement.clientWidth,rect.right,viewport?.right ?? Infinity)
  const bottom = Math.min(doc.documentElement.clientHeight,rect.bottom,viewport?.bottom ?? Infinity)
  if (right-left < Math.min(64,rect.width/2) || bottom-top < Math.min(32,rect.height/2) || right<=left || bottom<=top) return false
  // Intersection alone cannot see another pane, drawer or the overlaid composer.
  return node.contains(doc.elementFromPoint((left+right)/2,(top+bottom)/2))
}

const dwell = 700

// One observer per mounted conversation. Observe the final answer and its
// compact status, never the streaming transcript or a whole conversation.
export function useResultReading(controller:ChatController,session?:string) {
  return useMemo(() => {
    if (!session || typeof IntersectionObserver === "undefined") return
    const {environment,request} = controller.options
    const observed = new Map<Element,HTMLElement>()
    const intersecting = new Set<Element>()
    const blocked = new Set<string>()
    const read = new Set<string>()
    const pending = new Map<string,AbortController>()
    let subscriptions:AbortController | undefined
    const inView = (id:string, visible:boolean) => {
      for (const node of intersecting) {
        if (observed.get(node)?.dataset.runId === id && (!visible || resultVisible(node as HTMLElement))) return true
      }
      return false
    }
    const consider = (button:HTMLElement) => {
      const {runId:id,turnId} = button.dataset
      if (!id || read.has(id) || blocked.has(id) || pending.has(id) || !inView(id,true)) return
      const abort = new AbortController()
      const timer = window.setTimeout(async () => {
        const valid = () => !abort.signal.aborted && controller.getSnapshot().session?.id===session &&
          !controller.opening && !controller.getSnapshot().loading && !blocked.has(id) && inView(id,true)
        try {
          if (!valid()) return
          const rows = await request<Receipt[]>(resultQuery(session,id),{signal:abort.signal,cache:"no-store"})
          const row = rows.find(r=>r.kind==="agent" && r.session===session && r.id===id && (!turnId || turnId===r.turn_id))
          if (!valid() || !row || !["completed","succeeded","failed","errored","stopped","interrupted","canceled","cancelled"].includes(row.status)) return
          if (row.unread) {
            const input = {session,id,action:"auto_read",unread_at:row.unread_at || 0}
            const response = await request<{ok:boolean}>("/api/runs/state",{method:"POST",body:JSON.stringify(input),signal:abort.signal})
            if (abort.signal.aborted || !response.ok) return
            window.dispatchEvent(new CustomEvent("workhub:run-state",{detail:{environment,session,id,action:"read"}}))
            window.dispatchEvent(new Event("workhub:runs-changed"))
          }
          // The live terminal event can precede its durable receipt.
          if (row.unread || row.read_at) read.add(id)
        } catch {
          // A stale read cannot supersede a manual unread. Retry on re-entry.
        } finally {
          if (pending.get(id)===abort) pending.delete(id)
        }
      },dwell)
      abort.signal.addEventListener("abort",()=>window.clearTimeout(timer),{once:true})
      pending.set(id,abort)
    }
    const cancel = (id:string) => { pending.get(id)?.abort(); pending.delete(id) }
    const check = () => {
      for (const id of pending.keys()) if (!inView(id,true)) cancel(id)
      for (const id of blocked) if (!inView(id,false)) blocked.delete(id)
      for (const node of intersecting) {
        const button = observed.get(node)
        if (button) consider(button)
      }
    }
    const observer = new IntersectionObserver(entries=>{
      for (const entry of entries) {
        if (entry.isIntersecting && entry.intersectionRect.height > 0 && observed.has(entry.target)) intersecting.add(entry.target)
        else intersecting.delete(entry.target)
      }
      for (const id of read) if (!inView(id,false)) read.delete(id)
      check()
    })
    return (button:HTMLElement | null) => {
      if (!button?.dataset.runId) return
      if (!subscriptions) {
        subscriptions = new AbortController()
        const {signal} = subscriptions
        let loading = controller.opening || controller.getSnapshot().loading
        const unsubscribe = controller.subscribe(()=>{
          const next = controller.opening || controller.getSnapshot().loading
          if (loading && !next) check()
          loading = next
        })
        signal.addEventListener("abort",unsubscribe,{once:true})
        for (const event of ["focus","blur","online","pageshow","workhub:reader-resize","workhub:run-unread"]) window.addEventListener(event,check,{signal})
        for (const event of ["visibilitychange","toggle","focusin","scroll","transitionend"]) document.addEventListener(event,check,{signal,capture:true})
        window.addEventListener("workhub:run-state",event=>{
          const detail = (event as CustomEvent).detail
          if (detail?.session!==session || detail.environment!==environment || detail.action!=="unread") return
          const id = detail.id
          cancel(id)
          read.delete(id)
          if (inView(id,false)) blocked.add(id)
        },{signal})
      }
      const targets:Element[] = [button]
      const answer = button.closest('[data-role="assistant"]')?.querySelector('[data-slot="aui_assistant-message-content"]')?.lastElementChild
      if (answer && !answer.matches(".chat-process,.chat-progress") && !answer.querySelector("[data-execution-block]")) targets.push(answer)
      for (const node of targets) {
        observed.set(node,button)
        observer.observe(node)
      }
      return () => {
        for (const node of targets) {
          observer.unobserve(node)
          observed.delete(node)
          intersecting.delete(node)
        }
        cancel(button.dataset.runId || "")
        if (!observed.size) {
          // React Activity detaches refs while retaining the conversation DOM.
          read.clear()
          blocked.clear()
          observer.disconnect()
          subscriptions?.abort()
          subscriptions = undefined
        }
      }
    }
  }, [controller,session])
}
