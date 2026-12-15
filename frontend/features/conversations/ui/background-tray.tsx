import {BatchProgress} from "@/entities/conversations/batch-progress"
import {useEffect, useLayoutEffect, useRef, useState} from "react"
import {Activity, ChevronDown, Terminal} from "lucide-react"
import {uiText} from "@/shared/i18n"
import {Button} from "@/shared/ui/primitives/button"
import {Input} from "@/shared/ui/primitives/input"
import {useChatState} from "../runtime/use-chat-state"
import type {ChatController} from "../runtime/controller"

interface Track {
  id: string
  pid: number
  title: string
  state: "running" | "exited" | "unknown"
  started: number
  log?: string
  output?: string
  log_unavailable?: boolean
}
interface Snapshot {
  tracks: Track[]
  terminals: {id: string; name: string; attached: boolean}[]
  can_track: boolean
}

function LogTail({output}: {output: string}) {
  const area = useRef<HTMLElement>(null)
  const follow = useRef(true)
  useLayoutEffect(() => {
    if (output && follow.current && area.current) area.current.scrollTop = area.current.scrollHeight
  }, [output])
  // biome-ignore lint/a11y/noNoninteractiveTabindex: Allow keyboard scrolling inside the bounded log.
  return <section aria-label={uiText("日志")} className="mt-1.5 max-h-[18vh] select-text overflow-auto rounded-md bg-muted p-2 font-mono text-[11px] whitespace-pre-wrap wrap-anywhere text-foreground" ref={area} tabIndex={0} onScroll={event => {
    const node = event.currentTarget
    follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 8
  }}>{output || uiText("等待日志输出")}</section>
}

export function BackgroundTray({controller, session, setTrackProcess}: {controller: ChatController; session: string; setTrackProcess: React.Dispatch<React.SetStateAction<(() => void) | undefined>>}) {
  const [open, setOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  const [tail, setTail] = useState("")
  const [data, setData] = useState<Snapshot>()
  const [error, setError] = useState("")
  const [offline, setOffline] = useState(false)
  const [saving, setSaving] = useState(false)
  const [revision, refresh] = useState(0)
  const registered = useChatState(controller, state => state.chat.background_id)
  const base = `/api/sessions/${encodeURIComponent(session)}/background`
  const {request, pane, attachTerminal} = controller.options
  // biome-ignore lint/correctness/useExhaustiveDependencies: A completed mutation invalidates the current request and triggers a fresh snapshot.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let abort: AbortController | undefined
    const load = () => {
      clearTimeout(timer)
      abort?.abort()
      if (document.hidden || pane?.host.hidden || document.documentElement.hasAttribute("data-workspace-inactive")) return
      const current = new AbortController()
      abort = current
      void request<Snapshot>(base + (open && tail ? `?tail=${encodeURIComponent(tail)}` : ""), {signal: current.signal}).then(result => {
        if (current.signal.aborted) return
        if (!Array.isArray(result?.tracks) || !Array.isArray(result.terminals)) throw new Error()
        setData(result)
        if (!result.tracks.length && !result.terminals.length && !adding) setOpen(false)
        setOffline(false)
      }).catch(() => {if (!current.signal.aborted) setOffline(true)}).finally(() => {
        if (!current.signal.aborted) timer = setTimeout(load, open ? 3000 : 15000)
      })
    }
    const host = pane?.host || window
    load()
    document.addEventListener("visibilitychange", load)
    host.addEventListener("workhub:page-visibility", load)
    return () => {
      abort?.abort()
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", load)
      host.removeEventListener("workhub:page-visibility", load)
    }
  }, [base, request, pane, open, adding, tail, revision, registered])

  const pidInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!data?.can_track) return
    setTrackProcess(() => () => {
      setOpen(true)
      setAdding(true)
      requestAnimationFrame(() => pidInput.current?.focus())
    })
    return () => setTrackProcess(undefined)
  }, [data?.can_track, setTrackProcess])

  const change = async (id: string, body?: FormData) => {
    setSaving(true)
    setError("")
    try {
      if (body) {
        const result = await request<{id: string}>(base, {method: "POST", body: JSON.stringify({pid: Number(body.get("pid")), title: body.get("title")})})
        setTail(result.id)
        setAdding(false)
        setOpen(true)
      } else {
        await request(`${base}/${encodeURIComponent(id)}`, {method: "DELETE"})
        if (tail === id) setTail("")
      }
      refresh(n => n + 1)
    } catch (e) {setError(String(e))}
    finally {setSaving(false)}
  }
  if (!data) return null
  const count = data.terminals.length + data.tracks.length
  const form = data.can_track && adding
  if (!count && !form) return null
  const running = data.terminals.length + data.tracks.filter(t => t.state === "running").length
  return <section className="background-tray min-w-0 text-xs text-muted-foreground" data-open={open}>
    <div className="flex flex-wrap items-center justify-between gap-1.5">
      {count > 0 && <Button className="text-muted-foreground" type="button" variant="ghost" size="xs" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Activity aria-hidden="true"/>{uiText("后台任务")}
        {offline ? uiText("状态不可用") : <span>{uiText("{0} 个运行中", running)} / {count}</span>}
        <ChevronDown className={open ? "rotate-180" : ""} aria-hidden="true"/>
      </Button>}
      {open && data.can_track && <Button variant="ghost" size="xs" type="button" onClick={() => setAdding(!adding)}>{adding ? uiText("取消") : uiText("添加跟踪")}</Button>}
    </div>
    {open && <div className="background-list max-h-[min(38vh,350px)] overflow-auto overscroll-contain px-1.5">
      {form && <form onSubmit={e => {e.preventDefault(); void change("", new FormData(e.currentTarget))}}>
        <div className="flex flex-wrap items-center gap-1.5">
          <Input ref={pidInput} className="h-8 min-w-24 max-w-25 flex-1 text-xs" name="pid" aria-label="PID" placeholder="PID" type="number" min={1} max={2147483647} required/>
          <Input className="h-8 min-w-24 flex-1 text-xs" name="title" aria-label={uiText("任务名称（可选）")} placeholder={uiText("任务名称（可选）")} maxLength={60}/>
          <Button type="submit" size="sm" disabled={saving}>{uiText("跟踪进程")}</Button>
        </div>
        <small className="mt-1 block">{uiText("只读跟踪本机进程，自动识别重定向到 .log 文件的输出。")}</small>
      </form>}
      {error && <p role="alert">{error}</p>}
      {data?.terminals.map(t => <div className="flex flex-wrap items-center gap-1.5" key={t.id}>
        <Terminal size={14}/><strong className="min-w-14 flex-1 truncate font-medium text-foreground">{t.name}</strong>
        <Button type="button" size="xs" variant="ghost" disabled={t.attached || !attachTerminal} onClick={() => attachTerminal?.(t.id)}>{t.attached ? uiText("已连接") : uiText("打开终端")}</Button>
      </div>)}
      {data?.tracks.map(t => <div className="background-track" key={t.id}>
        <div className="flex flex-wrap items-center gap-1.5">
          <strong className="min-w-14 flex-1 truncate font-medium text-foreground" title={t.title}>{t.title}</strong>
          <span className="data-[state=running]:text-primary" data-state={offline ? "unknown" : t.state}>{offline || t.state === "unknown" ? uiText("状态未知") : t.state === "exited" ? uiText("已退出") : uiText("运行中")}</span>
          {t.log && <Button type="button" size="xs" variant="outline" aria-expanded={tail === t.id} onClick={() => setTail(tail === t.id ? "" : t.id)}>{uiText("日志")}</Button>}
          {data.can_track && <Button type="button" variant="ghost" size="xs" disabled={saving} title={uiText("保留进程，仅取消跟踪")} onClick={() => void change(t.id)}>{uiText("取消跟踪")}</Button>}
        </div>
        <small>PID {t.pid} · {new Date(t.started * 1000).toLocaleString()} {uiText("启动")}</small>
        {tail === t.id && t.log && <>
          <small className="block truncate" title={t.log}>{t.log}</small>
          <BatchProgress output={t.output}/>
          {t.log_unavailable ? <p>{uiText("日志文件已变更或不可读")}</p> : <LogTail output={t.output || ""}/>}
        </>}
      </div>)}
    </div>}
  </section>
}
