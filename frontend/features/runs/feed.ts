import {hostCapabilities} from "@/shared/lib/host-capabilities"
import { useCallback, useEffect, useRef, useState } from "react"
import { redactExecution } from "@/entities/conversations/execution"
import { uiText as t } from "@/shared/i18n"
import { publishUnread } from "./state"
import { parentManaged } from "./relations"
import { request, token } from "./common"
import { active, done, keyOf, parentHandling, pending, phaseName, summarize, type Run } from "./model"

type Environment = { id: string; name: string; connected: boolean }
type Slice = { lifecycle?:boolean; query?:string; rows: Run[]; loaded: boolean; error?: string }
const local: Environment = { id: "local", name: t("本机"), connected: true }

export function reconcile(previous: Run[], next: Run[], env: Environment) {
  const prior = new Map(previous.map(row => [keyOf(row), row]))
  const fresh = new Map<string, Run>()
  for (const value of next) {
    if (!value.id || !value.kind || typeof value.status !== "string") continue
    const row = { ...value, environment: env.id, environment_name: env.name, title:redactExecution(value.title) }
    const key = keyOf(row)
    const old = fresh.get(key) || prior.get(key)
    // Process-local revisions may restart at zero. A fresh server snapshot
    // withdrawing access must still revoke controls from the previous process.
    if (old && (!row.pinned_at && (old.historical && !row.historical || old.superseded && !row.superseded) || old.review === "accepted" && row.review !== "accepted" ||
      (old.revision ?? 0) > (row.revision ?? 0) && !done(row.status) && !row.historical && !row.read_only && row.status !== "unknown" && old.status !== "unknown" ||
      done(old.status) && (active(row.status) || row.status === "waiting") || JSON.stringify(old) === JSON.stringify(row))) {
      fresh.set(key, old)
    } else fresh.set(key, row)
  }
  return [...fresh.values()].sort((a,b) => b.started - a.started || keyOf(a).localeCompare(keyOf(b)))
}

// Stream payloads invalidate a snapshot, never carry actions. A lost connection
// is covered by the shared periodic refresh and the first event on reconnect.
async function subscribe(environment: string, signal: AbortSignal, invalidate: () => void) {
  const response = await fetch("/api/runs/events", {
    headers: { "X-Environment-ID": environment, "X-CSRF-Token": token }, signal,
  })
  if (!response.ok || !response.body || !response.headers.get("Content-Type")?.startsWith("text/event-stream")) return
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ""
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (done) break
      const events = (buffer + value).split("\n\n")
      buffer = events.pop() || ""
      if (buffer.length > 1024) break
      if (events.some(event => event.trim() === "data: 1")) invalidate()
    }
  } finally {
    await reader.cancel()
  }
}

export function useRuns(open: boolean, detail: string, history: boolean) {
  const [slices, setSlices] = useState(new Map<string, Slice>())
  const [notice, setNotice] = useState<{key: string; text: string} | null>(null)
  const [away, setAway] = useState<string[]>([])
  const [environments, setEnvironments] = useState([local])
  const [inventoryError, setInventoryError] = useState("")
  const prev = useRef(new Map<string, Run[]>())
  const hidden = useRef(new Map<string, Run[]>())
  const [revision, advance] = useState(0)
  const refresh = useCallback(() => advance(x => x+1), [])
  const [visible, setVisible] = useState(!document.hidden)
  useEffect(() => {
    const change = () => {
      if (document.hidden) hidden.current = new Map(prev.current)
      else if (visible) refresh() // The host also signals activation without a hidden transition.
      setVisible(!document.hidden)
    }
    document.addEventListener("visibilitychange", change)
    window.addEventListener("online", refresh)
    window.addEventListener("workhub:runs-changed", refresh)
    return () => {
      document.removeEventListener("visibilitychange", change)
      window.removeEventListener("online", refresh)
      window.removeEventListener("workhub:runs-changed", refresh)
    }
  }, [refresh, visible])

  // Keep a single environment inventory and drop disconnected sources immediately.
  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    const { signal } = controller
    let timer: number
    const inventory = async () => {
      try {
        const data = await request<{environments: Environment[]}>("/api/environments", { signal })
        if (signal.aborted) return
        const remote = data.environments.filter(env => env.id && env.id !== "local")
        const connected = [local, ...remote.filter(env => env.connected)]
        setEnvironments(old => JSON.stringify(connected) === JSON.stringify(old) ? old : connected)
        setInventoryError(remote.filter(e => !e.connected).map(e => e.name+" · "+t("连接中断，状态待确认")).join(" · "))
        for (const id of prev.current.keys()) if (!connected.some(e => e.id === id)) {
          prev.current.delete(id)
          publishUnread(id,[])
        }
      } catch {
        if (!signal.aborted) setInventoryError(t("连接中断，状态待确认"))
      }
      if (!signal.aborted) timer = window.setTimeout(inventory, open ? 15000 : 60000)
    }
    void inventory()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [visible, open])

  const readers = useRef(new Map<string, () => void>())
  useEffect(() => {
    if (!visible || !open) return
    const controller = new AbortController()
    const { signal } = controller
    const timers = new Map<string, number>()
    for (const {id} of environments) {
      const connect = () => {
        void subscribe(id, signal, () => readers.current.get(id)?.()).catch(() => {}).finally(() => {
          if (!signal.aborted) timers.set(id, window.setTimeout(connect, 5000))
        })
      }
      connect()
    }
    return () => {
      controller.abort()
      for (const timer of timers.values()) clearTimeout(timer)
    }
  }, [visible, open, environments])

  // A query change cancels the entire previous generation before starting the
  // next. Within a generation each environment serializes its own requests.
  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    const { signal } = controller
    const timers = new Map<string, number>()
    const dispatch = readers.current
    for (const env of environments) {
      const {id} = env
      const params = new URLSearchParams({lifecycle:"1"})
      if (open) {
        params.set("desk", "1")
        params.set("cards", "1")
        if (hostCapabilities.services && id === "local") params.set("ports", "1")
        if (history) params.set("history", "1")
        if (detail) {
          const [target, kind, session, run] = JSON.parse(detail)
          if (target === id) {
            params.set(kind, kind === "agent" ? session : run)
            params.set("run", run)
          }
        }
      }
      // Stream invalidations can arrive for every output chunk. Coalesce
      // them per environment, and probe local listeners at the normal cadence.
      let nextRead = 0
      let nextPorts = 0
      let reading = false
      let dirty = false
      const poll = async () => {
        if (signal.aborted) return
        if (reading) { dirty = true; return }
        clearTimeout(timers.get(id))
        const remaining = nextRead - Date.now()
        if (remaining > 0) {
          timers.set(id, window.setTimeout(poll, remaining))
          return
        }
        nextRead = Date.now() + 350
        reading = true
        dirty = false
        const timeout = new AbortController()
        const deadline = window.setTimeout(() => timeout.abort(), 12000)
        try {
          const probe = params.has("ports") && Date.now() >= nextPorts
          const query = new URLSearchParams(params)
          if (!probe) query.delete("ports")
          const data = await request<Run[] | {rows:Run[];unread_sessions:string[]}>("/api/runs?" + query, {
            environment:id, signal:AbortSignal.any([signal, timeout.signal]),
          })
          if (signal.aborted) return
          const next = Array.isArray(data) ? data : data.rows
          // A retry replays the original command and its execution settings.
          // Remote users can continue the conversation with a fresh message.
          if (!hostCapabilities.retryRun) for (const row of next) row.can_retry = false
          if (!Array.isArray(data)) publishUnread(id,data.unread_sessions || [])
          const old = prev.current.get(id)
          if (probe) nextPorts = Date.now() + 3000
          if (params.has("ports") && !probe && old) {
            const previous = new Map(old.filter(row => row.ports?.length).map(row => [keyOf(row), row]))
            for (const row of next) {
              const last = previous.get(keyOf({...row, environment:id}))
              if (last && row.status === "running" && row.pid === last.pid && row.started === last.started)
                row.ports = last.ports
            }
          }
          const rows = reconcile(old || [], next, env)
          const lookup = new Map(parentManaged(old || []).map(row => [keyOf(row), row]))
          const pendingReviews = new Set(rows.filter(r => r.review === "pending" && !r.historical).map(keyOf))
          if (old && (old.some(row => row.review === "pending" && !row.historical && !pendingReviews.has(keyOf(row))) ||
              [...pendingReviews].some(key => lookup.get(key)?.review !== "pending"))) {
            window.dispatchEvent(new Event("workhub:review-changed"))
          }
          const visibleRows = parentManaged(rows.filter(row => !row.historical))
          const changes = visibleRows.filter(row => {
            const prior = lookup.get(keyOf(row))
            if (row[parentHandling]) return false
            if (!prior) return !!old && (pending(row) || row.unread && !row.pinned_at)
            return (!pending(prior) && pending(row)) || (!done(prior.status) && done(row.status)) ||
              (!!row.request_id && prior.request_id !== row.request_id)
          })
          if (changes.length) setNotice({key:keyOf(changes[0]), text:changes.map(r => r.title+" · "+phaseName(r)).join(" · ")})
          const before = hidden.current.get(id)
          if (before) {
            const previous = new Map(before.map(r => [keyOf(r), summarize(r)]))
            const changed = visibleRows.filter(r => previous.get(keyOf(r)) !== summarize(r)).map(keyOf)
            if (changed.length) setAway(keys => [...new Set([...keys,...changed])])
            hidden.current.delete(id)
          }
          prev.current.set(id, rows)
          setSlices(current => {
            const prior = current.get(id)
            if (prior?.loaded && prior.query === detail+history && !prior.error && prior.rows.length === rows.length &&
              prior.rows.every((v,i) => v === rows[i])) return current
            return new Map(current).set(id, {rows,lifecycle:!Array.isArray(data),loaded:true,query:detail+history})
          })
        } catch (error) {
          if (!signal.aborted) setSlices(current => new Map(current).set(id, {
            lifecycle:current.get(id)?.lifecycle,rows:(prev.current.get(id) || []).map(row => ({...row,read_only:true})), loaded:prev.current.has(id), error:env.name+" · "+t("连接中断，状态待确认")+" · "+redactExecution(String(error)),
          }))
        } finally {
          reading = false
          clearTimeout(deadline)
          if (!signal.aborted) timers.set(id, window.setTimeout(poll, dirty ? 80 : open ? 3000 : 10000))
        }
      }
      dispatch.set(id, poll)
      void poll()
    }
    return () => {
      controller.abort()
      dispatch.clear()
      for (const timer of timers.values()) clearTimeout(timer)
    }
  }, [visible, open, environments, history, detail])
  useEffect(() => {
    if (revision) for (const read of readers.current.values()) read()
  }, [revision])
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 8000)
    return () => clearTimeout(timer)
  }, [notice])
  const activeSlices = environments.map(env => slices.get(env.id))
  const selected = detail && slices.get(JSON.parse(detail)[0])
  return {
    environments, supportsState:(id:string) => slices.get(id)?.lifecycle === true,
    sourceError:(row:Run) => slices.get(row.environment)?.error,
    loading:(selected ? [selected] : activeSlices).some(slice => !slice?.error && slice?.query !== detail+history),
    rows:activeSlices.flatMap(slice => slice?.rows || []),
    loaded:activeSlices.every(slice => slice?.loaded || slice?.error) && activeSlices.some(slice => slice?.loaded),
    error:[inventoryError,...activeSlices.map(slice => slice?.error)].filter(Boolean).join(" · "),
    away, clear:() => setAway([]), notice, dismiss:() => setNotice(null), refresh,
  }
}
