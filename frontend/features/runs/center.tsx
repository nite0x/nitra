import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import {
  Activity,
  Folder,
  Search,
  ArrowUpRight,
  Bell,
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
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/shared/ui/primitives/dialog"
import { Input } from "@/shared/ui/primitives/input"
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

function useRuns(open: boolean, tail: string) {
  const [rows, setRows] = useState<Run[]>([])
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [away, setAway] = useState<string[]>([])
  const prior = useRef<Map<string, string>>(new Map())
  const hidden = useRef<Map<string, string> | null>(null)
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
        const next = await request<Run[]>(open ? `/api/runs?ports=1&${tail}` : "/api/runs", { signal: current.signal })
        if (current.signal.aborted) return
        const alerts: string[] = []
        const digest: string[] = []
        next.sort(
          (a, b) =>
            Number(waiting(b)) - Number(waiting(a)) ||
            Number(done(a.status)) - Number(done(b.status)) ||
            b.started - a.started ||
            keyOf(a).localeCompare(keyOf(b)),
        )
        for (const row of next) {
          const key = keyOf(row)
          const old = prior.current.get(key)?.split("|")[0]
          if (
            (old && old !== row.status && (active(old) || old === "waiting") && (done(row.status) || waiting(row))) ||
            (!old && prior.current.size && waiting(row))
          )
            alerts.push(`${row.title} · ${stateName(waiting(row) ? "waiting" : row.status)}`)
          if (hidden.current && hidden.current.get(key) !== summarize(row)) digest.push(key)
        }
        if (alerts.length) setNotice(alerts.join(" · "))
        if (digest.length) setAway((prev) => Array.from(new Set([...prev, ...digest])))
        hidden.current = null
        prior.current = new Map(next.map((row) => [keyOf(row), summarize(row)]))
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
  }, [open, tail])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(""), 8000)
    return () => clearTimeout(timer)
  }, [notice])
  return { rows, error, notice, away, clear: () => setAway([]) }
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
        <AgentIcon agent={row.provider === "agy" || row.provider === "cursor" ? row.provider : "codex"} size={18} />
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

function Inspector({ row, go, now }: { row: Run; go: Navigate; now: number }) {
  const [problem, setProblem] = useState("")
  const [add, del] = totals(row)
  return (
    <aside className="rc-inspector">
      <div className="rc-heading">
        <Mark row={row} />
        <strong>{row.title}</strong>
        <State status={waiting(row) ? "waiting" : row.status} />
      </div>
      {row.cwd && (
        <p className="rc-dir" title={row.cwd}>
          <Folder />
          <span>{row.cwd}</span>
        </p>
      )}
      <div className="rc-meta">
        {row.started > 0 && <time>{new Date(row.started * 1000).toLocaleString()}</time>}
        {row.pid && <span>PID {row.pid}</span>}
        {row.exit_code != null && <span>{t("退出码 {0}", row.exit_code)}</span>}
        <Pulse row={row} now={now} />
      </div>
      {Array.from(new Set(row.attention)).map((title) => (
        <p key={title} className="rc-alert">
          {title || t("等待你的确认")}
        </p>
      ))}
      <div className="rc-actions">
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
        {row.task && (
          <Button size="xs" variant="outline" onClick={() => go({ route: `/tasks/${row.task}` })}>
            {t("任务")}
          </Button>
        )}
        {row.kind === "terminal" && !row.attached && (
          <Button size="xs" variant="outline" onClick={() => go({ route: "/terminals", terminal: { id: row.id } })}>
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
      </div>
      {problem && <p role="alert">{problem}</p>}
      {row.has_log && <RunLog row={row} />}
      {!!row.files?.length && (
        <section>
          <h3>
            {t("文件变更")} · {row.files.length}　+{add} −{del}
          </h3>
          {row.files.map((f) => (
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
          ))}
        </section>
      )}
      {row.kind === "agent" && (
        <details open>
          <summary>
            {t("执行步骤")} · {(row.steps?.length || 0) + (row.children?.length || 0)}
          </summary>
          <Branches row={row} />
        </details>
      )}
    </aside>
  )
}

export function RunCenter({ navigate }: { navigate: Navigate }) {
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState(0)
  const [view, setView] = useState(0)
  const [searchOpen, setSearchOpen] = useState(false)
  const [search, setSearch] = useState("")
  const [selected, setSelected] = useState("")
  const [compare, setCompare] = useState<string[]>([])
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
  const [tail, setTail] = useState("")
  const { rows, error, notice, away, clear } = useRuns(open, tail)
  useEffect(() => {
    if (!open) return
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000)
    return () => clearInterval(timer)
  }, [open])
  const running = rows.filter((r) => active(r.status))
  const pending = rows.filter(waiting)
  const digest = rows.filter((r) => away.includes(keyOf(r)))
  const groups = [
    rows,
    running,
    pending,
    rows.filter((r) => r.ports?.length),
    rows.filter((r) => done(r.status)),
    digest,
  ]
  const visible = groups[filter].filter((r) =>
    [r.title, r.cwd, r.provider, r.pid, r.session, ...(r.ports || [])]
      .join(" ")
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  )
  const chosen = visible.find((r) => keyOf(r) === selected) || visible[0]
  const logQuery = chosen?.has_log
    ? new URLSearchParams({ [chosen.kind]: chosen.kind === "agent" ? chosen.session : chosen.id }).toString()
    : ""
  useEffect(() => setTail(logQuery), [logQuery])
  const go = (snapshot: PageSnapshot) => {
    setOpen(false)
    navigate({ ...snapshot, environment: "local" })
  }
  const title = t("运行中心")
  const count = pending.length || running.length
  const badge = t("{0} 个运行中", running.length) + " · " + t("待处理") + " " + pending.length
  const modes = [List, GitBranch, Network, Columns3]
  const modeNames = [t("列表"), t("执行树"), t("关系图"), t("并行对比")]
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          className="window-utility-button rc-dock"
          title={`${title} · ${badge}`}
          aria-label={`${title} · ${badge}`}
        >
          {pending.length ? <Bell /> : <Activity />}
          {count > 0 && <b data-wait={!!pending.length}>{count}</b>}
        </button>
      </DialogTrigger>
      {!open &&
        notice &&
        createPortal(
          <div role="status" className="rc-toast shadcn-scope">
            <button
              type="button"
              onClick={() => {
                setFilter(0)
                setSearch("")
                setOpen(true)
              }}
            >
              {notice} ↗
            </button>
          </div>,
          document.body,
        )}
      <DialogContent
        className="rc-center shadcn-scope flex max-w-none w-[min(990px,96vw)] z-[2000] gap-0 p-0"
        aria-describedby={undefined}
      >
        <div className="rc-digest">
          {digest.length > 0 && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                if (filter === 5) {
                  clear()
                  setFilter(0)
                } else {
                  setFilter(5)
                  setSearch("")
                }
              }}
            >
              {filter === 5 ? t("标为已读") : t("离开期间有 {0} 项更新", digest.length)}
            </Button>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        {notice && <div role="status">{notice}</div>}
        <div className="rc-body" data-view={view}>
          <div className="rc-items">
            <div className="rc-tools">
              <header>
                <span className="rc-mark">
                  <Activity />
                </span>
                <div>
                  <DialogTitle>{title}</DialogTitle>
                  <small>{badge}</small>
                </div>
                <div className="rc-modes">
                  {modes.map((Icon, i) => (
                    <button
                      title={modeNames[i]}
                      aria-label={modeNames[i]}
                      key={modeNames[i]}
                      type="button"
                      aria-pressed={view === i}
                      onClick={() => setView(i)}
                    >
                      <Icon />
                    </button>
                  ))}
                  <button
                    type="button"
                    title={t("搜索运行记录")}
                    aria-label={t("搜索运行记录")}
                    aria-pressed={searchOpen}
                    onClick={() => {
                      setSearchOpen(!searchOpen)
                      setSearch("")
                    }}
                  >
                    <Search />
                  </button>
                </div>
              </header>
              <div className="rc-bar">
                <div className="rc-switch">
                  {[t("全部"), t("运行中"), t("待处理"), t("服务"), t("已结束"), t("离开期间")].map((label, i) =>
                    i !== 5 || digest.length || filter === 5 ? (
                      <button type="button" key={label} aria-pressed={filter === i} onClick={() => setFilter(i)}>
                        {label} <small>{groups[i].length}</small>
                      </button>
                    ) : null,
                  )}
                </div>
                {searchOpen && (
                  <div className="rc-query">
                    <Search />
                    <Input
                      type="search"
                      aria-label={t("搜索运行记录")}
                      placeholder={t("搜索运行记录")}
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                  </div>
                )}
              </div>
            </div>
            {!visible.length && <p className="rc-empty">{t("暂无匹配的运行记录")}</p>}
            {view === 3 && visible.length > 0 && (
              <div className="rc-compare">
                {visible
                  .filter((r) => (compare.length ? compare.includes(keyOf(r)) : r.kind === "agent"))
                  .slice(0, 6)
                  .map((r) => {
                    const [add, del] = totals(r)
                    return (
                      <button type="button" key={keyOf(r)} onClick={() => setSelected(keyOf(r))}>
                        <strong>{r.title}</strong>
                        <small>{r.cwd}</small>
                        <State status={r.status} />
                        <span>
                          {r.provider || labels()[r.kind]}　{elapsed(r, now)}
                        </span>
                        <span>
                          {t("文件变更")} {r.files?.length || 0}　+{add} −{del}
                        </span>
                        {r.files?.slice(0, 4).map((f) => (
                          <small key={f.path} title={f.path}>
                            {f.path.split(/[\\/]/).at(-1)} +{f.additions} −{f.deletions}
                          </small>
                        ))}
                        <span>
                          {t("运行命令")} {r.commands}　{t("失败")} {r.failures}
                        </span>
                      </button>
                    )
                  })}
              </div>
            )}
            {visible.map((r) => {
              const key = keyOf(r)
              const current = key === keyOf(chosen)
              const line = (
                <button
                  type="button"
                  className="rc-row"
                  title={r.title}
                  aria-pressed={current}
                  onClick={() => setSelected(key)}
                >
                  <Mark row={r} />
                  <span>
                    <strong>{view === 2 && r.kind === "agent" ? r.provider : r.title}</strong>
                    <small>
                      {r.attention?.[0] ||
                        [
                          r.provider || labels()[r.kind],
                          r.ports?.length
                            ? r.ports.map((p) => `localhost:${p}`).join(" ")
                            : r.cwd?.split(/[\\/]/).filter(Boolean).at(-1),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                    </small>
                  </span>
                  {view !== 2 && (
                    <>
                      <time>{elapsed(r, now)}</time>
                      <State status={waiting(r) ? "waiting" : r.status} />
                    </>
                  )}
                </button>
              )
              return (
                <div className="rc-entry" key={key} data-current={current}>
                  {view === 3 && (
                    <input
                      type="checkbox"
                      aria-label={t("对比 {0}", r.title)}
                      checked={compare.includes(key)}
                      disabled={!compare.includes(key) && compare.length >= 6}
                      onChange={(e) =>
                        setCompare(e.target.checked ? [...compare, key] : compare.filter((id) => id !== key))
                      }
                    />
                  )}
                  {view === 2 && (
                    <div className="rc-origin">
                      {rows.find((x) => x.kind === "agent" && x.session === r.session)?.title ||
                        r.session ||
                        r.cwd ||
                        labels()[r.kind]}
                    </div>
                  )}
                  {line}
                  {view === 1 && (
                    <details>
                      <summary>
                        {t("子活动")} · {(r.children?.length || 0) + (r.steps?.length || 0) + (r.ports?.length || 0)}
                      </summary>
                      <Branches row={r} />
                    </details>
                  )}
                  {view === 2 && <Branches row={r} />}
                </div>
              )
            })}
          </div>
          {chosen && <Inspector key={keyOf(chosen)} row={chosen} now={now} go={go} />}
        </div>
      </DialogContent>
    </Dialog>
  )
}
