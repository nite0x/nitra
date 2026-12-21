import {useLayoutEffect, useRef, useState} from "react"
import {APIError} from "@/core/api-client"
import {redactExecution} from "@/entities/conversations/execution"
import {X} from "lucide-react"
import type {RunApprovalRequest, RunCommandRequest, RunQuestionRequest} from "@/api/contracts"
import {readElicitation, type ApprovalChoice} from "@/features/conversations/model/approval"
import {
  cleanText, pendingAsyncQuestion, type Approval, type ChatState, type Question,
} from "@/features/conversations/model/messages"
import {ElicitationFields} from "@/features/conversations/ui/approval-fields"
import {uiText as t} from "@/shared/i18n"
import {IconButton, PendingButton} from "@/shared/ui/actions/button"
import {Button} from "@/shared/ui/primitives/button"
import {Input} from "@/shared/ui/primitives/input"
import {Textarea} from "@/shared/ui/primitives/textarea"
import {request, type Controls, type Panel} from "./common"
import {keyOf, phase, type Run} from "./model"
import "./actions.css"

type Props = {row: Run; controls: Pick<Controls, "refresh" | "select">; compact?: boolean; close: () => void; panel?: Panel; onDetachedSuccess?: () => void}

function questionsFrom(form: HTMLFormElement, questions: Question[]) {
  const fields = new FormData(form)
  return Object.fromEntries(questions.map(q => {
    const choice = fields.get(`choice:${q.id}`)
    const text = choice || String(fields.get(`text:${q.id}`) || "").trim()
    if (typeof text !== "string" || !text) throw new Error(t("请回答这个问题，或跳过此次问询"))
    if (new TextEncoder().encode(text).length > 8000) throw new Error(t("每个回答最多 8000 字节，请缩短后提交"))
    return [q.id, [text]]
  }))
}

function QuestionField({question: q, disabled}: {question: Question; disabled: boolean}) {
  const [choice, choose] = useState<string>()
  const title = cleanText(q.question || q.header)
  const free = !q.options?.length
  const custom = free || q.isOther !== false
  const text = {
    disabled: !free && choice !== "",
    name: `text:${q.id}`, required: free || choice === "", autoComplete: "off",
    "aria-label": t("{0}（回答）", title), placeholder: t("输入你的回答…"), maxLength: 8000,
  }
  return (
    <fieldset disabled={disabled} className="rc-question">
      <legend>{title}</legend>
      {q.options?.map(option => (
        <label key={option.label}>
          <input type="radio" name={`choice:${q.id}`} value={option.label} required
            checked={choice === option.label} onChange={() => choose(option.label)} />
          <span>
            {cleanText(option.label)}
            {option.description && <small>{cleanText(option.description)}</small>}
          </span>
        </label>
      ))}
      {!free && custom && (
        <label>
          <input type="radio" name={`choice:${q.id}`} value="" required
            checked={choice === ""} onChange={() => choose("")} />
          {t("自定义回答")}
        </label>
      )}
      {custom && <div hidden={text.disabled}>
        {q.isSecret ? <Input {...text} type="password" /> : <Textarea {...text} rows={2} />}
      </div>}
    </fieldset>
  )
}

const chatPath = (row: Run) => `/api/sessions/${encodeURIComponent(row.session)}/chat/`

async function post<T>(row: Run, path: string, body: unknown) {
  return request<T>(path, {
    environment: row.environment, method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(45000),
  })
}

const unconfirmed = () => new Error(t("未收到操作回执，请刷新后确认状态。"))

async function respond(row: Run, approval: Approval, choice: ApprovalChoice, form: HTMLFormElement) {
  const decision = choice.id
  const answers = choice.accepts && approval.questions?.length ? questionsFrom(form, approval.questions) : {}
  if (approval.delivery === "async") {
    if (!approval.turn_id) throw unconfirmed()
    const body: RunQuestionRequest = {
      run_id: row.id, item_id: approval.id, turn_id: approval.turn_id, decision, answers,
    }
    // Answering an asynchronous message can start a new turn in the same conversation.
    const state = await post<ChatState>(row, `${chatPath(row)}question`, body)
    if (!state?.status) throw unconfirmed()
  } else {
    const body: RunApprovalRequest = {
      run_id: row.id, approval_id: approval.id, decision, answers,
      content: choice.accepts ? readElicitation(form, approval.elicitation) : undefined,
    }
    const state = await post<ChatState>(row, `${chatPath(row)}approval`, body)
    if (state?.id !== row.id || !Array.isArray(state.approvals) || state.approvals.some(a => a.id === approval.id))
      throw unconfirmed()
  }
}

export async function command(row: Run, action: "stop" | "retry") {
  const body: RunCommandRequest = {run_id: row.id}
  const state = await post<ChatState>(row, chatPath(row) + action, body)
  if (!state?.id || (action === "retry" ? state.id === row.id : state.id !== row.id)) throw unconfirmed()
}

function decisionChoices(approval: Approval): ApprovalChoice[] {
  if (approval.choices?.length) {
    // ACP and Pi can supply their own free-form option names.
    if (approval.kind === "acp_permission" || approval.kind === "pi_extension_ui") return approval.choices
    return approval.choices.map(c => ({...c, label: t(c.label)})).sort((a, b) =>
      Number(a.id === "accept") - Number(b.id === "accept") || Number(a.accepts) - Number(b.accepts)
    )
  }
  const question = approval.kind === "questions"
  return [
    {id: "decline", label: question ? t("跳过问询") : t("拒绝"), accepts: false},
    ...(approval.can_accept ? [{id: "accept", label: question ? t("提交回答") : t("允许一次"), accepts: true}] : []),
  ]
}

function needsConfirmation(approval: Approval, choice: ApprovalChoice) {
  // ACP option IDs are opaque; do not infer permission scope from their labels.
  return approval.kind === "acp_permission" || choice.id === "cancel" ||
    choice.id.startsWith("amendment-") || (choice.accepts && (
      approval.kind === "project_access" ||
      ["accept_session", "accept_always", "acceptForSession"].includes(choice.id)
    ))
}

type Submit = (name: string, send: () => Promise<unknown>, finish?: boolean) => void

function Decision({row, approval, busy, submit}: {row: Run; approval: Approval; busy: string; submit: Submit}) {
  const [confirm, setConfirm] = useState<string>()
  const options = decisionChoices(approval)
  // Several policy amendments can have the same label but different rules.
  const labels = new Set(options.map(choice => choice.label))
  const choices = labels.size === options.length ? options : options.map((choice, i) => ({
    ...choice, label: `${i + 1}. ${choice.label}`,
  }))
  const selected = choices.find(c => c.id === confirm)
  const primary = selected || choices.find(c => c.accepts && !needsConfirmation(approval, c)) ||
    choices.find(c => c.accepts)
  const disabled = !!busy || approval.question_status === "pending"
  const blocked = (choice: ApprovalChoice) => !!approval.redacted && (choice.accepts || choice.id.startsWith("amendment-"))
  const form = useRef<HTMLFormElement>(null)
  const choose = (choice: ApprovalChoice) => {
    const fields = form.current
    if (disabled || blocked(choice) || !fields || (choice.accepts && !fields.reportValidity())) return
    if (!selected && needsConfirmation(approval, choice)) {
      setConfirm(choice.id)
      return
    }
    submit(`choice:${choice.id}`, () => respond(row, approval, choice, fields))
  }
  return (
    <form ref={form} className="rc-decision" onSubmit={event => event.preventDefault()}
      onClickCapture={event => {
        if (!(event.target as Element).closest("[data-elicitation-open]")) return
        event.preventDefault()
        if (!disabled && !approval.redacted) submit("open", () => post(row, `${chatPath(row)}approval/open`, {
          run_id: row.id, approval_id: approval.id,
        }), false)
      }}>
      {!!approval.details && <pre>{redactExecution(approval.details)}</pre>}
      {approval.redacted && <p role="alert">{t("授权范围无法安全显示，不能批准此请求。")}</p>}
      {approval.delivery === "async" && (
        <small>{approval.question_status === "pending"
          ? t("回答的投递结果未确认，请检查对话历史。你的选择已保留。")
          : t("回答会作为消息发送到当前对话。")}</small>
      )}
      <ElicitationFields elicitation={approval.elicitation} disabled={disabled || approval.redacted} />
      {approval.questions?.map(q => <QuestionField question={q} key={q.id} disabled={disabled} />)}
      {(selected ? [selected] : choices).map(choice => choice.description && (
        <div key={choice.id}>
          <b>{cleanText(choice.label)}</b>
          <pre>{cleanText(choice.description)}</pre>
        </div>
      ))}
      {selected && <strong aria-live="polite">{t("确认选择“{0}”？", cleanText(selected.label))}</strong>}
      <div className="rc-decisions">
        {selected && <Button type="button" size="xs" variant="ghost" disabled={disabled}
          onClick={() => setConfirm(undefined)}>{t("返回")}</Button>}
        {(selected ? [selected] : choices).map(choice => (
          <PendingButton key={choice.id} size="xs" className="h-auto whitespace-normal"
            variant={choice === primary ? "default" : "ghost"}
            disabled={disabled || blocked(choice)} pending={busy === `choice:${choice.id}`} pendingLabel={t("提交中…")}
            onClick={() => choose(choice)}>
            {selected ? t("确认") : cleanText(choice.label)}
          </PendingButton>
        ))}
      </div>
    </form>
  )
}

export async function pendingRun(
  {environment, session, id, turn_id}: Pick<Run, "environment" | "session" | "id" | "turn_id">,
  signal: AbortSignal,
) {
  const query = new URLSearchParams({agent: session, run: id})
  const rows = await request<Run[]>("/api/runs?" + query, {environment, signal})
  const live = rows.find(r => r.kind === "agent" && r.session === session && r.id === id &&
    (!turn_id || r.turn_id === turn_id) && r.request_id && ["approval", "question"].includes(phase(r)))
  return live && {...live, environment}
}

export function RunActions(props: Props) {
  const {row, panel} = props
  const approval = row.request_id ? row.approvals?.find(a => a.id === row.request_id) ||
    pendingAsyncQuestion(row.entries?.filter(e => e.kind === "user" ||
      (e.id === row.request_id && (!row.turn_id || row.turn_id === e.turn_id))) || []) : undefined
  // Never transfer answer fields, confirmation or a late response to a replacement request.
  const key = JSON.stringify([keyOf(row), panel, row.request_id, approval?.turn_id])
  return <ActionPanel key={key} {...props} approval={approval} />
}

// An expanded card and its inspector can expose the same command. Retain
// the lock through panel changes until the server answers or the request expires.
const inFlight = new Set<string>()

function ActionPanel({row, panel, controls, close, approval, compact, onDetachedSuccess}: Props & {approval?: Approval}) {
  const owner = useRef(true)
  const key = keyOf(row)
  const [busy, setBusy] = useState("")
  const [problem, setProblem] = useState("")
  useLayoutEffect(() => {
    owner.current = true
    return () => { owner.current = false }
  }, [])
  const writable = row.kind === "agent" && !!row.environment && !!row.session && !!row.id && !row.historical && !row.read_only
  const submit: Submit = async (name, send, finish = true) => {
    if (!writable || !owner.current || busy) return
    if (inFlight.has(key)) {
      setProblem(t("正在处理本轮的另一项操作，请稍后重试。"))
      return
    }
    inFlight.add(key)
    setBusy(name)
    setProblem("")
    try {
      await send()
      if (!owner.current) {
        if (finish) onDetachedSuccess?.()
        return
      }
      if (finish) {
        controls.refresh()
        close()
        return
      }
    } catch (error) {
      if (!owner.current) return
      setProblem(error instanceof APIError && error.status === 409 ? t("该请求已处理或已过期，已刷新状态。") : redactExecution(error instanceof Error ? error.message : String(error)))
      controls.refresh()
    } finally {
      inFlight.delete(key)
    }
    setBusy("")
  }
  const status = phase(row)
  const action = panel === "stop" || panel === "retry" ? panel : undefined
  const allowed = writable && (action === "stop" ? row.can_stop && row.status !== "stopping"
    : action === "retry" ? row.can_retry && status === "failed"
    : !!approval && (status === "question" || status === "approval") && row.status !== "stopping")
  const unavailable = row.read_only ? t("当前环境为只读模式。") : t("此操作已不可用，请刷新后查看最新状态。")
  const requestTitle = approval && !["acp_permission", "pi_extension_ui"].includes(approval.kind)
    ? t(approval.title) : approval?.title
  const title = action === "stop" ? t("停止本轮运行")
    : action === "retry" ? t("重试本轮") : status === "failed" ? t("运行失败")
    : cleanText(requestTitle || row.attention?.[0]) || t("待处理")

  function content() {
    if (action) {
      if (!allowed) return <small>{unavailable}</small>
      const explanation = action === "stop" ? t("停止本轮运行，保留对话和已写入的文件。")
        : t("将在原对话重新发送本轮原文，可能重复执行先前的操作。")
      const label = action === "stop" ? t("确认停止") : t("确认重试")
      return (
        <>
          <p>{explanation}</p>
          <div className="rc-decisions">
            <Button type="button" size="xs" variant="ghost" disabled={!!busy} onClick={close}>{t("取消")}</Button>
            <PendingButton size="xs" variant={action === "stop" ? "destructive" : "default"}
              pending={!!busy} pendingLabel={t("提交中…")} onClick={() => submit(action, () => command(row, action))}>
              {label}
            </PendingButton>
          </div>
        </>
      )
    }

    if (status === "failed") {
      return (
        <>
          {row.error && <pre>{cleanText(row.error)}</pre>}
          {(!writable || !row.can_retry) && <small>{row.read_only
            ? unavailable : t("此运行无法直接重试。")}</small>}
          <div className="rc-decisions">
            <Button type="button" variant="ghost" size="xs" onClick={() => controls.select(row, row.has_log ? "log" : "steps")}>
              {row.has_log ? t("查看日志") : t("执行记录")}
            </Button>
            {writable && row.can_retry && <Button type="button" size="xs" onClick={() => controls.select(row, "retry")}>
              {t("重试")}
            </Button>}
          </div>
        </>
      )
    }

    if (allowed && approval) return <Decision row={row} approval={approval} busy={busy} submit={submit} />
    if (row.request_id && !approval && writable) {
      if (row.approvals?.length || row.entries?.some(e => e.id === row.request_id)) return <small>{unavailable}</small>
      return <div className="rc-decisions">
        <small role="status">{t("正在获取请求详情…")}</small>
        {row.request_kind === "question" && <Button type="button" size="xs" variant="outline" onClick={() => controls.select(row,"conversation")}>{t("打开原对话")}</Button>}
      </div>
    }
    return <small>{unavailable}</small>
  }

  return (
    <div className="rc-actions" data-compact={!!compact}>
      <div className="rc-action-title">
        <strong>{title}</strong>
        {compact && <IconButton size="icon-xs" label={t("关闭选项")} onClick={close}><X /></IconButton>}
      </div>
      {content()}
      {problem && <p role="alert">{problem}</p>}
    </div>
  )
}
