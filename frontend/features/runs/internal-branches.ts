import {executionChildren,type Child} from "@/entities/conversations/execution"
import {active,failed} from "./model"

function branchState(status:string) {
  if (status === "completed" || status === "succeeded") return "complete"
  if (active(status)) return "running"
  if (failed(status) || status === "error") return "failed"
  if (status === "retrying" || status === "interrupted" || status === "waiting") return status
  return "other"
}

export function internalBranches(children:Child[],session:string) {
  return executionChildren(children,session).map(child => ({...child,state:branchState(child.agent.status)}))
}
