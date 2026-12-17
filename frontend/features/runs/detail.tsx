import { ArrowUpRight, Folder, GitBranch } from "lucide-react"
import type { ConversationDrawer, MountConversationDrawer } from "@/features/conversations/ui/drawer"
import { useId, useLayoutEffect, useRef, useState } from "react"
import { sessionTime } from "@/entities/conversations/presentation"
import { uiText as t } from "@/shared/i18n"
import { StatusBadge, type StatusTone } from "@/shared/ui/data-display/status-badge"
import { LoadingState } from "@/shared/ui/feedback/loading-state"
import { DetailTabs } from "@/shared/ui/layout/detail-tabs"
import { ModalHeader } from "@/shared/ui/layout/dialog"
import { DetailHeader } from "@/shared/ui/layout/workspace"
import { Button } from "@/shared/ui/primitives/button"
import { RunActions } from "./actions"
import { type Controls, Mark, type Panel, RunTime } from "./common"
import { Records, RunFiles, Topology } from "./detail-records"
import { History, Ports, ServiceControls, Services } from "./detail-resources"
import { RunLog } from "./logs"
import { agentName, envName, keyOf, phase, phaseName, projectName, type Run, waiting } from "./model"
import "./detail.css"

type DetailProps = { row: Run; panel: Panel; controls: Controls; close: () => void }

function tone(row: Run): StatusTone {
  switch (phase(row)) {
    case "running": return "accent"
    case "review": return "success"
    case "ended": return row.review === "accepted" ? "success" : "neutral"
    case "failed": return "error"
    default: return "warning"
  }
}

// Anchor the chart to recorded events so historical runs do not go blank.
function Pulse({ row }: { row: Run }) {
  const end = row.pulse?.at(-1)
  if (!end) return null
  const times = new Set(row.pulse)
  const hint = t("截至 {0} 的一分钟内的对话更新", sessionTime(end))
  return <span className="rc-activity-window" role="img" aria-label={hint} title={hint}>
    {Array.from({ length: 20 }, (_, i) => {
      const start = end - 59 + i * 3
      const n = [start, start + 1, start + 2].filter(x => times.has(x)).length
      return <i key={start} style={{ height: 3 + n * 4, opacity: n ? 1 : 0.2 }} />
    })}
  </span>
}

function Overview({ row, controls, onStep }: Pick<DetailProps, "row" | "controls"> & { onStep: (id: string) => void }) {
  return (
    <div className="rc-overview">
      {row.kind === "agent" && (
        <div className="rc-counts">
          <span>{t("运行命令")} <strong>{row.commands}</strong></span>
          <span>{t("失败")} <strong className={row.failures ? "rc-del" : undefined}>{row.failures}</strong></span>
          <span>{t("文件变更")} <strong>{row.files?.length || 0}</strong></span>
        </div>
      )}
      {row.summary && <p className="rc-summary">{row.summary}</p>}
      {!!row.children?.length && <Topology row={row} onStep={onStep} />}
      {!!row.steps?.length && <>
        <h3>{t("最近活动")}</h3>
        <Records row={row} limit={5} />
      </>}
      {!!row.files?.length && <RunFiles row={row} controls={controls} />}
      {!row.children?.length && !row.steps?.length && !row.summary && !row.files?.length && <small>{t("暂无子活动")}</small>}
    </div>
  )
}

function Details({ row, panel, controls, close, onDetachedSuccess }: DetailProps & {onDetachedSuccess: () => void}) {
  const [tab, setTab] = useState<string>(row.has_log && row.kind !== "agent" && panel === "overview" ? "log" : panel)
  const [step, setStep] = useState<string>()
  const showStep = (id: string) => {
    setStep(id)
    setTab("steps")
  }
  const tabs = [
    { id: "overview", label: t("概览") },
    ...(row.has_log ? [{ id: "log", label: t("日志") }] : []),
    ...(row.kind === "agent" || row.steps?.length ? [{ id: "steps", label: t("执行记录") }] : []),
    ...(row.children?.length ? [{ id: "topology", label: t("执行拓扑") }] : []),
    ...(row.plan ? [{ id: "plan", label: t("计划") }] : []),
    ...(row.files?.length ? [{ id: "files", label: `${t("文件变更")} ${row.files.length}` }] : []),
  ]
  const selected = tabs.some(item => item.id === tab) ? tab : "overview"
  const confirming = panel === "stop" || panel === "retry"
  const decision = panel === "handle" || row.request_id || phase(row) === "failed"
  return (
    <>
      <DetailHeader
        title={row.title}
        icon={<Mark row={row} />}
        status={<StatusBadge tone={tone(row)}>{phaseName(row)}</StatusBadge>}
        metadata={<>
          <span>{[agentName(row), projectName(row), envName(row)].join(" · ")}</span>
          {row.branch && <span><GitBranch />{row.branch}</span>}
          {row.cwd && <span><Folder />{row.cwd}</span>}
          {row.session_name && row.session_name !== row.title && <span>{row.session_name}</span>}
          {row.started > 0 && <time>{sessionTime(row.started)}</time>}
          <RunTime row={row} />
          <Pulse row={row} />
          {!!row.pid && <span>PID {row.pid}</span>}
          {row.exit_code != null && <span>{t("退出码 {0}", row.exit_code)}</span>}
        </>}
        actions={<>
          {row.session && <Button type="button" size="xs" onClick={() => controls.conversation(row)}>
            {waiting(row) ? t("前往处理") : t("打开对话")} <ArrowUpRight />
          </Button>}
          {row.task && <Button size="xs" variant="outline" onClick={() => controls.go(row, { route: `/tasks/${row.task}` })}>
            {t("任务")}
          </Button>}
          {row.can_stop && !confirming && <Button size="xs" variant="outline" onClick={() => controls.select(row, "stop")}>
            {t("停止本轮")}
          </Button>}
          {row.review === "pending" && !row.historical && row.kind === "agent" && row.session && <Button size="xs" variant="outline" onClick={() => controls.select(row, "review")}>
            {t("验收")}
          </Button>}
          <Ports row={row} controls={controls} />
          <ServiceControls row={row} controls={controls} close={close} />
        </>}
      />
      {(confirming || decision) && <div className="rc-detail-actions">
        <RunActions row={row} panel={panel} onDetachedSuccess={onDetachedSuccess} controls={controls} close={close} />
      </div>}
      {!confirming && <DetailTabs prefix="run" label={t("运行详情")} items={tabs} value={selected}
        onChange={id => { setTab(id); setStep(undefined) }}
        panelClassName="rc-detail-panel">
        {id => {
          if (id === "log") return <RunLog row={row} visible={id === selected} />
          if (id !== selected) return null
          switch (id) {
            case "steps": return <Records row={row} focus={step} />
            case "files": return <RunFiles row={row} controls={controls} />
            case "topology": return <Topology row={row} onStep={showStep} />
            case "plan": return <p className="rc-summary">{row.plan}</p>
            default: return <Overview row={row} controls={controls} onStep={showStep} />
          }
        }}
      </DetailTabs>}
    </>
  )
}

type RunConversationProps = Omit<DetailProps, "row"> & {
  source: Run
  row?: Run
  error?: string
  onDetachedSuccess: () => void
}

function RunConversation({source, row, controls, close, panel, error, onDetachedSuccess}: RunConversationProps) {
  const host = useRef<HTMLDivElement>(null)
  const id = useId()
  const [canReview, allowReview] = useState(false)
  const [failed, fail] = useState(false)
  useLayoutEffect(() => {
    const node = host.current
    if (!node) return
    let disposed = false
    let release: (() => void) | undefined
    const path = "/chat/assistant.js"
    const options: ConversationDrawer = {
      snapshot: {
        route: "/sessions", environment: source.environment, title: source.session_name || source.title,
        conversation: {selected: source.session, session: {
          id: source.session, name: source.session_name || source.title, cwd: source.cwd,
          provider: source.provider, primary_project_id: source.project_id, cloud_environment: source.cloud_environment,
        }},
      },
      readOnly: !!source.read_only || document.querySelector<HTMLMetaElement>('meta[name="session-mode"]')?.content === "read-only",
      close, refresh: controls.refresh,
      expand: () => controls.conversation(source),
      navigate: snapshot => controls.go(source, snapshot),
      onRun: (run, busy) => { if (!disposed) allowReview(!busy && run === source.id) },
    }
    void import(/* @vite-ignore */ path).then((module: {mountConversationDrawer: MountConversationDrawer}) => {
      if (!disposed) release = module.mountConversationDrawer(node, options)
    }).catch(() => { if (!disposed) fail(true) })
    return () => {
      disposed = true
      queueMicrotask(() => release?.())
    }
  }, [source, controls, close])
  return <>
    <div ref={host} id={id} className="rc-conversation" />
    {failed && <Button onClick={() => controls.conversation(source)}>{t("打开原对话")}</Button>}
    {error && <div role="alert">{error}</div>}
    {panel === "review" && row?.review === "pending" && canReview && !error &&
      <div className="rc-review-bar"><RunActions onDetachedSuccess={onDetachedSuccess} row={row} panel={panel} controls={controls} close={close} /></div>}
  </>
}

type InspectorProps = Omit<DetailProps, "row"> & {
  conversation?: Run
  row?: Run
  rows: Run[]
  loading?: boolean
  error?: string
}

export function Inspector({ conversation, row, rows, panel, controls, close, loading, error }: InspectorProps) {
  const id = useId()
  const ref = useRef<HTMLDialogElement>(null)
  const scope = conversation ? keyOf(conversation) : row ? keyOf(row) : ""
  // A stream update can remove a resolved form before its HTTP receipt.
  // Only the same dialog, with no replacement request, may close on that receipt.
  const request = row?.request_id
  const destination = useRef({scope, panel, request})
  useLayoutEffect(() => {
    destination.current = {scope, panel, request}
  }, [scope, panel, request])
  const onDetachedSuccess = () => {
    const next = destination.current
    if (ref.current?.open && next.panel === panel && (!next.scope || next.scope === scope) && !next.request) close()
  }
  const ready = !loading && !(error && row)
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: Restore focus only on destination changes, never on streaming refreshes.
  useLayoutEffect(() => {
    const dialog = ref.current
    const selector = ready && panel === "history" ? "input" : "button"
    dialog?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true })
    if (dialog) dialog.scrollTop = 0
  }, [scope, panel, ready])
  const title = panel === "history" ? t("运行历史") : panel === "services" ? t("后台服务")
    : panel === "review" ? t("验收结果") : panel === "stop" ? t("停止本轮运行") : t("运行详情")
  return (
    <dialog ref={ref} className="rc-inspector shadcn-scope" data-panel={panel}
      data-conversation={!!conversation} aria-label={conversation ? title : undefined} aria-labelledby={conversation ? undefined : id} onCancel={close}
      onPointerDown={event => {
        if (event.target !== event.currentTarget) return
        const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect()
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) close()
      }}>
      {conversation ? <RunConversation key={scope} onDetachedSuccess={onDetachedSuccess} source={conversation} row={row} panel={panel}
        controls={controls} close={close} error={error} /> : <>
      <ModalHeader id={id} className="mb-0" title={title} closeLabel={t("返回列表")} closeButton={{ size: "icon-sm", onClick: close }} />
      {error && <div role="alert" className="ui-query-error">
        <span>{error}</span>
        <Button type="button" size="xs" variant="outline" onClick={controls.refresh}>{t("重试")}</Button>
      </div>}
      {loading ? <LoadingState className="rc-empty">{t("加载中…")}</LoadingState>
        : !ready || (error && !rows.length) ? null
        : panel === "history" ? <History rows={rows} controls={controls} />
        : panel === "services" ? <Services rows={rows} controls={controls} />
        : row ? <Details key={scope + panel} onDetachedSuccess={onDetachedSuccess} row={row} panel={panel} controls={controls} close={close} />
        : <p className="rc-empty">{t("此运行已不可用")}</p>}
      </>}
    </dialog>
  )
}
