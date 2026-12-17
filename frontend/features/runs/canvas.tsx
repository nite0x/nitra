import {ProjectIcon} from "@/shared/ui/resource-icons"
import { Fragment, type RefObject, memo, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  Activity, Check, ChevronLeft, ChevronRight, CircleAlert, Clock, Cloud, Crosshair, Folder,
  GitBranch, LockKeyhole, Maximize, MessageSquare, MessageSquareMore, Minus, Monitor,
  PanelRight, Pin, Plus, Server, Square, Waypoints,
} from "lucide-react"
import { redactExecution } from "@/entities/conversations/execution"
import { uiText as t } from "@/shared/i18n"
import { IconButton } from "@/shared/ui/actions/button"
import { Button } from "@/shared/ui/primitives/button"
import { type Controls, RunTime } from "./common"
import {
  activity, active, agentName, done, envName, failed, keyOf, phase, phaseName, projectName, pending, projectKey,
  type Run, stateName, stepCountLabel,
} from "./model"
import { groupProjects, layoutCanvas, nextRun, zoomLevel } from "./canvas-layout"
import "./canvas.css"

type Scene = ReturnType<typeof layoutCanvas>
type Leaf = Scene["hubs"][number]["leaves"][number]
export type CanvasView = {
  filterKey?: string
  selected: string
  open: boolean
  scale: number
  folded: Set<string>
  x: number
  y: number
}
type CanvasProps = {
  view: RefObject<CanvasView | null>
  rows: Run[]
  selected: string
  pins?: string[]
  filterKey?: string
  onSelect: (row: Run) => void
  controls: Controls
}

const glyph = {
  running: Activity, approval: LockKeyhole, question: MessageSquareMore,
  failed: CircleAlert, review: Check, ended: Clock, unknown: Clock,
}

function link(x: number, y: number, endX: number, endY: number) {
  const mid = (x + endX) / 2
  return `M${x} ${y}C${mid} ${y} ${mid} ${endY} ${endX} ${endY}`
}

function Wires({ scene, current }: { scene: Scene; current: string }) {
  const { project, run, tip } = scene
  return (
    <svg className="rc-map-wires" aria-hidden="true" fill="none">
      {scene.hubs.map((hub) => hub.leaves.map(({ row, y, tips }) => (
        <g key={keyOf(row)} data-phase={phase(row)} data-selected={keyOf(row) === current}>
          <path d={link(project.left + project.width - 1, hub.y, run.left + 20, y)} />
          {tips.map((item) => (
            <path key={item.key} d={link(run.left + run.width, y, tip.left, item.y)}
              strokeDasharray={item.type === "request" ? "3 4" : undefined} />
          ))}
        </g>
      )))}
    </svg>
  )
}

function tipInfo(row: Run, tip: Leaf["tips"][number]) {
  if (tip.type === "port") return { Icon: Server, tone: "review", text: t("预览端口 {0}", tip.port) }
  if (tip.type === "child") {
    const { status, path, id, model } = tip.child
    const tone = failed(status) ? "failed" : active(status) ? "running" : done(status) ? "ended" : "unknown"
    return {
      Icon: status === "completed" || status === "succeeded" ? Check : glyph[tone], tone, text: redactExecution(path || id),
      hint: redactExecution([path, id, model, stateName(status)].filter(Boolean).join(" · ")),
    }
  }
  const tone = phase(row)
  return { Icon: glyph[tone], tone, text: activity(row) }
}

const NodeLabel = memo(function NodeLabel({ row, pinned }: { row: Run; pinned: boolean }) {
  const Icon = glyph[phase(row)]
  const Environment = row.environment === "local" && !row.cloud_environment && row.provider !== "codex-cloud" ? Monitor : Cloud
  return (
    <>
      <span className="rc-map-port"><Icon /></span>
      <span className="rc-map-label">
        <b className="rc-map-text">{redactExecution(row.title)}</b>
        <small><strong>{phaseName(row)}</strong><RunTime row={row} />
          <i /><Environment /><span className="rc-map-text">{envName(row)}</span>
          <i /><span className="rc-map-text">{agentName(row)}</span>
          {pinned && <Pin aria-label={t("已固定")} />}
        </small>
      </span>
    </>
  )
})

function Branch({ leaf, scene, selected, pinned, choose, controls }: {
  leaf: Leaf
  scene: Scene
  selected: boolean
  pinned: boolean
  choose: (row: Run) => void
  controls: Controls
}) {
  const { row, y, tips } = leaf
  const state = phase(row)
  return (
    <>
      <button type="button" className="rc-map-node" data-key={keyOf(row)}
        style={{ ...scene.run, top: y }} data-phase={state} data-linked={!!tips.length}
        aria-pressed={selected} onClick={() => choose(row)}
        onDoubleClick={() => { if (row.session) controls.conversation(row) }}
        title={[redactExecution(row.title), activity(row), envName(row), agentName(row)].filter(Boolean).join(" · ")}>
        <NodeLabel row={row} pinned={pinned} />
      </button>
      {tips.map((item) => {
        const { Icon: TipIcon, tone, text, hint } = tipInfo(row, item)
        return (
          <button key={item.key} type="button" className="rc-map-tip" style={{ ...scene.tip, top: item.y }}
            data-phase={tone} data-request={item.type === "request"} title={hint || text}
            onClick={() => {
              if (item.type === "port") {
                controls.preview(row, item.port)
                return
              }
              choose(row)
              controls.select(row, item.type === "child" ? "topology" : "handle")
            }}>
            <TipIcon /><span className="rc-map-text">{text}</span><ChevronRight />
          </button>
        )
      })}
    </>
  )
}

function Inspector({ row, controls, close, walk }: {
  row: Run
  controls: Controls
  close: () => void
  walk: (direction: number) => void
}) {
  const status = phase(row)
  const Icon = glyph[status]
  return (
    <aside className="rc-map-inspector" data-phase={status} aria-label={t("当前任务")}>
      <div className="rc-map-heading">
        <b>{t("当前任务")}</b>
        <IconButton label={t("上一项")} size="icon-sm" onClick={() => walk(-1)}><ChevronLeft /></IconButton>
        <IconButton label={t("下一项")} size="icon-sm" onClick={() => walk(1)}><ChevronRight /></IconButton>
        <IconButton label={t("收起操作面板")} size="icon-sm" onClick={close}><PanelRight /></IconButton>
      </div>
      <div className="rc-map-reading" key={keyOf(row)}>
        <div className="rc-map-meta">
          <strong><Icon />{phaseName(row)}</strong>
          {[envName(row), agentName(row), projectName(row)].filter(Boolean).join("　/　")}
        </div>
        <h2>{redactExecution(row.title)}</h2>
        <div className="rc-map-meta">
          {row.branch && <><GitBranch />{redactExecution(row.branch)}</>}
          {row.ports?.map((port) => (
            <Button type="button" key={port} variant="secondary" size="xs"
              onClick={() => controls.preview(row, port)}><Server />{port}</Button>
          ))}
          <RunTime row={row} />
        </div>
        <div className="rc-map-action" data-pending={pending(row)}>
          {status === "review" ? stepCountLabel(row) && <strong>{stepCountLabel(row)}</strong> :
            <strong><Icon />{activity(row)}</strong>}
          <div className="rc-map-buttons">
            {row.can_stop && !row.read_only && row.status !== "stopping" && row.status !== "unknown" && <Button type="button" variant="outline" size="sm"
              onClick={() => controls.select(row, "stop")}><Square />{t("停止本轮")}</Button>}
            {row.has_log && <Button type="button" variant="outline" size="sm"
              onClick={() => controls.select(row, "log")}>{t("查看日志")}</Button>}
            {pending(row) && !row.read_only && (row.request_id || row.can_retry) && <Button type="button" size="sm"
              onClick={() => controls.select(row, status === "failed" ? "retry" : "handle")}>
              {status === "failed" ? t("重试") : status === "question" ? t("回答") : t("授权选项")}
            </Button>}
            {status === "review" && <Button type="button" size="sm" onClick={() => controls.select(row, "review")}>
              {row.read_only ? t("查看结果") : t("验收")}
            </Button>}
            <Button type="button" size="sm" variant={status === "review" || pending(row) ? "outline" : "default"}
              onClick={() => controls.select(row, row.session && row.kind === "agent" ? "conversation" : "overview")}>
              <MessageSquare />{row.session && row.kind === "agent" ? t("打开对话") : t("执行记录")}
            </Button>
          </div>
        </div>
        {!!row.files?.length && <Button type="button" variant="link" size="xs"
          onClick={() => controls.select(row, "files")}>{t("文件变更")} · {row.files.length}</Button>}
        {!!row.children?.length && <Button type="button" variant="link" size="xs"
          onClick={() => controls.select(row, "topology")}><Waypoints />{t("查看子任务记录")} · {row.children.length}</Button>}
      </div>
    </aside>
  )
}

export function Canvas({ rows, selected, pins = [], filterKey, onSelect, controls, view }: CanvasProps) {
  const [saved] = useState(() => view.current?.filterKey === filterKey ? view.current : null)
  const [open, setOpen] = useState(saved?.open ?? true)
  const [scale, setScale] = useState(saved?.scale ?? 1)
  const [folded, setFolded] = useState<Set<string>>(() => saved?.folded ?? new Set())
  const [viewport, setViewport] = useState({ width: 0, height: 0 })
  const space = useRef<HTMLDivElement>(null)
  const pan = useRef<{ x: number; y: number; id: number } | null>(null)
  const restore = useRef(saved?.selected === selected ? saved : null)
  const follow = useRef(!restore.current)
  const projects = useMemo(() => groupProjects(rows), [rows])
  const ordered = useMemo(() => projects.flatMap(p => p.runs), [projects])
  const scene = useMemo(() => layoutCanvas(projects, folded, viewport, scale), [projects, folded, viewport, scale])
  const chosen = rows.find((r) => keyOf(r) === selected) || rows.find(pending) || rows[0]
  const key = chosen ? keyOf(chosen) : ""
  const current = open ? key : ""
  const project = chosen && projectKey(chosen)

  useLayoutEffect(() => {
    const el = space.current
    if (!el) return
    const resize = () => {
      const width = el.clientWidth
      const height = el.clientHeight
      setViewport(old => old.width === width && old.height === height ? old : { width, height })
    }
    const wheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.deltaY) return
      event.preventDefault()
      follow.current = true
      setScale(level => zoomLevel(level - Math.sign(event.deltaY) * 0.15))
    }
    const observer = new ResizeObserver(resize)
    resize()
    observer.observe(el)
    el.addEventListener("wheel", wheel, { passive: false })
    return () => {
      observer.disconnect()
      el.removeEventListener("wheel", wheel)
    }
  }, [])

  // Reset folds only on an explicit filter change, not on every incoming frame.
  const previousFilter = useRef(filterKey)
  useLayoutEffect(() => {
    if (previousFilter.current !== filterKey) {
      previousFilter.current = filterKey
      follow.current = true
      setFolded(new Set())
    }
  }, [filterKey])

  // Only follow geometry changes to this node. Stream updates elsewhere
  // should not force a layout read or undo a user's manual pan.
  const target = scene.hubs.find(hub => hub.id === project)?.leaves.find(leaf => keyOf(leaf.row) === current)
  const centerY = target && target.y * scale - viewport.height / 2
  const centerX = (scene.run.left + scene.run.width / 2) * scale - viewport.width / 2
  const locate = useCallback((focus = false) => {
    const el = space.current
    if (!el || centerY === undefined) return
    el.scrollTo(centerX, centerY)
    if (focus) el.querySelector<HTMLButtonElement>(".rc-map-node[aria-pressed=true]")?.focus({ preventScroll: true })
  }, [centerX, centerY])

  // The RunCenter outlives a change of view or pane placement. Keep only
  // geometry there, never a retained tree of run or transcript objects.
  useLayoutEffect(() => {
    const el = space.current
    if (!el || !viewport.width || !viewport.height) return
    if (restore.current) {
      el.scrollTo(restore.current.x, restore.current.y)
      restore.current = null
    }
    view.current = {open, scale, folded, filterKey, selected:key, x:el.scrollLeft, y:el.scrollTop}
  }, [view, open, scale, folded, filterKey, key, viewport])

  const focusNext = useRef(false)
  useLayoutEffect(() => {
    if (follow.current && current) locate(focusNext.current)
    focusNext.current = false
  }, [current, locate])

  function choose(row: Run, focus = false) {
    follow.current = true
    focusNext.current = focus
    setOpen(true)
    setFolded(old => {
      const group = projectKey(row)
      if (!old.has(group)) return old
      const next = new Set(old)
      next.delete(group)
      return next
    })
    if (current === keyOf(row)) {
      locate(focus)
      focusNext.current = false
    }
    onSelect(row)
  }

  function walk(direction: number, actionable = false, focus = false) {
    const row = nextRun(ordered, key, direction, actionable)
    if (row) choose(row, focus)
  }

  const navigate = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
    if (!["ArrowDown", "ArrowUp", "j"].includes(event.key)) return
    const target = event.target
    if (!(target instanceof Element) || target.closest("input, textarea, select, [contenteditable]")) return
    if (!space.current?.getClientRects().length) return
    if (target !== document.body && !target.closest(".rc-center")) return
    if (document.querySelector('dialog[open], [role="dialog"], [role="menu"], :popover-open')) return
    event.preventDefault()
    walk(event.key === "ArrowUp" ? -1 : 1, event.shiftKey || event.key === "j", true)
  })
  useEffect(() => {
    document.addEventListener("keydown", navigate)
    return () => document.removeEventListener("keydown", navigate)
  }, [])

  function toggle(id?: string) {
    const next = new Set(folded)
    if (!id) {
      next.clear()
      if (!folded.size) for (const p of projects) next.add(p.id)
    } else if (!next.delete(id)) next.add(id)
    if (project && next.has(project)) setOpen(false)
    setFolded(next)
  }

  function zoom(value: number) {
    follow.current = true
    setScale(zoomLevel(value))
    if (scale === value) locate()
  }

  function fit() {
    const natural = layoutCanvas(projects, folded, viewport, 1)
    follow.current = false
    setScale(zoomLevel(Math.floor(100 * Math.min(viewport.width / natural.width, viewport.height / natural.height)) / 100))
    space.current?.scrollTo(0, 0)
  }

  return (
    <div className="rc-canvas">
      <div className="rc-map-scene">
        {!open && chosen && <IconButton className="rc-map-reopen" label={t("展开操作面板")}
          size="icon-sm" variant="outline" onClick={() => choose(chosen, true)}><PanelRight /></IconButton>}
        <div className="rc-map-space" ref={space}
          onScroll={e => {
            if (!view.current) return
            view.current.x = e.currentTarget.scrollLeft
            view.current.y = e.currentTarget.scrollTop
          }}
          onPointerDown={(e) => {
            if (!e.isPrimary || e.button !== 0) return
            if (e.pointerType === "touch") {
              follow.current = false
              return
            }
            if ((e.target as Element).closest("button")) return
            const el = e.currentTarget
            pan.current = { id: e.pointerId, x: el.scrollLeft + e.clientX, y: el.scrollTop + e.clientY }
            el.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            const start = pan.current
            if (!start || start.id !== e.pointerId) return
            follow.current = false
            e.currentTarget.scrollTo(start.x - e.clientX, start.y - e.clientY)
          }}
          onLostPointerCapture={() => { pan.current = null }}
          onWheel={(e) => { if (!e.ctrlKey && !e.metaKey) follow.current = false }}
        >
          {!chosen ? <p className="rc-empty">{t("暂无匹配的运行记录")}</p> :
          <div className="rc-map-plane" style={{ width: scene.width * scale, height: scene.height * scale }}>
            <div className="rc-map-scale"
              style={{ width: scene.width, height: scene.height, transform: `scale(${scale})` }}>
              <Wires scene={scene} current={current} />
              {scene.hubs.map((hub) => {
                const waiting = hub.runs.filter(pending).length
                const label = projectName(hub.runs[0])
                const count = [t("{0} 项", hub.runs.length), waiting ? t("{0} 待处理", waiting) : ""].filter(Boolean).join("　")
                return (
                  <Fragment key={hub.id}>
                    <button type="button" className="rc-map-hub" style={{ ...scene.project, top: hub.y }}
                      data-active={open && project === hub.id} aria-expanded={!hub.collapsed}
                      onClick={() => toggle(hub.id)}
                      title={[label, envName(hub.runs[0]), count].join(" · ")}>
                      <span>{hub.runs[0].project_id?<ProjectIcon identity={"project:"+hub.runs[0].project_id} name={label} environment={hub.runs[0].environment} size={20}/>:<Folder />}</span><b className="rc-map-text">{label}</b>
                      <small className="rc-map-text">{t("{0} 项", hub.runs.length)}
                        {!!waiting && <em> {t("{0} 待处理", waiting)}</em>}
                      </small>
                      <ChevronRight />
                    </button>
                    {hub.leaves.map((leaf) => (
                      <Branch key={keyOf(leaf.row)} leaf={leaf} scene={scene}
                        selected={current === keyOf(leaf.row)} pinned={pins.includes(keyOf(leaf.row))}
                        choose={choose} controls={controls} />
                    ))}
                  </Fragment>
                )
              })}
            </div>
          </div>}
        </div>
        {chosen && <div className="rc-map-tools">
          <IconButton label={t("缩小")} size="icon-xs" disabled={scale <= 0.35}
            onClick={() => zoom(scale - 0.15)}><Minus /></IconButton>
          <Button type="button" variant="ghost" size="xs" title={t("恢复 100%")}
            onClick={() => zoom(1)}>{Math.round(scale * 100)}%</Button>
          <IconButton label={t("放大")} size="icon-xs" disabled={scale >= 1.6}
            onClick={() => zoom(scale + 0.15)}><Plus /></IconButton>
          <i />
          <IconButton label={t("适应窗口")} size="icon-xs" onClick={fit}><Maximize /></IconButton>
          <IconButton label={t("定位当前任务")} size="icon-xs" onClick={() => choose(chosen, true)}><Crosshair /></IconButton>
          <i />
          <Button type="button" size="xs" variant="ghost" onClick={() => toggle()}>
            <Folder />{folded.size ? t("展开全部") : t("折叠项目")}
          </Button>
        </div>}
      </div>
      {open && chosen && <Inspector row={chosen} close={() => setOpen(false)} controls={controls} walk={walk} />}
    </div>
  )
}
