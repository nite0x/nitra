import type {BotRequest} from "../runtime/api"
import {useState} from "react"
import {uiText as t} from "@/shared/i18n"
import {Button} from "@/shared/ui/primitives/button"
import type {DispatchGroup, DispatchState, TimelineItem} from "../model/types"
import {delegationTool, assistantRequestID} from "../runtime/api"
import {DelegationCard, DelegationResult} from "./delegation"

const labels: Record<string, string> = {
  investigate: t("只读排查"),
  edit: t("修改"),
  review: t("独立审查"),
  verify: t("验证"),
  repair: t("返修"),
  completed: t("已完成"),
  stopped: t("已停止"),
  failed: t("失败"),
  blocked: t("已阻塞"),
  unknown: t("启动结果未知"),
  review_required: t("待人工验收"),
  verification_failed: t("验证失败"),
  partial: t("部分完成"),
  queued: t("排队中"),
  starting: t("启动中"),
  running: t("运行中"),
  approval: t("待授权"),
  question: t("待回答"),
  skipped: t("已跳过"),
}
export const stageLabel = (s: string) => labels[s] || s

export function GroupCard({
  csrfToken,
  item,
  group,
  open,
  resume,
  refresh,
}: {
  csrfToken: BotRequest
  item: TimelineItem
  group: DispatchGroup
  open: (d: DispatchState) => void
  resume: (d: DispatchState) => void
  refresh: () => void
}) {
  const [error, setError] = useState("")
  const [pending, setPending] = useState(false)
  const control = async (action: string, step_id?: string) => {
    setPending(true)
    setError("")
    try {
      await delegationTool(
        csrfToken,
        "agent_control",
        {action, group_id: group.id, step_id},
        assistantRequestID(),
      )
      refresh()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  const waiting = group.steps.filter((step) => ["approval", "question"].includes(step.dispatch?.status || ""))
  return (
    <details className="bot-group" open={waiting.length>0||["failed","blocked","verification_failed"].includes(group.status)||undefined}>
      <summary>
        {group.title} · {stageLabel(group.status)} ·{" "}
        {group.steps.filter((step) => step.status === "completed").length}/{group.steps.length}
        {waiting.map((step) => " · " + step.agent + " " + stageLabel(step.dispatch?.status || ""))}
      </summary>
      <div className="bot-options">
        {["starting", "queued", "running"].includes(group.status) && (
          <Button size="xs" variant="outline" disabled={pending} onClick={() => control("stop")}>
            {t("停止整组")}
          </Button>
        )}
        {["stopped", "partial", "failed", "blocked"].includes(group.status) && (
          <Button size="xs" variant="outline" disabled={pending} onClick={() => control("resume")}>
            {t("继续未完成步骤")}
          </Button>
        )}
      </div>
      {error && <div role="alert">{error}</div>}
      {group.summary && <DelegationResult>{group.summary}</DelegationResult>}
      {group.steps.map((step, index) => (
        <section key={step.id}>
          <div className="bot-options">
            <strong>
              {index + 1}. {stageLabel(step.stage)} · {step.title || step.agent}
            </strong>
            {!step.dispatch && step.agent && <span>{step.agent}</span>}
            {stageLabel(step.status)}
            {step.attempt > 1 && " × " + step.attempt}
            {["queued", "running", "starting"].includes(step.status) && (
              <Button size="xs" variant="ghost" disabled={pending} onClick={() => control("stop", step.id)}>
                {t("停止本轮")}
              </Button>
            )}
            {["failed", "blocked", "stopped", "verification_failed", "review_required"].includes(
              step.status,
            ) && (
              <Button size="xs" variant="ghost" disabled={pending} onClick={() => control("retry", step.id)}>
                {t("重试")}
              </Button>
            )}
          </div>
          {step.error && <div role="alert">{step.error}</div>}
          {step.dispatch && (
            <DelegationCard
              csrfToken={csrfToken}
              item={item}
              dispatch={step.dispatch}
              open={open}
              resume={resume}
              grouped
            />
          )}
        </section>
      ))}
    </details>
  )
}
