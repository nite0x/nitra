import {uiText as t} from "@/shared/i18n"
import {request} from "./common"
import type {Run} from "./model"

export async function updateRun({environment,session,id}:Pick<Run,"environment"|"session"|"id">,action:string,attention?:string) {
  const detail = {environment,session,id,action,attention}
  const announce = () => window.dispatchEvent(new CustomEvent("workhub:run-state",{detail}))
  if (action==="unread") announce()
  const result = await request<{ok:boolean}>("/api/runs/state",{
    environment,method:"POST",body:JSON.stringify({session,id,action,attention}),signal:AbortSignal.timeout(15000),
  })
  if (!result?.ok) throw new Error(t("未收到操作回执，请刷新后确认状态。"))
  announce()
  window.dispatchEvent(new Event("workhub:runs-changed"))
}

// The sidebar and the lazy Run center are separate entry bundles. Publish
// one server aggregate per environment, including runs no longer on the board.
export function publishUnread(environment:string,sessions:string[]) {
  const host = window as Window & {nitraUnreadRuns?:Map<string,Set<string>>}
  host.nitraUnreadRuns ??= new Map()
  const map = host.nitraUnreadRuns
  const previous = map.get(environment)
  if (previous?.size===sessions.length && sessions.every(id=>previous.has(id))) return
  map.set(environment,new Set(sessions))
  window.dispatchEvent(new Event("workhub:run-unread"))
}
