import {AgentIcon} from "@/entities/conversations/agent-icon"
import {uiText} from "@/shared/i18n"
import {Gauge, RefreshCw, X} from "lucide-react"
import {type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState} from "react"
import {type CodexRateLimits, type CursorUsage, cursorRemaining, quotaDuration, quotaRequest, quotaWindows, percent, resetTime} from "./quota"
import "./agent-usage.css"

interface QuotaGroup {
  name: string
  buckets: {id: string; name: string; window: string; remaining_fraction: number | null; reset_time: string}[]
}

function useUsage<T>(path: string, environment: string, revision: number) {
  const [state, setState] = useState<{environment: string; data?: T; error?: string; loading: boolean}>({environment, loading: true})
  useEffect(() => {
    const abort = new AbortController()
    let cancelled = false
    const timeout = setTimeout(() => {
      abort.abort()
      if (!cancelled) setState(previous => ({...previous, loading:false, error:uiText("额度查询超时，请检查执行环境的网络后重试。")}))
    }, 28000)
    setState(previous => ({environment, data: previous.environment === environment ? previous.data : undefined, loading: true}))
    void quotaRequest<T>(revision ? `${path}?refresh=1` : path, environment, {signal: abort.signal})
      .then(data => {if (!abort.signal.aborted) setState({environment, data, loading: false})})
      .catch(error => {
        if (!abort.signal.aborted) setState(previous => ({...previous, loading: false, error: error instanceof Error ? error.message : uiText("暂不可用")}))
      }).finally(() => clearTimeout(timeout))
    return () => {cancelled = true; clearTimeout(timeout); abort.abort()}

  }, [environment, path, revision])
  return state.environment === environment ? state : {environment, loading: true, data: undefined, error: undefined}
}

function AgentSection({agent, name, state, children}: {
  agent: "codex" | "agy" | "cursor"; name: string; state: {error?: string; loading: boolean; data?: unknown}; children: ReactNode
}) {
  return <section className="agent-usage-section" aria-label={name}>
    <h3><AgentIcon agent={agent} decorative />{name}</h3>
    {state.loading && <p role="status">{uiText("读取中…")}</p>}
    {state.error && <p role="alert">{state.error}{state.data ? uiText(" 以下为上次成功读取的结果。") : ""}</p>}
    {children}
  </section>
}

function QuotaRow({label, remaining, reset, detail}: {label: string; remaining: number | null; reset?: number | null; detail?: string}) {
  const when = resetTime(reset)
  return <div className="agent-usage-row">
    <span>{label}</span><strong>{remaining === null ? uiText("未提供比例") : uiText("剩余 {0}", percent(remaining))}</strong>
    {remaining !== null && <meter aria-label={uiText("{0}剩余额度", label)} min={0} max={100} value={remaining} />}
    {detail && <small>{detail}</small>}
    {when && <small>{uiText("{0} 重置", when)}</small>}
  </div>
}

function UsageDetails({environment, title, close}: {environment: string; title: string; close: () => void}) {
  const [revision, setRevision] = useState(0)
  const codex = useUsage<CodexRateLimits>("/api/codex/rate-limits", environment, revision)
  const agy = useUsage<{groups: QuotaGroup[]}>("/api/agy/rate-limits", environment, revision)
  const cursor = useUsage<CursorUsage>("/api/cursor/usage", environment, revision)
  const windows = quotaWindows(codex.data)
  const groups = agy.data?.groups?.filter(group => group.buckets?.length) || []
  const cursorLabels: Record<string, string> = {auto:uiText("Cursor 模型"), api:uiText("其他模型"), total:uiText("总额度"), on_demand:uiText("按量使用"), spend:uiText("本周期用量")}
  const money = (cents: number) => new Intl.NumberFormat(undefined, {style:"currency", currency:"USD"}).format(cents / 100)
  return <>
    <div className="agent-usage-heading"><h2 id={title}>{uiText("Agent 使用量")}</h2>
      <button type="button" className="window-utility-button" aria-label={uiText("刷新使用量")} onClick={() => setRevision(n => n + 1)}><RefreshCw /></button>
      <button type="button" onClick={close} className="window-utility-button" aria-label={uiText("关闭额度详情")}><X /></button>
    </div>
    <p className="agent-usage-environment">{uiText("执行环境")} · {environment === "local" ? uiText("本机") : environment}</p>
    <AgentSection name="Codex" agent="codex" state={codex}>
      {codex.data && !windows.length && <p>{uiText("当前登录方式未提供额度窗口。")}</p>}
      {windows.map(w => <QuotaRow key={w.key} label={w.id === "codex" ? quotaDuration(w.windowDurationMins) : `${w.bucket} · ${quotaDuration(w.windowDurationMins)}`} remaining={w.remaining} reset={w.resetsAt} />)}
    </AgentSection>
    <AgentSection name="Antigravity" agent="agy" state={agy}>
      {agy.data && !groups.length && <p>{uiText("当前登录方式未提供额度窗口。")}</p>}
      {groups.map(group => <div key={group.name} className="agent-usage-group"><h4>{group.name}</h4>{group.buckets.map(bucket =>
        <QuotaRow key={bucket.id} label={bucket.window === "5h" ? quotaDuration(300) : bucket.window === "weekly" ? quotaDuration(10080) : bucket.name || bucket.window || bucket.id}
          remaining={bucket.remaining_fraction == null ? null : bucket.remaining_fraction * 100} reset={Date.parse(bucket.reset_time) / 1000} />)}</div>)}
    </AgentSection>
    <AgentSection name="Cursor" agent="cursor" state={cursor}>
      {cursor.data?.unlimited && <p>{uiText("账号未设置额度上限")}</p>}
      {cursor.data?.windows.map(window => <QuotaRow key={window.id} label={cursorLabels[window.id] || window.id}
        remaining={cursorRemaining(window.used_percent)} reset={cursor.data?.reset_at}
        detail={window.used_cents == null ? undefined : window.limit_cents == null
          ? uiText("已用 {0}", money(window.used_cents)) : uiText("已用 {0} / {1}", money(window.used_cents), money(window.limit_cents))} />)}
    </AgentSection>
  </>
}

export function AgentUsage({environment, expanded}: {environment: string; expanded: boolean}) {
  const title = useId()
  const [mode, setMode] = useState<"closed" | "preview" | "pinned">("closed")
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const open = mode !== "closed"
  const clearTimer = () => clearTimeout(timer.current)
  useEffect(() => () => clearTimeout(timer.current), [])
  useLayoutEffect(() => {
    const anchor = trigger.current
    const dialog = panel.current
    if (!open || !anchor || !dialog) return
    const position = () => {
      const bounds = anchor.getBoundingClientRect()
      const left = expanded ? bounds.right - dialog.offsetWidth : bounds.right + 6
      dialog.style.left = `${Math.max(8, Math.min(left, innerWidth - dialog.offsetWidth - 8))}px`
      dialog.style.bottom = `${expanded ? innerHeight - bounds.top + 6 : Math.max(8, innerHeight - bounds.bottom)}px`
    }
    dialog.showPopover?.()
    position()
    const observer = new ResizeObserver(position)
    if (anchor.parentElement) observer.observe(anchor.parentElement)
    window.addEventListener("resize", position)
    // Workspace readers are iframes, so their pointer events stay inside the reader.
    const blur = () => setMode("closed")
    window.addEventListener("blur", blur)
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !dialog.contains(event.target) && !anchor.contains(event.target)) setMode("closed")
    }
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (dialog.contains(document.activeElement)) anchor.focus()
      setMode("closed")
    }
    document.addEventListener("pointerdown", outside, true)
    window.addEventListener("keydown", onEscape, true)
    return () => {
      observer.disconnect()
      window.removeEventListener("resize", position)
      window.removeEventListener("blur", blur)
      document.removeEventListener("pointerdown", outside, true)
      window.removeEventListener("keydown", onEscape, true)
    }
  }, [open, expanded])
  const leave = () => {
    clearTimer()
    timer.current = setTimeout(() => setMode(current => current === "preview" ? "closed" : current), 180)
  }
  return <>
    <button type="button" ref={trigger} className="window-utility-button window-agent-usage" aria-label={uiText("Agent 使用量")}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? `${title}-panel` : undefined}
      onPointerEnter={event => {
        clearTimer()
        if (event.pointerType === "mouse" && !open) timer.current = setTimeout(() => setMode("preview"), 180)
      }} onPointerLeave={leave} onClick={() => {
        clearTimer(); setMode(mode === "pinned" ? "closed" : "pinned")
      }}><Gauge aria-hidden="true" /></button>
    {open &&
      <div role="dialog" ref={panel} id={`${title}-panel`} className="agent-usage-popover" popover="manual" aria-labelledby={title}
      onPointerEnter={clearTimer} onPointerLeave={leave} onFocus={() => { clearTimer(); setMode("pinned") }}
      onPointerDownCapture={() => {clearTimer(); setMode("pinned")}}>
      <UsageDetails environment={environment} title={title} close={() => {setMode("closed"); trigger.current?.focus()}} />
    </div>}
  </>
}
