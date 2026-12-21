import {useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode} from "react"
import {RunIdentity, RunWave} from "@/features/runs/board"
import {command} from "@/features/runs/actions"
import {phase, phaseName, type Run} from "@/features/runs/model"
import {uiText as t} from "@/shared/i18n"
import {Button} from "@/shared/ui/primitives/button"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {Textarea} from "@/shared/ui/primitives/textarea"
import {ModalHeader, ModalFooter} from "@/shared/ui/layout/dialog"
import {PendingButton} from "@/shared/ui/actions/button"
import {assistantRequestID, delegationTool} from "../runtime/api"
import type {AssistantPageContext, DispatchState, TimelineItem} from "../model/types"

type Project = {
  id: string
  name: string
  environment_id: string
  connected: boolean
  path: string
  worktrees?: {path: string; branch?: string; missing?: boolean; bare?: boolean}[]
}
type Agent = {provider: string; available: boolean; reason?: string; read_only: boolean}

function Overlay({
  title,
  close,
  children,
  preview,
}: {
  title: string
  close: () => void
  children: ReactNode
  preview?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className="bot-delegation-dialog shadcn-scope"
      data-preview={preview}
      aria-labelledby={id}
      onCancel={close}
    >
      <ModalHeader title={title} id={id} closeButton={{onClick: close, size: "icon-sm"}} />
      {children}
    </dialog>
  )
}

export function ConversationPreview({
  dispatch,
  mount,
  close,
}: {
  dispatch: DispatchState
  mount: NonNullable<AssistantPageContext["previewSession"]>
  close: () => void
}) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => (host.current ? mount(host.current, dispatch, close) : undefined), [dispatch, mount, close])
  return (
    <Overlay title={t("查看对话")} close={close} preview>
      <div ref={host} className="bot-conversation-pane" />
    </Overlay>
  )
}

export function DelegationCard({
  item,
  dispatch: d,
  open,
  resume,
}: {
  item: TimelineItem
  dispatch: DispatchState
  open: (d: DispatchState) => void
  resume: (d: DispatchState) => void
}) {
  const [error, setError] = useState("")
  const [pending, setPending] = useState(false)
  const waiting = d.status === "approval" || d.status === "question"
  const row: Run = {
    kind: "agent",
    environment: d.environment_id || "local",
    session: d.session_id,
    id: d.run_id || "",
    provider: d.provider,
    project: d.project_name,
    project_id: d.project_id,
    cwd: d.directory || "",
    branch: d.branch,
    title: d.title || item.content,
    started: (d.started_at || item.created_at) / 1000,
    status: waiting ? "waiting" : d.status,
    request_kind: d.status === "approval" || d.status === "question" ? d.status : undefined,
    commands: 0,
    failures: 0,
  }
  async function stop() {
    setPending(true)
    setError("")
    try {
      await command(row, "stop")
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  const status = d.status === "starting" ? t("启动中") : phaseName(row)
  const running = d.status === "running"
  return (
    <div className="rc-board bot-delegation" data-size="small" data-motion="true">
      <article className="rc-card" data-phase={phase(row)} data-status={d.status}>
        <button type="button" className="rc-row" disabled={!d.session_id} onClick={() => open(d)}>
          <RunIdentity row={row} detailed />
        </button>
        <div className="rc-card-activity">
          {running && <RunWave />}
          <strong>{status}</strong>
          <span className="rc-clip">{d.mode === "edit" ? t("允许修改") : t("只读排查")}</span>
          {d.session_id && (
            <Button variant="ghost" size="xs" onClick={() => open(d)}>
              {t("查看对话")}
            </Button>
          )}
          {(running || waiting) && row.id && (
            <Button size="xs" variant="outline" disabled={pending} onClick={stop}>
              {t("停止本轮")}
            </Button>
          )}
          {d.delegation_id && d.session_id && ["completed", "stopped", "failed"].includes(d.status) && (
            <Button size="xs" variant="outline" onClick={() => resume(d)}>
              {d.status === "completed" && d.mode === "investigate" ? t("继续修复") : t("继续")}
            </Button>
          )}
        </div>
      </article>
      {error && <div role="alert">{error}</div>}
      {d.summary && <div className="bot-delegation-result">{d.summary}</div>}
    </div>
  )
}

export function DelegateDialog({
  csrfToken,
  source,
  draft,
  close,
  refresh,
}: {
  csrfToken: string
  source?: DispatchState
  draft: string
  close: () => void
  refresh: () => void
}) {
  const id = useId()
  const [targets, setTargets] = useState<
    {label: string; project_id: string; environment_id: string; worktree_id: string}[]
  >([])
  const [selection, select] = useState("")
  const target = targets[Number.parseInt(selection, 10)]
  const environment_id = target?.environment_id
  const [agents, setAgents] = useState<Agent[]>([])
  const [agent, setAgent] = useState("")
  const [mode, setMode] = useState(source?.status === "completed" ? "edit" : source?.mode || "investigate")
  const [instruction, setInstruction] = useState(draft)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const request = useRef({body: "", id: ""})
  useEffect(() => {
    if (source) return
    let disposed = false
    delegationTool<{projects: Project[]}>(csrfToken, "project_list", {})
      .then(({projects}) => {
        if (disposed) return
        const options = projects
          .filter((p) => p.connected)
          .flatMap((p) => {
            const paths = new Map([[p.path, ""]])
            for (const wt of p.worktrees || [])
              if (wt.path && !wt.missing && !wt.bare) paths.set(wt.path, wt.branch || "")
            return [...paths]
              .filter(([path]) => !!path)
              .map(([path, branch]) => ({
                project_id: p.id,
                environment_id: p.environment_id,
                worktree_id: path,
                label: [p.name, p.environment_id, branch, path].filter(Boolean).join(" · "),
              }))
          })
        setTargets(options)
        if (!options.length) setError(t("暂无可用项目"))
        if (options.length === 1) select("0")
      })
      .catch((e) => {
        if (!disposed) setError(e.message)
      })
    return () => {
      disposed = true
    }
  }, [csrfToken, source])
  useEffect(() => {
    if (!environment_id) return
    let disposed = false
    delegationTool<{agents: Agent[]}>(csrfToken, "agent_list", {environment_id})
      .then((data) => {
        if (!disposed) setAgents(data.agents)
      })
      .catch((e) => {
        if (!disposed) setError(e.message)
      })
    return () => {
      disposed = true
    }
  }, [csrfToken, environment_id])
  const valid = (a: Agent) => a.available && (mode === "edit" || a.read_only)
  async function submit() {
    const input = source
      ? {delegation_id: source.delegation_id, instruction, mode}
      : {
          project_id: target.project_id,
          environment_id,
          worktree_id: target.worktree_id,
          agent,
          mode,
          instruction,
          title: Array.from(instruction.trim()).slice(0, 60).join(""),
        }
    const body = JSON.stringify(input)
    if (request.current.body !== body) request.current = {body, id: assistantRequestID()}
    setPending(true)
    setError("")
    try {
      await delegationTool(csrfToken, source ? "agent_continue" : "agent_delegate", input, request.current.id)
      refresh()
      close()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  return (
    <Overlay title={source ? t("继续对话") : t("交给 Agent")} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <fieldset disabled={pending}>
          {source ? (
            <strong>
              {[source.title, source.provider, source.project_name, source.environment_id, source.branch]
                .filter(Boolean)
                .join(" · ")}
            </strong>
          ) : (
            <label htmlFor={id + "-project"}>
              {t("项目与工作目录")}
              <NativeSelect
                id={id + "-project"}
                required
                value={selection}
                onChange={(e) => {
                  if (targets[Number.parseInt(e.target.value, 10)]?.environment_id !== environment_id) {
                    setAgents([])
                    setAgent("")
                  }
                  select(e.target.value)
                  setError("")
                }}
              >
                <Option value="">{t("请选择项目")}</Option>
                {targets.map((option, i) => (
                  <Option value={i} key={JSON.stringify(option)}>
                    {option.label}
                  </Option>
                ))}
              </NativeSelect>
            </label>
          )}
          <label htmlFor={id + "-mode"}>
            {t("权限")}
            <NativeSelect
              id={id + "-mode"}
              value={mode}
              onChange={(e) => {
                setMode(e.target.value === "edit" ? "edit" : "investigate")
                setAgent("")
              }}
            >
              <Option value="investigate">{t("只读排查")}</Option>
              <Option value="edit">{t("允许修改")}</Option>
            </NativeSelect>
          </label>
          {!source && (
            <label htmlFor={id + "-agent"}>
              Agent
              <NativeSelect
                id={id + "-agent"}
                required
                value={agent}
                onChange={(e) => setAgent(e.target.value)}
              >
                <Option value="">{t("选择 Agent")}</Option>
                {agents.map((a) => (
                  <Option key={a.provider} value={a.provider} disabled={!valid(a)}>
                    {a.provider}
                    {!valid(a) && " · " + (a.reason || t("不支持只读排查"))}
                  </Option>
                ))}
              </NativeSelect>
            </label>
          )}
          <label htmlFor={id + "-instruction"}>
            {t("执行指令")}
            <Textarea
              id={id + "-instruction"}
              rows={4}
              required
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
            />
          </label>
        </fieldset>
        {error && <div role="alert">{error}</div>}
        <ModalFooter closeButton={{onClick: close}}>
          <PendingButton
            type="submit"
            pending={pending}
            pendingLabel={t("启动中")}
            disabled={
              !instruction.trim() ||
              (!source && (!target || !agents.some((a) => a.provider === agent && valid(a))))
            }
          >
            {mode === "edit" ? t("允许修改并执行") : t("开始排查")}
          </PendingButton>
        </ModalFooter>
      </form>
    </Overlay>
  )
}
