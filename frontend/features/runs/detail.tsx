import {hostCapabilities} from "@/shared/lib/host-capabilities"
import { ArrowUpRight, Folder, GitBranch } from "lucide-react"
import { redactExecution } from "@/entities/conversations/execution"
import { useId, useLayoutEffect, useRef } from "react"
import { sessionTime } from "@/entities/conversations/presentation"
import { uiText as t } from "@/shared/i18n"
import { StatusBadge, type StatusTone } from "@/shared/ui/data-display/status-badge"
import { LoadingState } from "@/shared/ui/feedback/loading-state"
import { ModalHeader } from "@/shared/ui/layout/dialog"
import { DetailHeader } from "@/shared/ui/layout/workspace"
import { Button } from "@/shared/ui/primitives/button"
import { RunActions } from "./actions"
import { type Controls, Mark, type Panel, RunTime } from "./common"
import { Records, RunFiles } from "./detail-records"
import {History} from "./history"
import { Ports, ServiceControls, Services } from "./detail-resources"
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

function Overview({ row, controls }: Pick<DetailProps, "row" | "controls">) {
  return (
    <div className="rc-overview">
      {row.kind === "agent" && (
        <div className="rc-counts">
          <span>{t("运行命令")} <strong>{row.commands}</strong></span>
          <span>{t("失败")} <strong className={row.failures ? "rc-del" : undefined}>{row.failures}</strong></span>
          <span>{t("文件变更")} <strong>{row.files?.length || 0}</strong></span>
        </div>
      )}
      {row.summary && <p className="rc-summary">{redactExecution(row.summary)}</p>}
      {!!row.steps?.length && <>
        <h3>{t("最近活动")}</h3>
        <Records row={row} limit={5} />
      </>}
      {!!row.files?.length && <RunFiles row={row} controls={controls} />}
      {!row.steps?.length && !row.summary && !row.files?.length && <small>{t("暂无子活动")}</small>}
    </div>
  )
}

function Details({ row, panel, controls, close, onDetachedSuccess }: DetailProps & {onDetachedSuccess: () => void}) {
  const snapshot = !row.session || row.kind !== "agent"
  const decision = panel === "handle" || panel === "stop" || panel === "retry"
  return (
    <>
      <DetailHeader
        title={redactExecution(row.title)}
        icon={<Mark row={row} />}
        status={<StatusBadge tone={tone(row)}>{phaseName(row)}</StatusBadge>}
        metadata={<>
          <span>{[agentName(row), projectName(row), envName(row)].join(" · ")}</span>
          {row.branch && <span><GitBranch />{redactExecution(row.branch)}</span>}
          {row.cwd && <span><Folder />{redactExecution(row.cwd)}</span>}
          {row.session_name && row.session_name !== row.title && <span>{redactExecution(row.session_name)}</span>}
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
          {hostCapabilities.projectTools && row.task && <Button size="xs" variant="outline" onClick={() => controls.go(row, { route: `/tasks/${row.task}` })}>
            {t("任务")}
          </Button>}
          {row.can_stop && !decision && !row.historical && !row.read_only && <Button size="xs" variant="outline" onClick={() => controls.select(row, "stop")}>
            {t("停止本轮")}
          </Button>}
          {hostCapabilities.services && <Ports row={row} controls={controls} />}
          {hostCapabilities.services && <ServiceControls row={row} controls={controls} close={close} />}
        </>}
      />
      {decision && <div className="rc-detail-actions">
        <RunActions row={row} panel={panel} onDetachedSuccess={onDetachedSuccess} controls={controls} close={close} />
      </div>}
      {!decision && <div className="rc-detail-panel">
        {panel === "files" ? <RunFiles row={row} controls={controls} />
          : panel === "plan" ? <p className="rc-summary">{redactExecution(row.plan || "")}</p>
          : panel === "log" || row.has_log ? <RunLog row={row} />
          : snapshot && panel === "steps" ? <Records row={row} />
          : snapshot && <Overview row={row} controls={controls} />}
      </div>}
    </>
  )
}

type InspectorProps = Omit<DetailProps, "row"> & {
  row?: Run
  rows: Run[]
  environments: {id:string;name:string}[]
  loading?: boolean
  error?: string
}

export function Inspector({ row, rows, environments, panel, controls, close, loading, error }: InspectorProps) {
  const id = useId()
  const ref = useRef<HTMLDialogElement>(null)
  const scope = row ? keyOf(row) : ""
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
    const trigger = document.activeElement
    const history = dialog?.dataset.panel==="history"
    dialog?.showModal()
    return () => {
      dialog?.close()
      if (history) requestAnimationFrame(()=>{
        if (document.querySelector("dialog[open]")) return
        const button = trigger instanceof HTMLButtonElement && trigger.isConnected ? trigger :
          document.querySelector<HTMLButtonElement>(`.rc-center .rc-header button[aria-label="${t("运行历史")}"]`)
        button?.focus({preventScroll:true})
      })
    }
  }, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: Restore focus only on destination changes, never on streaming refreshes.
  useLayoutEffect(() => {
    const dialog = ref.current
    const selector = ready && panel === "history" ? "input" : "button"
    dialog?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true })
    if (dialog) dialog.scrollTop = 0
  }, [scope, panel, ready])
  const title = panel === "history" ? t("运行历史") : panel === "services" ? t("后台服务")
    : panel === "files" ? t("文件变更")
    : panel === "log" ? t("日志") : panel === "handle" ? t("待处理")
    : panel === "retry" ? t("重试本轮") : panel === "stop" ? t("停止本轮运行") : t("运行快照")
  return (
    <dialog ref={ref} className="rc-inspector shadcn-scope" data-panel={panel}
      aria-labelledby={id} onCancel={close}
      onKeyDownCapture={event=>{
        if (panel==="history" && event.key==="Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          close()
        }
      }}
      onPointerDown={event => {
        if (event.target !== event.currentTarget) return
        const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect()
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) close()
      }}>
      <ModalHeader id={id} className="mb-0" title={title} closeLabel={t("关闭")} closeButton={{ size: "icon-sm", onClick: close }} />
      {error && <div role="alert" className="ui-query-error">
        <span>{error}</span>
        <Button type="button" size="xs" variant="outline" onClick={controls.refresh}>{t("重试")}</Button>
      </div>}
      {panel === "history" ? <History environments={environments} controls={controls} /> : loading ? <LoadingState className="rc-empty">{t("加载中…")}</LoadingState>
        : !ready || (error && !rows.length) ? null
        : panel === "services" ? <Services rows={rows} controls={controls} />
        : row ? <Details key={scope + panel} onDetachedSuccess={onDetachedSuccess} row={row} panel={panel} controls={controls} close={close} />
        : <p className="rc-empty">{t("此运行已不可用")}</p>}
    </dialog>
  )
}
