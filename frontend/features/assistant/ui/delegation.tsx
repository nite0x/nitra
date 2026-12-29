import type {BotRequest} from "../runtime/api"
import {useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode} from "react"
import {RunCard, RunIdentity, RunWave} from "@/features/runs/board"
import {command, pendingRun, RunActions} from "@/features/runs/actions"
import {phaseName, type Run} from "@/features/runs/model"
import {uiText as t} from "@/shared/i18n"
import {MarkdownDocument, markdownElements} from "@/shared/ui/data-display/markdown-document"
import {Button} from "@/shared/ui/primitives/button"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {attachmentData} from "@/entities/conversations/attachment-data"
import {Input} from "@/shared/ui/primitives/input"
import {Textarea} from "@/shared/ui/primitives/textarea"
import {ModalHeader} from "@/shared/ui/layout/dialog"
import {PendingButton} from "@/shared/ui/actions/button"
import {assistantRequestID, delegationTool, requestJSON} from "../runtime/api"
import type {AssistantPageContext, DispatchState, TimelineItem, ActionProposal} from "../model/types"

type Project = {
  id: string
  name: string
  environment_id: string
  connected: boolean
  path: string
  worktrees?: {path: string; branch?: string; missing?: boolean; bare?: boolean}[]
}
type Agent = {provider: string; available: boolean; reason?: string; read_only: boolean}

export function Overlay({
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

const resultElements = {
  ...markdownElements,
  img: ({alt}: {alt?: string}) => <span>{alt}</span>,
  a: ({href, children}: {href?: string; children?: ReactNode}) =>
    href && /^https?:\/\//i.test(href) ? (
      <a className="aui-md-a" href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    ) : <span>{children}</span>,
}

export function DelegationResult({children}: {children: string}) {
  return (
    <div className="aui-md bot-delegation-markdown">
      <MarkdownDocument components={resultElements}>{children}</MarkdownDocument>
    </div>
  )
}

function DelegationRequest({row, open, summary}: {row: Run; open: () => void; summary?: string}) {
  const {environment, session, id, turn_id} = row
  const [current, setCurrent] = useState<Run>()
  const refresh = useRef<() => void>(() => {})
  useEffect(() => {
    const controller = new AbortController()
    const {signal} = controller
    let timer: number
    let reading = false
    async function read() {
      if (reading || signal.aborted) return
      reading = true
      window.clearTimeout(timer)
      try {
        const live = await pendingRun({environment, session, id, turn_id}, signal)
        if (!signal.aborted) setCurrent(live)
      } catch {
        if (!signal.aborted) setCurrent(undefined)
      } finally {
        reading = false
        if (!signal.aborted) timer = window.setTimeout(read, 3000)
      }
    }
    refresh.current = read
    void read()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [environment, session, id, turn_id])
  return current ? (
    <RunActions
      row={current}
      controls={{select: open, refresh: () => refresh.current()}}
      close={() => setCurrent(undefined)}
    />
  ) : <div className="bot-delegation-result">{summary}</div>
}

export function DelegationCard({
  item,
  dispatch: d,
  grouped,
  csrfToken,
  open,
  resume,
}: {
  grouped?: boolean
  csrfToken: BotRequest
  item: TimelineItem
  dispatch: DispatchState
  open: (d: DispatchState) => void
  resume: (d: DispatchState) => void
}) {
  const [error, setError] = useState("")
  const [pending, setPending] = useState(false)
  const [excluded, setExcluded] = useState<number[]>([])
  async function exclude(reference_index: number) {
    setPending(true)
    setError("")
    try {
      await requestJSON(csrfToken, "/api/assistant/memories/exclude", {
        method: "POST",
        body: JSON.stringify({delegation_id: d.delegation_id, round: d.round, reference_index}),
      })
      setExcluded((prev) => [...prev, reference_index])
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPending(false)
    }
  }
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
    title: (d.title || item.content).split("\n")[0].slice(0,60),
    ended: !grouped&&["completed","failed","stopped"].includes(d.status)?item.updated_at/1000:undefined,
    started: (d.started_at || item.created_at) / 1000,
    status: waiting ? "waiting" : d.status,
    request_kind: d.status === "approval" || d.status === "question" ? d.status : undefined,
    turn_id: d.turn_id,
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
  const status = d.status === "queued" ? t("排队中") : d.status === "starting" ? t("启动中") : phaseName(row)
  const verification: Record<string, string> = {
    passed: t("验证通过"),
    failed: t("验证失败"),
    unavailable: t("验证环境不可用"),
    not_run: t("无可核实的验证命令"),
  }
  const running = d.status === "running"
  return (
    <div className="rc-board bot-delegation" data-size="small" data-motion="true">
      <RunCard row={row} status={d.status}>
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
          {!grouped && (running || waiting) && row.id && (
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
      </RunCard>
      {d.decision && <details className="bot-delegation-result"><summary>{t("调度依据")}</summary>{d.decision.split(" · ").map(part => t(part)).join(" · ")}</details>}
      {error && <div role="alert">{error}</div>}
      {waiting && row.session && row.id ? (
        <DelegationRequest
          key={JSON.stringify([row.environment, row.session, row.id, row.turn_id])}
          row={row}
          open={() => open(d)}
          summary={d.summary}
        />
      ) : d.summary && (d.status === "completed" ? (
        <DelegationResult>{d.summary}</DelegationResult>
      ) : (
        <div className="bot-delegation-result">{d.summary}</div>
      ))}
      <details className="bot-task-details">
       <summary>{t("任务详情")}</summary>
       {!grouped&&item.instruction&&<div className="bot-delegation-result">{item.instruction}</div>}
       <div>{[d.provider,d.project_name,d.branch,d.directory,d.environment_id].filter(Boolean).join(" · ")}</div>
       {d.session_id&&<Button variant="ghost" size="xs" onClick={()=>open(d)}>{t("查看执行日志")}</Button>}
      {d.references && (
        <details>
          <summary>{t("引用与来源")}</summary>
          {d.references.split("\n").map((line, index) => (
            <div className="bot-options" key={line}>
              {line}
              {line && !line.startsWith("附件 ") && (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={pending || excluded.includes(index)}
                  onClick={() => exclude(index)}
                >
                  {excluded.includes(index) ? t("已排除") : t("从后续上下文中排除")}
                </Button>
              )}
            </div>
          ))}
          <small>{t("撤销只影响后续请求，已发送的内容无法撤回。")}</small>
        </details>
      )}
      {[
        [t("验收条件"), d.acceptance],
        [t("工作区基线"), d.baseline],
        [t("变更与证据"), d.evidence],
        [t("验证记录"), d.verification && (verification[d.verification] || d.verification)],
      ].map(
        ([key, text]) =>
          text && (
            <details key={key}>
              <summary>{key}</summary>
              <div className="bot-delegation-result">{text}</div>
            </details>
          ),
      )}
      </details>
    </div>
  )
}

export function DelegationComposer({
  csrfToken,
  source: initial,
  reference: initialReference,
  proposal,
  draft,
  close,
  refresh,
}: {
  csrfToken: BotRequest
  source?: DispatchState
  proposal?: ActionProposal
  reference?: DispatchState
  draft: string
  close: () => void
  refresh: () => void
}) {
  const id = useId()
  const [source, setSource] = useState(initial)
  const [reference, setReference] = useState(initialReference)
  const chooseSource = !!proposal?.arguments?.delegation_id && !initial
  const [candidates, setCandidates] = useState<DispatchState[]>([])
  const [targets, setTargets] = useState<
    {label: string; project_id: string; environment_id: string; worktree_id: string}[]
  >([])
  const [selection, select] = useState("")
  const target = targets[Number.parseInt(selection, 10)]
  const environment_id = target?.environment_id || source?.environment_id
  const [agents, setAgents] = useState<Agent[]>([])
  const [agent, setAgent] = useState(String(proposal?.arguments?.agent || ""))
  const [isolate, setIsolate] = useState(proposal?.arguments?.isolate === true)
  const [acceptance, setAcceptance] = useState(String(proposal?.arguments?.acceptance || ""))
  const [attachments, setAttachments] = useState<string[]>([])
  const [uploadFailed, setUploadFailed] = useState(false)
  const [verify, setVerify] = useState(false)
  const [reviewer, setReviewer] = useState("")
  const [autoRepair, setRepair] = useState(false)
  const [parallel, setParallel] = useState("")
  const [other, selectOther] = useState("")
  const peer = targets[Number.parseInt(other, 10)]
  const plan = verify || !!reviewer || !!parallel
  const local = (source?.environment_id || environment_id) === "local"
  const executionAgent = source?.provider || agent
  const [mode, setMode] = useState(
    proposal?.arguments?.mode === "edit" || (source?.status === "completed" && !source.linked)
      ? "edit"
      : source?.mode || "investigate",
  )
  const [instruction, setInstruction] = useState(draft)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const request = useRef({body: "", id: ""})
  useEffect(() => {
    let disposed = false
    if (chooseSource) {
      delegationTool<{delegations: DispatchState[]}>(csrfToken, "agent_status", {})
        .then(({delegations}) => {
          if (disposed) return
          const unique = delegations.filter(
            (d, i) =>
              d.session_id &&
              d.delegation_id &&
              delegations.findIndex((other) => other.delegation_id === d.delegation_id) === i,
          )
          setCandidates(unique)
        })
        .catch((e) => {
          if (!disposed) setError(e.message)
        })
      return () => {
        disposed = true
      }
    }
    if (source) return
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
        const project = reference?.project_id || proposal?.arguments?.project_id
        const matches = options.filter(
          (o) => o.project_id === project && (!reference || o.worktree_id === reference.directory),
        )
        if (matches.length === 1) select(String(options.indexOf(matches[0])))
        else if (!project && options.length === 1) select("0")
      })
      .catch((e) => {
        if (!disposed) setError(e.message)
      })
    return () => {
      disposed = true
    }
  }, [csrfToken, source, reference, proposal, chooseSource])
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
    const title = Array.from(instruction.trim()).slice(0, 60).join("")
    const scope = {
      project_id: source?.project_id || target?.project_id,
      environment_id,
      worktree_id: source?.directory || target?.worktree_id,
    }
    const base = {
      instruction,
      acceptance,
      delegation_id: source?.delegation_id,
      reference_id: reference?.delegation_id,
      isolate,
    }
    const steps: object[] = [{...scope, ...base, id: "main", title, stage: mode, agent: executionAgent}]
    if (parallel)
      steps.push({
        ...scope,
        project_id: peer.project_id,
        worktree_id: peer.worktree_id,
        id: "parallel",
        title,
        agent: parallel,
        stage: "investigate",
        instruction,
        acceptance,
      })
    if (verify)
      steps.push({
        ...scope,
        id: "verify",
        title: t("验证"),
        stage: "verify",
        agent: executionAgent,
        instruction: t("运行与修改相关的仓库测试并提供证据。"),
        acceptance,
        depends_on: ["main"],
      })
    if (reviewer)
      steps.push({
        ...scope,
        id: "review",
        title: t("独立审查"),
        stage: "review",
        agent: reviewer,
        instruction: t("对照原始目标、变更与验证记录进行独立审查。"),
        acceptance,
        depends_on: verify ? ["main", "verify"] : ["main"],
      })
    const input = plan
      ? {title, steps, auto_repair: mode === "edit" && autoRepair}
      : {
          ...base,
          mode,
          ...(!source && {...scope, agent, title}),
          proposal_id: proposal?.id,
          attachment_ids: attachments,
        }
    const body = JSON.stringify(input)
    if (request.current.body !== body) request.current = {body, id: assistantRequestID()}
    setPending(true)
    setError("")
    try {
      await delegationTool(
        csrfToken,
        plan ? "agent_plan" : source ? "agent_continue" : "agent_delegate",
        input,
        request.current.id,
      )
      refresh()
      close()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  async function upload(files: File[]) {
    setError("")
    setAttachments([])
    setUploadFailed(false)
    setPending(true)
    try {
      if (files.length > 4 || files.reduce((sum, file) => sum + file.size, 0) > 8 * 1024 * 1024)
        throw new Error(t("最多 4 个附件，总计不超过 8 MiB"))
      const paths: string[] = []
      for (const file of files) {
        const data = await attachmentData(file)
        const result = await requestJSON<{path: string}>(csrfToken, "/api/chat-attachments", {
          method: "POST",
          body: JSON.stringify({name: file.name, data}),
        })
        if (!result.path) throw new Error(t("附件保存结果无效，请重新添加"))
        paths.push(result.path)
      }
      setAttachments(paths)
    } catch (e) {
      setUploadFailed(true)
      setError((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  const title = source ? t("继续对话") : t("交给 Agent")
  const ready = !!source || (!chooseSource && !!target && agents.some((a) => a.provider === agent && valid(a)))
  return (
    <form
      className="bot-delegate-card shadcn-scope"
      aria-label={title}
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <strong>{title}</strong>
      <fieldset disabled={pending}>
        <details open={!ready} className="bot-delegate-target">
          <summary>
            {[executionAgent, source?.title || source?.project_name || target?.label,
              mode === "edit" ? t("允许修改") : t("只读排查")]
              .filter(Boolean)
              .join(" · ")}
          </summary>
          <div className="bot-delegate-fields">
            {chooseSource ? (
              <label htmlFor={id + "-source"}>
                {t("继续对话")}
                <NativeSelect
                  id={id + "-source"}
                  required
                  value={source?.delegation_id || ""}
                  onChange={(e) => {
                    setSource(candidates.find((d) => d.delegation_id === e.target.value))
                    setAttachments([])
                    setUploadFailed(false)
                  }}
                >
                  <Option value="">{t("已关联对话")}</Option>
                  {candidates.map((d) => (
                    <Option key={d.delegation_id} value={d.delegation_id}>
                      {[d.title, d.provider, d.project_name, d.environment_id, d.branch, d.session_id]
                        .filter(Boolean)
                        .join(" · ")}
                    </Option>
                  ))}
                </NativeSelect>
              </label>
            ) : source ? (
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
                    setAttachments([])
                    setUploadFailed(false)
                    selectOther("")
                    if (targets[Number.parseInt(e.target.value, 10)]?.environment_id !== environment_id) {
                      setParallel("")
                      setReviewer("")
                      setAgents([])
                      if (!proposal) setAgent("")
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
              {t("目录访问")}
              <NativeSelect
                id={id + "-mode"}
                value={mode}
                onChange={(e) => {
                  setParallel("")
                  setReviewer("")
                  setRepair(false)
                  setVerify(false)
                  setMode(e.target.value === "edit" ? "edit" : "investigate")
                  setAgent("")
                }}
              >
                <Option value="investigate">{t("只读排查")}</Option>
                <Option value="edit">{t("允许修改")}</Option>
              </NativeSelect>
            </label>
            {!source && !chooseSource && (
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
          </div>
        </details>
        <details className="bot-instruction" open={!draft}>
          <summary>{t("执行目标")} · {instruction.split("\n")[0].slice(0,60)}</summary>
        <label htmlFor={id + "-instruction"}>
          {t("执行指令")}
          <Textarea
            id={id + "-instruction"}
            rows={3}
            required
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
          />
        </label>
        </details>
        {source && !proposal && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              setReference(source)
              setIsolate(false)
              setSource(undefined)
              setUploadFailed(false)
              setAttachments([])
              setError("")
            }}
          >
            {t("引用到新对话")}
          </Button>
        )}
        {reference && (
          <small>
            {t("引用到新对话")} · {reference.title || reference.session_id}
          </small>
        )}
        <details>
          <summary>{t("验收、隔离与协作")}</summary>
          <label htmlFor={id + "-accept"}>
            {t("验收条件")}
            <Input id={id + "-accept"} value={acceptance} onChange={(e) => setAcceptance(e.target.value)} />
          </label>
          <div className="bot-options">
            {!source && (
              <label>
                <input type="checkbox" checked={isolate} onChange={(e) => setIsolate(e.target.checked)} />
                {t("新建独立工作树")}
              </label>
            )}
            {!proposal && !uploadFailed && !attachments.length && mode === "edit" && (
              <label>
                <input type="checkbox" checked={verify} onChange={(e) => setVerify(e.target.checked)} />
                {t("修改后运行测试")}
              </label>
            )}
            {!proposal && !uploadFailed && !attachments.length && (!source || mode === "edit") && (
              <label htmlFor={id + "-peer"}>
                {mode === "edit" ? t("独立审查") : t("并行排查")}
                <NativeSelect
                  id={id + "-peer"}
                  value={mode === "edit" ? reviewer : parallel}
                  onChange={(e) =>
                    mode === "edit" ? setReviewer(e.target.value) : setParallel(e.target.value)
                  }
                >
                  <Option value="">{t("未设置")}</Option>
                  {agents.map((a) => (
                    <Option key={a.provider} value={a.provider} disabled={!a.available || !a.read_only}>
                      {a.provider}
                    </Option>
                  ))}
                </NativeSelect>
              </label>
            )}
            {parallel && (
              <label htmlFor={id + "-other"}>
                {t("并行排查目录")}
                <NativeSelect
                  id={id + "-other"}
                  required
                  value={other}
                  onChange={(e) => selectOther(e.target.value)}
                >
                  <Option value="">{t("请选择项目")}</Option>
                  {targets.map(
                    (p, i) =>
                      p.environment_id === environment_id && (
                        <Option key={JSON.stringify(p)} value={i}>
                          {p.label}
                        </Option>
                      ),
                  )}
                </NativeSelect>
              </label>
            )}
            {mode === "edit" && plan && (
              <label>
                <input type="checkbox" checked={autoRepair} onChange={(e) => setRepair(e.target.checked)} />
                {t("允许自动返修一轮")}
              </label>
            )}
          </div>
          {!plan &&
            (local ? (
              <label htmlFor={id + "-files"}>
                {t("附件（文本共 16 KiB，图片每张 4 MiB）")}
                <Input
                  id={id + "-files"}
                  type="file"
                  multiple
                  key={source?.delegation_id || selection}
                  onChange={(e) => void upload(Array.from(e.currentTarget.files || []))}
                />
              </label>
            ) : (
              <small>{t("附件仅支持本地执行环境")}</small>
            ))}
        </details>
      </fieldset>
      {error && <div role="alert">{error}</div>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={close}>{t("取消")}</Button>
        <PendingButton
          type="submit"
          pending={pending}
          pendingLabel={t("启动中")}
          disabled={uploadFailed || !instruction.trim() || (!!parallel && !peer) || !ready}
        >
          {mode === "edit" ? t("允许修改并执行") : t("开始排查")}
        </PendingButton>
      </div>
    </form>
  )
}

export function DispatchChoice({proposal, csrfToken, refresh, readOnly}: {
  proposal: ActionProposal
  csrfToken: BotRequest
  refresh: () => void
  readOnly: boolean
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  async function select(choice: string) {
    setPending(true)
    setError("")
    try {
      await delegationTool(csrfToken, "dispatch_choice", {id: proposal.id, choice})
      refresh()
    } catch (e) {
      setError((e as Error).message)
      setPending(false)
    }
  }
  const choices = Object.entries(proposal.arguments?.choices ?? {})
  return <article className="nitra-assistant-event-card">
    <strong>{proposal.arguments?.field === "confirm" ? proposal.title : t(proposal.title)}</strong>
    {proposal.status === "pending" && !readOnly && <div className="flex flex-wrap gap-2">
      {choices.map(([id, label]) => <Button key={id} variant="outline" size="sm" disabled={pending}
        onClick={() => select(id)}>{proposal.arguments?.field === "confirm" ? t(String(label)) : String(label)}</Button>)}
      <Button variant="ghost" size="sm" disabled={pending} onClick={() => select("cancel")}>{t("取消")}</Button>
    </div>}
    {proposal.status === "rejected" && <span>{t("已取消")}</span>}
    {error && <div role="alert">{error}</div>}
  </article>
}
