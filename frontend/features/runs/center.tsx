import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import {
  Activity,
  Folder,
  ArrowLeft,
  ArrowUpRight,
  Check,
  CircleAlert,
  GitBranch,
  List,
  Network,
  Server,
  SquareTerminal,
  Columns3,
} from "lucide-react"
import { createAPIClient } from "@/core/api-client"
import type { PageSnapshot } from "@/core/page-protocol"
import { AgentIcon } from "@/entities/conversations/agent-icon"
import { uiText as t } from "@/shared/i18n"
import { DetailHeader, ResourceListItem, WorkspaceLayout } from "@/shared/ui/layout/workspace"
import { DetailTabs } from "@/shared/ui/layout/detail-tabs"
import { ResourceListHeader, ResourceFilters } from "@/shared/ui/layout/resource-list"
import { SearchField } from "@/shared/ui/forms/search-field"
import { FilterGroup } from "@/shared/ui/actions/filter-group"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/primitives/tooltip"
import { StatusBadge, type StatusTone } from "@/shared/ui/data-display/status-badge"
import { LoadingState } from "@/shared/ui/feedback/loading-state"
import { Button } from "@/shared/ui/primitives/button"
import {
  active,
  done,
  elapsed,
  failed,
  keyOf,
  labels,
  stateName,
  stepName,
  summarize,
  totals,
  waiting,
  type Run,
} from "./model"
import { RunLog } from "./logs"

type Navigate = (s: PageSnapshot) => void
const request = createAPIClient({
  context: () => ({ environment: "local", revision: 0 }),
  token: document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content || "",
  read: (path, opts) => fetch(path, opts),
  text: t,
})

function useRuns(open: boolean, tail: string, revision: number) {
  const [rows, setRows] = useState<Run[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState<{ key: string; text: string } | null>(null)
  const [away, setAway] = useState<string[]>([])
  const prior = useRef<Map<string, string>>(new Map())
  const initialized = useRef(false)
  const hidden = useRef<Map<string, string> | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision restarts polling on explicit refresh.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    let abort: AbortController | undefined
    const poll = async () => {
      clearTimeout(timer)
      abort?.abort()
      if (document.hidden) {
        hidden.current ??= new Map(prior.current)
        return
      }
      const current = new AbortController()
      abort = current
      try {
        const next = await request<Run[]>(open ? `/api/runs?ports=1&${tail}` : "/api/runs", {
          signal: current.signal,
        })
        if (current.signal.aborted) return
        const alerts: string[] = []
        let firstAlert = ""
        const digest: string[] = []
        next.sort(
          (a, b) =>
            Number(waiting(b)) - Number(waiting(a)) ||
            Number(failed(b.status)) - Number(failed(a.status)) ||
            Number(done(a.status)) - Number(done(b.status)) ||
            b.started - a.started ||
            keyOf(a).localeCompare(keyOf(b)),
        )
        for (const row of next) {
          const key = keyOf(row)
          const [old, attention] = prior.current.get(key)?.split("|") || []
          if (
            (old &&
              old !== row.status &&
              (active(old) || old === "waiting") &&
              (done(row.status) || waiting(row))) ||
            (initialized.current && waiting(row) && (!old || (!Number(attention) && row.attention?.length)))
          ) {
            firstAlert ||= key
            alerts.push(`${row.title} · ${stateName(waiting(row) ? "waiting" : row.status)}`)
          }
          if (hidden.current && hidden.current.get(key) !== summarize(row)) digest.push(key)
        }
        if (alerts.length) setNotice({ key: firstAlert, text: alerts.join(" · ") })
        if (digest.length) setAway((prev) => Array.from(new Set([...prev, ...digest])))
        hidden.current = null
        initialized.current = true
        prior.current = new Map(next.map((row) => [keyOf(row), summarize(row)]))
        setLoaded(true)
        setRows(next)
        setError("")
      } catch (e) {
        if (!current.signal.aborted) setError(String(e))
      } finally {
        if (!current.signal.aborted) timer = setTimeout(poll, open ? 3000 : 10000)
      }
    }
    void poll()
    document.addEventListener("visibilitychange", poll)
    return () => {
      clearTimeout(timer)
      abort?.abort()
      document.removeEventListener("visibilitychange", poll)
    }
  }, [open, tail, revision])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 8000)
    return () => clearTimeout(timer)
  }, [notice])
  return { rows, loaded, error, notice, away, clear: () => setAway([]) }
}

function State({ status }: { status: string }) {
  const text = stateName(status)
  return (
    <span
      title={text}
      className="rc-state"
      data-tone={active(status) ? "live" : failed(status) ? "bad" : done(status) ? "done" : "wait"}
    >
      {active(status) ? <i /> : failed(status) ? <CircleAlert /> : done(status) ? <Check /> : <CircleAlert />}
      <span>{text}</span>
    </span>
  )
}

function Mark({ row }: { row: Run }) {
  return (
    <span className="rc-mark">
      {row.kind === "terminal" ? (
        <SquareTerminal />
      ) : row.kind === "process" ? (
        <Server />
      ) : (
        <AgentIcon
          agent={
            row.provider === "agy" ||
            row.provider === "cursor" ||
            row.provider === "opencode" ||
            row.provider === "pi"
              ? row.provider
              : "codex"
          }
          size={18}
        />
      )}
    </span>
  )
}

function Pulse({ row, now }: { row: Run; now: number }) {
  const times = new Set(row.pulse)
  if (!times.size) return null
  return (
    <span className="rc-pulse" title={t("最近一分钟的对话更新")}>
      {Array.from({ length: 20 }, (_, i) => {
        const end = now - i * 3
        const n = [end, end - 1, end - 2].filter((x) => times.has(x)).length
        return <i key={end} style={{ height: 3 + n * 4, opacity: n ? 1 : 0.2 }} />
      })}
    </span>
  )
}

function Branches({ row }: { row: Run }) {
  return (
    <div className="rc-branches">
      {row.children?.map((c) => (
        <div key={c.id} title={c.id}>
          <span>
            {c.path || c.id} {c.model}
          </span>
          <State status={c.status} />
        </div>
      ))}
      {row.steps?.map((s) => (
        <div key={s.id}>
          <span>{stepName(s)}</span>
          {s.duration != null && <small>{s.duration} ms</small>}
          <State status={s.status} />
        </div>
      ))}
      {row.ports?.map((p) => (
        <div key={p}>TCP · {p}</div>
      ))}
      {!row.children?.length && !row.steps?.length && !row.ports?.length && <small>{t("暂无子活动")}</small>}
    </div>
  )
}

function runTone(status: string): StatusTone {
  if (failed(status)) return "error"
  if (active(status)) return "accent"
  if (status === "completed" || status === "succeeded") return "success"
  return done(status) ? "neutral" : "warning"
}

function Inspector({ row, go, now, back, onUntrack }: {
  row: Run
  go: Navigate
  now: number
  back: () => void
  onUntrack: () => void
}) {
  const [tab, setTab] = useState(row.has_log && row.kind !== "agent" ? "log" : "overview")
  const [problem, setProblem] = useState("")
  const [removing, setRemoving] = useState(false)
  async function untrack() {
    setRemoving(true)
    setProblem("")
    try {
      await request(`/api/sessions/${encodeURIComponent(row.session)}/background/${encodeURIComponent(row.id)}`, {
        method: "DELETE",
      })
      onUntrack()
    } catch (error) {
      setProblem(String(error))
      setRemoving(false)
    }
  }
  const status = waiting(row) ? "waiting" : row.status
  const [add, del] = totals(row)
  const steps = (row.steps?.length || 0) + (row.children?.length || 0)
  const tabs = [
    { id: "overview", label: t("概览") },
    ...(row.has_log ? [{ id: "log", label: t("日志") }] : []),
    ...(row.kind === "agent" ? [{ id: "steps", label: t("执行步骤") + " " + steps }] : []),
    ...(row.files?.length ? [{ id: "files", label: t("文件变更") + " " + row.files.length }] : []),
  ]
  const selectedTab = tabs.some((item) => item.id === tab) ? tab : "overview"
  const files = (limit?: number) =>
    row.files?.slice(0, limit).map((f) => (
      <button
        className="rc-file"
        type="button"
        key={f.path}
        title={f.path}
        onClick={() => go({ route: "/files", file: { path: f.path, cwd: row.cwd, sessionId: row.session } })}
      >
        <span>{f.path}</span>
        <small>
          +{f.additions} −{f.deletions}
        </small>
      </button>
    ))
  const actions = (
    <>
      {row.session && (
        <Button
          size="xs"
          onClick={() =>
            go({
              route: "/sessions",
              conversation: { scope: { kind: "all" }, selected: row.session, pane: "detail" },
            })
          }
        >
          {waiting(row) ? t("前往处理") : t("打开对话")}
          <ArrowUpRight />
        </Button>
      )}
      {row.can_untrack && (
        <Button size="xs" variant="outline" disabled={removing} title={t("保留进程，仅取消跟踪")} onClick={untrack}>
          {t("取消跟踪")}
        </Button>
      )}
      {row.task && (
        <Button size="xs" variant="outline" onClick={() => go({ route: `/tasks/${row.task}` })}>
          {t("任务")}
        </Button>
      )}
      {row.kind === "terminal" && !row.attached && (
        <Button
          size="xs"
          variant="outline"
          onClick={() => go({ route: "/terminals", terminal: { id: row.id } })}
        >
          {t("打开终端")}
        </Button>
      )}
      {row.ports?.map((port) => {
        const url = `http://localhost:${port}`
        return row.session ? (
          <Button
            key={port}
            size="xs"
            variant="outline"
            title={url}
            onClick={() =>
              void request(`/api/sessions/${encodeURIComponent(row.session)}/open-link`, {
                method: "POST",
                body: JSON.stringify({ url }),
              }).catch((e) => setProblem(String(e)))
            }
          >
            localhost:{port} <ArrowUpRight />
          </Button>
        ) : (
          <a key={port} href={url} target="_blank" rel="noreferrer">
            {url} ↗
          </a>
        )
      })}
    </>
  )
  return (
    <aside className="rc-inspector">
      <div className="ui-workspace-back">
        <Button variant="ghost" size="sm" onClick={back}>
          <ArrowLeft />
          {t("返回列表")}
        </Button>
      </div>
      <DetailHeader
        title={row.title}
        icon={<Mark row={row} />}
        status={<StatusBadge tone={runTone(status)}>{stateName(status)}</StatusBadge>}
        metadata={
          <>
            {row.session_name && <span>{row.session_name}</span>}
            {row.cwd && (
              <span className="rc-dir" title={row.cwd}>
                <Folder />
                {row.cwd}
              </span>
            )}
            {row.started > 0 && <time>{new Date(row.started * 1000).toLocaleString()}</time>}
            {!!row.pid && <span>PID {row.pid}</span>}
            {row.exit_code != null && <span>{t("退出码 {0}", row.exit_code)}</span>}
            <Pulse row={row} now={now} />
          </>
        }
        actions={actions}
      >
        {Array.from(new Set(row.attention)).map((title) => (
          <p key={title} className="rc-alert">
            <CircleAlert />
            {title || t("等待你的确认")}
          </p>
        ))}
        {failed(status) && (
          <p className="rc-alert" data-error="true">
            <CircleAlert />
            {row.steps?.find((step) => failed(step.status))?.label || row.title} · {t("失败")}
            {row.has_log && (
              <Button size="xs" variant="outline" onClick={() => setTab("log")}>
                {t("查看日志")}
              </Button>
            )}
          </p>
        )}
        {problem && <p role="alert">{problem}</p>}
      </DetailHeader>
      <DetailTabs
        prefix="run"
        label={t("运行详情")}
        items={tabs}
        value={selectedTab}
        onChange={setTab}
        panelClassName="rc-panel"
      >
        {(id) =>
          id === "log" ? (
            <RunLog row={row} />
          ) : id !== selectedTab ? null : id === "files" ? (
            <>
              {!!row.files?.length && (
                <section>
                  <h3>
                    {t("文件变更")} · {row.files.length}　+{add} −{del}
                  </h3>
                  {files()}
                </section>
              )}
            </>
          ) : id === "steps" ? (
            <Branches row={row} />
          ) : (
            <>
              <dl className="rc-metrics">
                <div>
                  <dt>{t("耗时")}</dt>
                  <dd>{elapsed(row, now) || "—"}</dd>
                </div>
                <div>
                  <dt>{t("运行命令")}</dt>
                  <dd>{row.commands}</dd>
                </div>
                <div>
                  <dt>{t("失败")}</dt>
                  <dd data-error={!!row.failures}>{row.failures}</dd>
                </div>
                <div>
                  <dt>{t("文件变更")}</dt>
                  <dd>{row.files?.length || 0}</dd>
                </div>
              </dl>
              {steps > 0 && (
                <section>
                  <h3>{t("最近活动")}</h3>
                  <Branches row={{ ...row, steps: row.steps?.slice(-5), children: row.children?.slice(-3) }} />
                </section>
              )}
              {!!row.files?.length && (
                <section>
                  <h3>
                    {t("文件变更")} · +{add} −{del}
                  </h3>
                  {files(3)}
                </section>
              )}
              {!steps && !row.files?.length && <p className="rc-empty">{t("暂无子活动")}</p>}
            </>
          )
        }
      </DetailTabs>
    </aside>
  )
}

function Comparison({ rows, now, select }: { rows: Run[]; now: number; select: (row: Run) => void }) {
  const fields: [string, (r: Run) => string | number][] = [
    [t("状态"), (r) => stateName(waiting(r) ? "waiting" : r.status)],
    [t("耗时"), (r) => elapsed(r, now) || "—"],
    [t("运行命令"), (r) => r.commands],
    [t("失败"), (r) => r.failures],
    [t("文件变更"), (r) => r.files?.length || 0],
    [
      t("变更行数"),
      (r) => {
        const [add, del] = totals(r)
        return `+${add} −${del}`
      },
    ],
    [t("目录"), (r) => r.cwd],
  ]
  return (
    <div className="rc-compare">
      {rows.length < 2 ? (
        <p className="rc-empty">{t("请选择 2 至 6 项进行对比")}</p>
      ) : (
        <table aria-label={t("并行对比")}>
          <thead>
            <tr>
              <th>{t("并行对比")}</th>
              {rows.map((r) => (
                <th key={keyOf(r)} scope="col">
                  <button type="button" onClick={() => select(r)}>
                    {r.title} ↗
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {fields.map(([label, render]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                {rows.map((r) => (
                  <td key={keyOf(r)}>{render(r)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

function background(row: Run) {
  return row.kind === "process" || (row.kind === "terminal" && !!row.session)
}

function category(row: Run) {
  return waiting(row) ? 0 : failed(row.status) ? 1 : active(row.status) ? 2 : done(row.status) ? 3 : 4
}

export function RunCenter({ navigate, target, side }: { side?: "left" | "right" | "bottom" | "top"; navigate: Navigate; target: HTMLElement | null }) {
  const open = !!target
  const [filter, setFilter] = useState(0)
  const [view, setView] = useState(0)
  const [search, setSearch] = useState("")
  const [selected, setSelected] = useState("")
  const [reading, setReading] = useState(false)
  const [compare, setCompare] = useState<string[] | null>(null)
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
  const [tail, setTail] = useState("")
  const [revision, refresh] = useState(0)
  const { rows, loaded, error, notice, away, clear } = useRuns(open, tail, revision)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000)
    return () => clearInterval(timer)
  }, [open])
  const [pending, errors, running, ended] = [0, 1, 2, 3].map((i) => rows.filter((r) => category(r) === i))
  const digest = rows.filter((r) => away.includes(keyOf(r)))
  const groups = [
    { label: t("全部"), items: rows },
    { label: t("待处理"), items: pending },
    { label: t("失败"), items: errors },
    { label: t("运行中"), items: running },
    { label: t("后台任务"), items: rows.filter(background) },
    { label: t("服务"), items: rows.filter((r) => r.ports?.length) },
    { label: t("已结束"), items: ended },
    { label: t("离开期间"), items: digest },
  ]
  const awayFilter = groups.length - 1
  const visible = groups[filter].items.filter((r) =>
    [r.title, r.session_name, r.cwd, r.provider, r.pid, r.session, ...(r.ports || [])]
      .join(" ")
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  )
  const chosen = visible.find((r) => keyOf(r) === selected) || visible[0]
  const chosenKey = chosen ? keyOf(chosen) : ""
  useEffect(() => {
    if (open && chosenKey && !selected) setSelected(chosenKey)
  }, [open, chosenKey, selected])
  const logQuery =
    chosen?.has_log && view !== 3
      ? new URLSearchParams({ [chosen.kind]: chosen.kind === "agent" ? chosen.session : chosen.id }).toString()
      : ""
  useEffect(() => setTail(logQuery), [logQuery])
  const go = (snapshot: PageSnapshot) => {
    setReading(false)
    navigate({ ...snapshot, environment: "local" })
  }
  const title = t("运行中心")
  const failures = rows.filter((row) => failed(row.status)).length
  const dockLabel = loaded
    ? [title, t("{0} 个运行中", running.length), t("待处理") + " " + pending.length, t("失败") + " " + failures].join(" · ")
    : title
  const choose = (r: Run) => {
    setSelected(keyOf(r))
    requestAnimationFrame(() => {
      const detail = panel.current?.querySelector<HTMLElement>(".ui-workspace-detail")
      if (detail) detail.scrollTop = 0
      detail?.querySelector<HTMLButtonElement>(".ui-workspace-back button")?.focus({ preventScroll: true })
    })
    setReading(true)
    if (view > 1) setView(0)
  }
  const back = () => {
    setReading(false)
    requestAnimationFrame(() =>
      panel.current?.querySelector<HTMLButtonElement>(".rc-row[aria-pressed=true]")?.focus(),
    )
  }
  const compareRows =
    compare === null
      ? visible.filter((r) => r.kind === "agent").slice(0, 6)
      : visible.filter((r) => compare.includes(keyOf(r)))
  const keys = compareRows.map(keyOf)
  const modes = [List, GitBranch, Network, Columns3]
  const modeNames = [t("列表"), t("执行树"), t("关系图"), t("并行对比")]
  const headings = [
    { label: t("待处理"), group: 0 },
    { label: t("失败"), group: 1 },
    { label: t("运行中"), group: 2, isBackground: false },
    { label: t("后台任务"), group: 2, isBackground: true },
    { label: t("已结束"), group: 3 },
    { label: t("状态未知"), group: 4 },
  ]
  const header = (
    <ResourceListHeader id="runsHeading" title={title} className="rc-page-header">
      <div className="rc-modes">
        {modes.map((Icon, i) => (
          <button
            type="button"
            key={modeNames[i]}
            title={modeNames[i]}
            aria-label={modeNames[i]}
            aria-pressed={view === i}
            onClick={() => {
              setReading(false)
              setView(i)
            }}
          >
            <Icon aria-hidden="true" />
            <span>{modeNames[i]}</span>
          </button>
        ))}
      </div>
    </ResourceListHeader>
  )
  const list = (
    <div className="rc-items" data-view={view}>
      {view === 3 && <Comparison rows={compareRows} now={now} select={choose} />}
      {!loaded && !error && <LoadingState className="rc-empty">{t("加载中…")}</LoadingState>}
      {loaded && !visible.length && <p className="rc-empty">{t("暂无匹配的运行记录")}</p>}
      {headings.map(({ label: heading, group, isBackground }) => {
        const items = visible.filter(
          (r) => category(r) === group && (isBackground === undefined || background(r) === isBackground),
        )
        if (!items.length) return null
        return (
          <section key={heading}>
            <h3 data-group={group}>
              {heading}
              <span>{items.length}</span>
            </h3>
            {items.map((r) => {
              const key = keyOf(r)
              const current = key === keyOf(chosen)
              const count = (r.steps?.length || 0) + (r.children?.length || 0) + (r.ports?.length || 0)
              return (
                <div className="rc-entry" key={key} data-current={current}>
                  {view === 3 && (
                    <input
                      type="checkbox"
                      checked={keys.includes(key)}
                      disabled={!keys.includes(key) && keys.length >= 6}
                      aria-label={t("对比 {0}", r.title)}
                      onChange={(event) =>
                        setCompare(event.target.checked ? [...keys, key] : keys.filter((k) => k !== key))
                      }
                    />
                  )}
                  {view === 2 && (
                    <div className="rc-origin">
                      {r.kind === "agent"
                        ? r.cwd || labels()[r.kind]
                        : rows.find((x) => x.kind === "agent" && x.session === r.session)?.title ||
                          r.cwd ||
                          labels()[r.kind]}
                    </div>
                  )}
                  <ResourceListItem
                    className="rc-row"
                    title={r.title}
                    selected={current && view !== 3}
                    onSelect={() => choose(r)}
                    icon={<Mark row={r} />}
                    description={
                      r.attention?.[0] ||
                      [
                        r.session_name || r.provider || labels()[r.kind],
                        r.ports?.length
                          ? r.ports.map((p) => "localhost:" + p).join(" ")
                          : r.cwd?.split(/[\\/]/).filter(Boolean).at(-1),
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    }
                    trailing={
                      <>
                        <time>{elapsed(r, now)}</time>
                        <State status={waiting(r) ? "waiting" : r.status} />
                      </>
                    }
                  />
                  {view === 1 && count > 0 && (
                    <details open={current}>
                      <summary>
                        {t("子活动")} · {count}
                      </summary>
                      <Branches row={r} />
                    </details>
                  )}
                  {view === 2 && <Branches row={r} />}
                </div>
              )
            })}
          </section>
        )
      })}
    </div>
  )
  const detail = view < 2 && chosen ? (
    <Inspector
      key={keyOf(chosen)}
      row={chosen}
      go={go}
      now={now}
      back={back}
      onUntrack={() => {
        refresh((n) => n + 1)
        setReading(false)
      }}
    />
  ) : null
  return (
    <>
      <TooltipProvider delayDuration={450}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className="window-utility-button rc-dock"
              aria-label={dockLabel}
              data-view="runs"
              data-status={failures ? "failed" : pending.length ? "waiting" : undefined}
              aria-current={open ? "page" : undefined}
              onClick={() => go({ route: "/runs" })}
            >
              <Activity aria-hidden="true" />
              {running.length > 0 && <span aria-hidden="true">{running.length > 99 ? "99+" : running.length}</span>}
            </button>
          </TooltipTrigger>
          <TooltipContent side={side} className="window-header-tooltip">{dockLabel}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      {!open &&
        notice &&
        createPortal(
          <div role="status" className="rc-toast shadcn-scope">
            <button
              type="button"
              onClick={() => {
                setSearch("")
                setFilter(0)
                setView(0)
                setSelected(notice.key)
                setReading(true)
                navigate({ route: "/runs", environment: "local" })
              }}
            >
              {notice.text} ↗
            </button>
          </div>,
          document.body,
        )}
      {target &&
        createPortal(
          <div className="rc-center" ref={panel}>
            <WorkspaceLayout header={header} list={list} detail={detail} showDetail={reading}>
              <ResourceFilters>
                <SearchField
                  label={t("搜索运行记录")}
                  value={search}
                  onChange={(value) => {
                    setReading(false)
                    setSelected("")
                    setSearch(value)
                  }}
                />
                <FilterGroup
                  label={title}
                  value={filter}
                  onChange={(value) => {
                    setReading(false)
                    setSelected("")
                    setFilter(value)
                  }}
                  options={groups
                    .map(({ label, items }, value) => ({ label, value, count: items.length }))
                    .filter((o) => o.value !== awayFilter || o.count || filter === awayFilter)}
                />
                {filter === awayFilter && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      clear()
                      setFilter(0)
                    }}
                  >
                    {t("标为已读")}
                  </Button>
                )}
              </ResourceFilters>
              {notice && <div role="status">{notice.text}</div>}
              {error && <div role="alert">{error}</div>}
            </WorkspaceLayout>
          </div>,
          target,
        )}
    </>
  )
}
