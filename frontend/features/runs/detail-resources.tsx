import { ArrowUpRight, MessageSquare, Server, Square } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { sessionTime } from "@/entities/conversations/presentation"
import { uiText as t } from "@/shared/i18n"
import { PendingButton } from "@/shared/ui/actions/button"
import { SearchField } from "@/shared/ui/forms/search-field"
import { ResourceListItem } from "@/shared/ui/layout/workspace"
import { Button } from "@/shared/ui/primitives/button"
import { Mark, request, type Controls } from "./common"
import { historyRows } from "./detail-model"
import { keyOf, envKey, envName, phaseName, projectName, type Run } from "./model"

type Resources = { rows: Run[]; controls: Controls }

export function History({ rows, controls }: Resources) {
  const [search, setSearch] = useState("")
  const visible = historyRows(rows, search)
  return (
    <section className="rc-history">
      <SearchField label={t("搜索历史")} placeholder={t("搜索任务、项目或分支")} value={search} onChange={setSearch} />
      {!visible.length && <p className="rc-empty">{search ? t("没有匹配的历史任务") : t("暂无运行历史")}</p>}
      {visible.map(row => (
        <div key={keyOf(row)}>
          <ResourceListItem title={row.title} selected={false} icon={<Mark row={row} />}
            description={[projectName(row), row.branch, envName(row), phaseName(row),
              row.ended && sessionTime(row.ended)].filter(Boolean).join(" · ")}
            onSelect={() => controls.select(row, "overview")} />
          {row.session && <Button type="button" size="xs" variant="ghost" onClick={() => controls.conversation(row)}>
            <MessageSquare />{t("继续对话")}
          </Button>}
        </div>
      ))}
    </section>
  )
}

export function Services({ rows, controls }: Resources) {
  const services = rows.filter(row => !row.historical && row.ports?.length)
  if (!services.length) return <p className="rc-empty">{t("未发现监听端口的后台服务")}</p>
  return services.map(row => (
    <section key={keyOf(row)} className="rc-service">
      <h3><Server aria-hidden="true" />{row.title}<small>{phaseName(row)}</small></h3>
      <p>{[envName(row), projectName(row), row.branch, row.pid && `PID ${row.pid}`].filter(Boolean).join(" · ")}</p>
      <div className="ui-resource-actions">
        <Ports row={row} controls={controls} />
      </div>
      <div className="ui-resource-actions">
        <Button type="button" variant="outline" size="xs" onClick={() => controls.select(row)}>
          {t("查看来源任务")} <ArrowUpRight />
        </Button>
        {row.session && <Button type="button" size="xs" variant="ghost" onClick={() => controls.conversation(row)}>
          <MessageSquare />{t("原对话")}
        </Button>}
      </div>
      <ServiceControls row={row} controls={controls} />
    </section>
  ))
}

export function Ports({ row, controls }: { row: Run; controls: Controls }) {
  if (envKey(row) !== "local" || row.historical) return null
  return row.ports?.filter(port => Number.isInteger(port) && port > 0 && port <= 65535).map(port => (
    <Button type="button" key={port} variant="secondary" size="xs"
      onClick={() => controls.preview(row, port)}>
      localhost:{port} <ArrowUpRight />
    </Button>
  ))
}

// Tracked processes do not belong to the terminal manager. Never turn an
// untrack request into a process kill, or restart an inferred command.
export function ServiceControls({ row, controls, close }: { row: Run; controls: Controls; close?: () => void }) {
  const [confirm, setConfirm] = useState(false)
  const [status, setStatus] = useState<"idle" | "busy" | "stopping">("idle")
  const [error, setError] = useState("")
  const current = useRef<AbortController | null>(null)
  useEffect(() => () => current.current?.abort(), [])
  if (envKey(row) !== "local" || row.historical || (row.kind !== "terminal" && row.kind !== "process")) return null
  const terminal = row.kind === "terminal"
  const stopping = status === "stopping"
  async function submit() {
    if (current.current || status !== "idle" || row.read_only) return
    const controller = new AbortController()
    current.current = controller
    setStatus("busy")
    setError("")
    const id = encodeURIComponent(row.id)
    try {
      const options = { environment: row.environment, signal: controller.signal }
      if (terminal) {
        const result = await request<{ id: string; state: string }>(`/api/terminals/${id}/stop`, { ...options, method: "POST" })
        if (result.id !== row.id) throw new Error(t("终端响应与请求不匹配"))
      } else {
        const result = await request<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(row.session)}/background/${id}`, { ...options, method: "DELETE" })
        if (!result.ok) throw new Error(t("取消跟踪失败"))
      }
      if (controller.signal.aborted) return
      setStatus("stopping")
      controls.refresh()
      if (!terminal) close?.()
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(String(e))
        setStatus("idle")
      }
    } finally {
      current.current = null
    }
  }
  return (
    <div className="rc-service-controls">
      <div className="ui-resource-actions">
        {terminal && !row.attached && (
          <Button type="button" size="xs" variant="outline" onClick={() => controls.go(row, { route: "/terminals", terminal: { id: row.id } })}>
            {t("打开终端")}
          </Button>
        )}
        {terminal && row.status === "running" && !row.read_only && (confirm ? <>
          <span>{t("停止此终端及其中运行的进程？")}</span>
          <Button type="button" size="xs" variant="outline" disabled={status !== "idle"} onClick={() => setConfirm(false)}>
            {t("取消")}
          </Button>
          <PendingButton size="xs" variant="destructive" pending={status !== "idle"} pendingLabel={t("正在停止…")} onClick={submit}>
            {t("确认停止")}
          </PendingButton>
        </> : <Button type="button" size="xs" variant="outline" onClick={() => setConfirm(true)}>
          <Square />{t("停止终端")}
        </Button>)}
        {!terminal && row.can_untrack && !row.read_only && <PendingButton size="xs" variant="outline" pending={status === "busy"} disabled={stopping}
          pendingLabel={t("正在取消跟踪…")} onClick={submit} title={t("保留进程，仅取消跟踪")}>
          {t("取消跟踪")}
        </PendingButton>}
      </div>
      {row.read_only && <small>{t("当前环境为只读模式。")}</small>}
      {!terminal && <small>{t("仅跟踪外部进程，无法停止或重启。")}</small>}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
