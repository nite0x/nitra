import {redactExecution} from "@/entities/conversations/execution"
import {uiText as t} from "@/shared/i18n"
import {envName, keyOf, phase, phaseName, projectName, type Run} from "./model"

export const recipientKey = (row: Run) => JSON.stringify([keyOf(row),row.turn_id])
export const independent = (row: Run) => row.kind === "agent" && !!row.session && !!row.id && !!row.environment
const sessionKey = (row: Run) => JSON.stringify([row.environment,row.session])

export function changeSelection(before: Run[], rows: Run[]) {
  const current = new Map(before.map(row => [sessionKey(row),row]))
  const targets = rows.filter(independent)
  const remove = targets.every(row => {
    const selected = current.get(sessionKey(row))
    return selected && recipientKey(row) === recipientKey(selected)
  })
  for (const row of targets) {
    if (remove) current.delete(sessionKey(row))
    else current.set(sessionKey(row),row)
  }
  return [...current.values()]
}

export function references(rows: Run[]) {
  if (!rows.length) return ""
  // Only pass explicit identifiers. Existing Bot tools enforce project access.
  return [t("只读查询以下运行，引用结果时请保留对话链接。"),...rows.map(row => {
    const params = new URLSearchParams({session:row.session,environment:row.environment,run:row.id})
    return `#/sessions?${params}`
  })].join("\n")
}

export type Target = {row: Run; skip: string; requestID: string}
export type Receipt = Target & {status: "accepted" | "pending" | "failed" | "skipped"; message: string}

function reason(row: Run) {
  if (!independent(row) || row.historical || row.superseded || row.review === "accepted") return t("运行已结束")
  if (row.read_only) return t("只读")
  if (phase(row) !== "running" || row.request_id || row.status !== "running") return phaseName(row)
  if (!row.can_steer || !row.turn_id) return t("当前运行不支持补充消息")
  return ""
}

export function planDelivery(selected: Run[], live: Run[], retries: Receipt[] = []): Target[] {
  const current = new Map(live.map(row => [recipientKey(row),row]))
  const previous = new Map(retries.filter(result => result.status === "failed")
    .map(result => [recipientKey(result.row),result.requestID]))
  return changeSelection([],selected).flatMap(reference => {
    const key = recipientKey(reference)
    const requestID = previous.get(key)
    if (retries.length && !requestID) return []
    const row = current.get(key)
    return [{
      row: row || reference,
      skip: row ? reason(row) : t("运行已变化或不可用"),
      requestID: requestID || crypto.randomUUID(),
    }]
  })
}

// Output chunks advance revision constantly. Reconfirm on changes that affect
// the destination, projected permissions, or state of a pending request.
export function planKey(targets: Target[]) {
  return JSON.stringify(targets.map(({row,skip}) => [
    recipientKey(row),row.project_id,projectName(row),envName(row),row.provider,row.title,row.status,
    row.request_id,row.request_kind,!!row.read_only,!!row.can_steer,row.review,skip,
  ]))
}

export type Acknowledgement = {accepted?: string; pending?: boolean; chat?: {id?: string; turn_id?: string}}

export async function deliver(target: Target, post: (target: Target) => Promise<Acknowledgement>): Promise<Receipt> {
  if (target.skip) return {...target,status:"skipped",message:target.skip}
  try {
    const result = await post(target)
    if (result?.pending) return {...target,status:"pending",message:t("等待投递确认")}
    if (result?.accepted !== target.requestID) throw new Error(t("未收到操作回执，请刷新后确认状态。"))
    return {...target,status:"accepted",message:t("已接收")}
  } catch (error) {
    return {...target,status:"failed",message:redactExecution(error instanceof Error ? error.message : String(error))}
  }
}
