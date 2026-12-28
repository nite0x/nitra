import {useEffect, useLayoutEffect, useRef, useState, type RefObject} from "react"
import type {RunReviewRequest} from "@/api/contracts"
import {APIError} from "@/core/api-client"
import type {RunFocus} from "@/core/page-protocol"
import {redactExecution} from "@/entities/conversations/execution"
import {uiText as t} from "@/shared/i18n"
import {PendingButton} from "@/shared/ui/actions/button"
import {Button} from "@/shared/ui/primitives/button"
import {resultQuery, type useResultReading} from "../runtime/result-reading"
import {highlightResult} from "./result-location"
import type {Snapshot} from "../runtime/contracts"
import type {ChatController} from "../runtime/controller"
import type {Entry} from "../model/messages"

// A receipt is evidence for exactly one turn. It cannot provide messages or
// reactivate an approval. The conversation owns all reading and writing.
interface Receipt {
  kind: string
  session: string
  id: string
  turn_id?: string
  status: string
  review?: "pending" | "accepted" | "changes_requested"
  historical?: boolean
  read_only?: boolean
  superseded?: boolean
  request_id?: string
  duration_ms?: number
  wait_ms?: number
  tokens?: number
  step_count?: number
  verification?: string
  verification_failures?: string[]
  error?: string
  change_scope_unknown?: boolean
  files?: Entry["file_changes"]
}

export function canReview(row: Receipt, state: Pick<Snapshot,"chat" | "submitting" | "session" | "connectionFailure">) {
  return row.kind === "agent" && !!row.id && row.session === state.session?.id && !state.session.archived &&
    !row.historical && !row.read_only && !row.superseded && row.status === "completed" &&
    row.review === "pending" && !row.request_id && !!row.turn_id &&
    !state.connectionFailure && state.chat.status !== "unknown" && !state.chat.busy && !state.submitting && !state.chat.approvals.length &&
    (!state.chat.id || state.chat.id === row.id && (!state.chat.turn_id || state.chat.turn_id === row.turn_id))
}

export async function acceptRun(row: Receipt, request: ChatController["options"]["request"]) {
  const input: RunReviewRequest = {session: row.session, id: row.id, turn_id: row.turn_id, kind: "agent"}
  const receipt = await request<{review: string}>("/api/runs/review", {
    method: "POST", body: JSON.stringify(input), signal: AbortSignal.timeout(30000),
  })
  if (receipt?.review !== "accepted") throw new Error(t("未收到操作回执，请刷新后确认状态。"))
}

export function useRunFocus(controller: ChatController, state: Omit<Snapshot,"draft">, panel: RefObject<HTMLElement | null>,
  focus: RunFocus | undefined, focusComposer: () => void, observeResult:ReturnType<typeof useResultReading>) {
  const session = state.session?.id
  const chat = state.chat
  const target = focus?.session === session && focus?.environment === controller.options.environment ? focus : undefined
  const sending = useRef<{focus:RunFocus; from?:string} | null>(null)
  useEffect(() => {
    if (target && state.submitting && !chat.busy) sending.current = {focus:target, from:chat.id}
  },[target,state.submitting,chat.busy,chat.id])
  // Keep the previous receipt through a cancelled or rejected submission.
  // An admitted follow-up owns its own summary without a second navigation.
  const current = sending.current?.focus === target && chat.id && chat.id !== sending.current?.from ? undefined : target
  const run = current?.run || (!chat.busy && ["completed","failed","errored","stopped","interrupted","canceled","cancelled"].includes(chat.status) ? chat.id : undefined)
  const turn = current?.turn || (run && chat.id === run ? chat.turn_id : undefined)
  const [receipt,setReceipt] = useState<Receipt>()
  const [revision,reload] = useState(0)
  const [error,setError] = useState("")
  const [problem,setProblem] = useState("")
  const [busy,setBusy] = useState(false)
  const scope = JSON.stringify([controller.options.environment,session,run,turn])
  const owner = useRef(scope)
  const status = chat.status
  const latest = chat.id
  // A second navigation to the same turn must keep the in-flight write.
  useLayoutEffect(() => {
    owner.current = scope
    setBusy(controller.pendingReviews.has(scope))
    setError("")
    setProblem("")
    return () => { owner.current = "" }
  }, [controller,scope])
  useEffect(() => {
    if (!run) return
    const refresh = () => { if (!document.hidden) {setBusy(controller.pendingReviews.has(scope)); reload(n => n+1)} }
    window.addEventListener("online",refresh)
    window.addEventListener("workhub:review-changed",refresh)
    document.addEventListener("visibilitychange",refresh)
    return () => {
      window.removeEventListener("online",refresh)
      window.removeEventListener("workhub:review-changed",refresh)
      document.removeEventListener("visibilitychange",refresh)
    }
  },[controller,run,scope])
  // biome-ignore lint/correctness/useExhaustiveDependencies: Re-read on reconnect, uncertain writes, follow-up admission and status transitions, never on streamed chunks.
  useEffect(() => {
    if (!run || !session || busy) return
    const abort = new AbortController()
    void controller.options.request<Receipt[]>(resultQuery(session,run), {signal:abort.signal, cache:"no-store"}).then(rows => {
      if (abort.signal.aborted) return
      const row = rows.find(r => r.kind === "agent" && r.session === session && r.id === run && (!turn || turn === r.turn_id))
      setReceipt(row)
      setError(previous => previous === t("连接中断，状态待确认") ? "" : previous)
      if (!row && current?.intent === "review") setError(t("此操作已不可用，请刷新后查看最新状态。"))
    }).catch(() => {
      if (abort.signal.aborted) return
      setReceipt(undefined)
      if (current) setError(t("连接中断，状态待确认"))
    })
    return () => abort.abort()
  }, [controller,session,run,turn,current,revision,status,latest,busy])
  const row = receipt?.id === run && receipt?.session === session && (!turn || receipt?.turn_id === turn) ? receipt : undefined
  const turnID = turn || row?.turn_id
  const located = useRef<RunFocus | null>(null)
  const cursorRead = useRef<string | null>(null)
  const page = state.cursor
  const opening = controller.opening
  const waiting = current?.intent === "active" && chat.busy && chat.id === current.run
  const loading = state.loading
  const failed = !!state.historyError
  useEffect(() => {
    if (!current || located.current === current || !panel.current || opening || loading || failed) return
    if (current.intent === "continue") {
      located.current = current
      focusComposer()
      return
    }
    const host = panel.current
    let frame = 0
    let attempts = 0
    const locate = () => {
      if (!host.isConnected || controller.opening || controller.getSnapshot().loading) return
      const live = current.intent === "active"
      const request = live && current.request
        ? [...host.querySelectorAll<HTMLElement>("[data-request-id]")].find(node => node.dataset.requestId === current.request && (chat.id === current.run || !chat.id && !!turnID && node.dataset.requestTurn === turnID))
        : undefined
      const candidates = turnID ? [...host.querySelectorAll<HTMLElement>("[data-turn-id]")].filter(node => node.dataset.turnId === turnID && (!node.dataset.runId || node.dataset.runId === current.run)) : []
      const summary = candidates.find(node => node.hasAttribute("data-turn-summary"))
      const step = candidates.filter(node => node.hasAttribute("data-execution-block")).at(-1)
      const target = request || (live ? step : summary) || (!live && step) || candidates.at(-1)
      // assistant-ui commits its repository after the history update. Wait
      // for that commit before paginating or reporting a missing turn.
      if ((!target || current.intent === "review" && !summary) && ++attempts < 8) {
        frame = requestAnimationFrame(locate)
        return
      }
      if (!target && waiting) {
        // A run may have started without emitting a visible item yet.
        observer.observe(host,{childList:true,subtree:true})
        return
      }
      if (!target && turnID && page && cursorRead.current !== page) {
        cursorRead.current = page
        void controller.history(true)
        return
      }
      located.current = current
      cursorRead.current = null
      if (!target || current.intent === "review" && !summary) {
        setProblem(t("未找到该轮记录"))
        return
      }
      const toggle = summary?.querySelector<HTMLButtonElement>("[data-summary-toggle]")
      if ((current.intent === "review" || current.intent === "details") && toggle?.getAttribute("aria-expanded") === "false") toggle.click()
      frame = requestAnimationFrame(() => {
        if (!target.isConnected) return
        if (!request) controller.reading.bottom = false
        target.scrollIntoView({block:live ? "nearest" : "center", behavior:"instant"})
        if (!live) highlightResult(target)
        const viewport = target.closest('[data-slot="aui_thread-viewport"]')
        viewport?.dispatchEvent(new Event("scroll"))
      })
    }
    const observer = new MutationObserver(() => {
      observer.disconnect()
      frame = requestAnimationFrame(locate)
    })
    frame = requestAnimationFrame(locate)
    return () => { observer.disconnect(); cancelAnimationFrame(frame) }
  }, [controller,current,turnID,panel,page,loading,failed,opening,focusComposer,chat.id,waiting])
  const accept = async () => {
    if (!row || controller.options.readOnly || controller.pendingReviews.has(scope) || !canReview(row, controller.getSnapshot())) return
    controller.pendingReviews.add(scope)
    setBusy(true)
    setError("")
    try {
      await acceptRun(row,controller.options.request)
      if (owner.current === scope) setReceipt({...row,review:"accepted",historical:true})
    } catch (e) {
      if (owner.current !== scope) return
      setError(e instanceof APIError && e.status === 409 ? t("该请求已处理或已过期，已刷新状态。")
        : e instanceof APIError ? redactExecution(e.message) : t("未收到操作回执，请刷新后确认状态。"))
      setReceipt(undefined)
    } finally {
      controller.pendingReviews.delete(scope)
      window.dispatchEvent(new Event("workhub:runs-changed"))
      if (owner.current === scope) setBusy(false)
      else window.dispatchEvent(new Event("workhub:review-changed"))
    }
  }
  const writable = row && !controller.options.readOnly && canReview(row,state)
  const review = row && turnID ? {
    turnID, runID: row.id, status: row.review,
    durationMs:row.duration_ms, waitMs:row.wait_ms, tokens:row.tokens, stepCount:row.step_count,
    verification:row.verification, verificationFailures:row.verification_failures, error:row.error,
    changeScopeUnknown:row.change_scope_unknown, files:row.files || [],
    actions: writable ? <div className="rc-review-bar flex flex-wrap items-center gap-2">
      <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={focusComposer}>{t("继续修改")}</Button>
      <PendingButton size="sm" type="button" pendingLabel={t("提交中…")} pending={busy} onClick={accept}>{t("确认通过")}</PendingButton>
    </div> : undefined,
  } : undefined
  // A provider may fail before emitting either a turn ID or a message.
  // Present only its own receipt, without borrowing the last reply or
  // synthesizing a message in provider history.
  const failure = row?.status==="failed" || row?.status==="errored"
  const stopped = row && ["interrupted","stopped","canceled","cancelled"].includes(row.status)
  const noMessage = row && (failure || stopped) && (problem || !turnID || !current && !loading && !opening &&
    !controller.mergedEntries().some(entry=>entry.turn_id===turnID && entry.kind!=="user" && (!entry.run_id || entry.run_id===row.id)))
  if (row && noMessage && current?.intent!=="continue") {
    const label = failure ? t("执行失败") : row.status==="interrupted" ? t("已中断") : t("已停止")
    return {historical:row.historical,feedback:<div className="px-3 py-1 text-xs text-muted-foreground" key={row.id}
      ref={observeResult} data-run-id={row.id} data-turn-id={turnID} role="status">
      {label}{row.error && (row.id!==chat.id || !chat.error) ? ` · ${redactExecution(row.error)}` : ""}
    </div>}
  }
  const alert = problem || error
  const back = current && (alert || failed) && controller.options.pane
  return {review, historical:row?.historical, feedback: alert || back ? <div role={alert ? "alert" : undefined} className="flex items-center justify-center gap-2 p-2 text-xs text-destructive">
    {alert && <span>{alert}</span>}
    {back && <Button size="xs" variant="ghost" onClick={() => back.command("runs")}>{t("返回运行中心")}</Button>}
    {error && <Button size="xs" variant="ghost" onClick={() => {setError("");reload(n=>n+1)}}>{t("刷新")}</Button>}
    {alert && <Button size="xs" variant="ghost" onClick={() => {setError("");setProblem("")}}>{t("关闭")}</Button>}
  </div> : null}
}
