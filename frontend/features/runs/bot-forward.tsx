import {useEffect, useLayoutEffect, useRef, useState} from "react"
import {redactExecution} from "@/entities/conversations/execution"
import {uiText as t} from "@/shared/i18n"
import {PendingButton} from "@/shared/ui/actions/button"
import {Button} from "@/shared/ui/primitives/button"
import {Textarea} from "@/shared/ui/primitives/textarea"
import {request} from "./common"
import {envName, projectName, type Run} from "./model"
import {deliver, planDelivery, planKey, recipientKey, type Acknowledgement, type Receipt, type Target} from "./bot-delivery"

async function snapshot(plan: Target[], signal: AbortSignal) {
  const environments = [...new Set(plan.map(({row}) => row.environment))]
  const lists = await Promise.all(environments.map(async environment => {
    const rows = await request<Run[]>("/api/runs?desk=1&cards=1", {environment, signal})
    const name = plan.find(item => item.row.environment === environment)?.row.environment_name
    return rows.map(row => ({...row,title:redactExecution(row.title),environment,environment_name:name}))
  }))
  return lists.flat()
}

export function Forward({rows, selected, refresh, lock}: {
  rows: Run[]; selected: Run[]; refresh: () => void; lock: (busy:boolean) => void
}) {
  const [text, edit] = useState("")
  const [plan, setPlan] = useState<Target[]>()
  const [receipts, report] = useState<Receipt[]>([])
  const [problem, warn] = useState("")
  const [busy, setBusy] = useState(false)
  const owner = useRef<AbortController | null>(null)
  useEffect(() => () => owner.current?.abort(), [])
  const live = useRef({rows,selected})
  useLayoutEffect(() => { live.current = {rows,selected} })
  const retry = receipts.some(item => item.status === "failed")
  const valid = plan?.some(item => !item.skip)
  const preview = () => {
    warn("")
    setPlan(planDelivery(selected,rows,receipts))
  }
  const confirm = async () => {
    if (!plan || !valid || !text.trim() || owner.current) return
    const controller = new AbortController()
    owner.current = controller
    lock(true)
    setBusy(true)
    warn("")
    try {
      const next = await snapshot(plan,AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]))
      if (controller.signal.aborted) return
      const stillValid = (current:Run[]) => planKey(plan) === planKey(planDelivery(live.current.selected,current,receipts))
      if (!stillValid(next) || !stillValid(live.current.rows)) {
        setPlan(undefined)
        warn(t("目标或状态已变化，请重新预览"))
        refresh()
        return
      }
      const results = await Promise.all(plan.map(target => deliver(target, ({row,requestID}) =>
        request<Acknowledgement>(`/api/sessions/${encodeURIComponent(row.session)}/chat/steer`,{
          environment:row.environment, method:"POST",
          body:JSON.stringify({text:text.trim(),request_id:requestID,run_id:row.id,turn_id:row.turn_id,require_live:true}),
          signal:AbortSignal.any([controller.signal,AbortSignal.timeout(45000)]),
        }))))
      if (controller.signal.aborted) return
      const updated = new Map(results.map(item => [recipientKey(item.row),item]))
      report(receipts.length ? receipts.map(item => updated.get(recipientKey(item.row)) || item) : results)
      setPlan(undefined)
      refresh()
    } catch (error) {
      if (!controller.signal.aborted) {
        warn(redactExecution(error instanceof Error ? error.message : String(error)))
        setPlan(undefined)
      }
    } finally {
      owner.current = null
      if (!controller.signal.aborted) {
        setBusy(false)
        lock(false)
      }
    }
  }
  const displayed: (Target | Receipt)[] = plan || receipts
  return <div className="rc-forward">
    <Textarea value={text} onChange={event => edit(event.target.value)} readOnly={!!plan || !!receipts.length}
      aria-label={t("向所选对话补充指令")} placeholder={t("向所选对话补充指令")} rows={2}/>
    {problem && <div role="alert" className="rc-error">{problem}</div>}
    {!!displayed.length && <ul aria-live="polite">
      {displayed.map(item => <li key={recipientKey(item.row)}>
        <span>{item.row.title} · {projectName(item.row)} · {envName(item.row)} <small>{item.row.session} · {item.row.environment}</small></span>
        <strong className={item.skip || "status" in item && item.status === "failed" ? "rc-error" : ""}>
          {item.skip ? t("跳过：{0}",item.skip) : "message" in item ? item.message : t("补充指令")}
        </strong>
      </li>)}
    </ul>}
    <div className="rc-bar">
      {plan ? <>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => setPlan(undefined)}>{t("取消")}</Button>
        <PendingButton size="sm" pending={busy} pendingLabel={t("发送中…")} disabled={!valid} onClick={confirm}>
          {t("确认发送给 {0} 个对话",plan.filter(item => !item.skip).length)}
        </PendingButton>
      </> : receipts.length ? <>
        <Button variant="ghost" size="sm" onClick={() => {report([]);edit("");warn("")}}>{t("完成")}</Button>
        {retry && <Button size="sm" onClick={preview}
          disabled={!receipts.some(item => item.status === "failed" && selected.some(row => recipientKey(row) === recipientKey(item.row)))}>
          {t("仅重试失败项")}
        </Button>}
      </> : <Button size="sm" disabled={!selected.length || !text.trim()} onClick={preview}>{t("预览发送目标")}</Button>}
    </div>
  </div>
}
