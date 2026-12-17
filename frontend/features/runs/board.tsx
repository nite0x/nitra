import { type CSSProperties, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { DropdownMenu } from "radix-ui"
import {
  ArrowDown, ArrowUp, ChevronRight, Cloud, Ellipsis, ExternalLink, FileText, GitBranch, List,
  MessageSquare, Pin, Square, Workflow,
} from "lucide-react"
import { defaults, useComposerActivity } from "@/entities/conversations/composer-activity"
import { uiText as t } from "@/shared/i18n"
import { IconButton } from "@/shared/ui/actions/button"
import { RunActions } from "./actions"
import { useCardDrag } from "./board-drag"
import { batches, groupKey, layout } from "./board-model"
import { Mark, RunTime, type Controls } from "./common"
import { activity, agentName, envKey, envName, keyOf, phase, phaseName, projectName, recentSteps, stateName, stepName, totals, type Run } from "./model"
import type { Preferences } from "./preferences"
import "./board.css"

type BoardProps = {
  rows: Run[]
  selected: string
  controls: Controls
  preferences: Preferences
  update: (patch: Partial<Preferences>) => void
  move: (from: Run, to: Run) => void
  pin: (row: Run) => void
  expanded: string
  expand: (key: string) => void
}

function useDimensions() {
  const scroll = useRef<HTMLDivElement>(null)
  const [space, measure] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const node = scroll.current
    if (!node) return
    const observer = new ResizeObserver(([{contentRect: { width, height }}]) => measure({width,height}))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  // A restored reader may focus the identity before ResizeObserver measures
  // the first multi-column layout. Keep that card in view after reflow.
  const measured = useRef(false)
  useLayoutEffect(() => {
    if (!space.width || measured.current) return
    measured.current = true
    scroll.current?.querySelector(".rc-card:focus-within")?.scrollIntoView({block: "nearest"})
  }, [space.width])
  return { scroll, ...space }
}

function useInteractions({ preferences, controls, pin, move, expand, update, expanded }: BoardProps,
                         groups: ReturnType<typeof batches>, scroll: ReturnType<typeof useDimensions>["scroll"]) {
  const focusKey = useRef("")
  const locate = useCallback((row: Run) => {
    const key = groupKey(row, preferences)
    if (preferences.folded.includes(key)) update({ folded: preferences.folded.filter(item => item !== key) })
    focusKey.current = keyOf(row)
  }, [preferences, update])

  useLayoutEffect(() => {
    if (!focusKey.current || !scroll.current) return
    const target = Array.from(scroll.current.querySelectorAll<HTMLButtonElement>(".rc-row"))
      .find(button => button.dataset.key === focusKey.current)
    if (!target) return
    focusKey.current = ""
    target.focus({ preventScroll: true })
    target.closest(".rc-card")?.scrollIntoView({ block: "nearest" })
  })

  const last = useRef("")
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.repeat ||
          !scroll.current?.getClientRects().length ||
          document.querySelector('dialog[open], [role="dialog"][data-state=open], [role="menu"][data-state=open], :popover-open') ||
          (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable=true]'))) return
      if (event.key === "Escape" && expanded) {
        event.preventDefault()
        focusKey.current = expanded
        expand("")
      }
      if (event.key !== "j") return
      const items = groups.flatMap(group => group.items)
        .filter(row => ["approval", "question", "failed", "review"].includes(phase(row)))
        .sort((a, b) => Number(phase(a) === "review") - Number(phase(b) === "review"))
      if (!items.length) return
      event.preventDefault()
      const row = items[(items.findIndex(item => keyOf(item) === last.current) + 1) % items.length]
      last.current = keyOf(row)
      locate(row)
      if (phase(row) === "review") controls.select(row, "review")
      else if (expanded === last.current || (!row.request_id && phase(row) !== "failed")) controls.select(row, "overview")
      else expand(last.current)
    }
    window.addEventListener("keydown", keydown)
    return () => window.removeEventListener("keydown", keydown)
  }, [expanded, expand, locate, groups, controls, scroll])

  const reorder = (from: Run, to: Run) => {
    locate(from)
    move(from, to)
  }
  const togglePin = (row: Run) => {
    focusKey.current = keyOf(row)
    pin(row)
  }
  const drag = useCardDrag(groups, preferences.pins, reorder)
  // Streaming updates may replace a neighbor or an action target. Keep the
  // event handlers current without invalidating every memoized card.
  const current = useRef({ reorder, togglePin, expand, drag })
  useLayoutEffect(() => { current.current = { reorder, togglePin, expand, drag } })
  return current
}

export function Board(props: BoardProps) {
  const { rows, selected, preferences, controls, expanded, update } = props
  const { width, height, scroll } = useDimensions()
  const motion = useComposerActivity()
  const groups = useMemo(() => batches(rows, preferences), [rows, preferences])
  const { columns, spans, density } = layout(groups, preferences, width, height)
  const handlers = useInteractions(props, groups, scroll)
  const toggle = (key: string) => update({ folded: preferences.folded.includes(key) ?
    preferences.folded.filter(item => item !== key) : [...preferences.folded, key] })
  const pinned = new Set(preferences.pins)
  return <div className="rc-scroll" ref={scroll}>
    <div className="rc-board" data-size={density} data-motion={motion.enabled} style={{
      gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`,
      "--rc-period": `${defaults.speed / motion.speed}s`,
    } as CSSProperties}>
      {groups.map(({ key, items, folded, title }, i) =>
        <section key={key} className="rc-batch" style={{ gridColumn: `span ${spans[i]}` }}>
          {title && <h3><button type="button" aria-expanded={!folded} title={title} onClick={() => toggle(key)}>
            <ChevronRight />{key === "pinned" && <Pin />}<span className="rc-clip">{title}</span><small>{items.length}</small>
          </button></h3>}
          {!folded && <div className="rc-grid" data-group={key} style={{gridTemplateColumns: `repeat(${spans[i]},minmax(0,1fr))`}}>
            {items.map((row, n) => {
              const id = keyOf(row)
              const fixed = pinned.has(id)
              const neighbor = (item?: Run) => item && pinned.has(keyOf(item)) === fixed ? item : undefined
              return <Card row={row} key={id} pinned={fixed} selected={id === selected} expanded={id === expanded}
                controls={controls} handlers={handlers} large={density === "large"}
                previous={neighbor(items[n-1])} next={neighbor(items[n+1])} />
            })}
          </div>}
        </section>
      )}
    </div>
  </div>
}

type CardProps = {
  row: Run; controls: Controls; handlers: ReturnType<typeof useInteractions>; pinned: boolean; selected: boolean
  expanded: boolean; large: boolean; previous?: Run; next?: Run
}

function Actions({ row, controls, handlers, pinned, previous, next }: CardProps) {
  const label = t("更多操作")
  const iconStyle = "size-[24px] [@media(hover:none)]:size-[36px] transition-opacity duration-[120ms] motion-reduce:transition-none"
  return <div className="rc-card-tools">
    {row.session && <IconButton size="icon-xs" className={`${iconStyle} text-muted-foreground`} label={t("打开原对话")} onClick={() => controls.conversation(row)}>
      <MessageSquare size={14} className="size-[14px]" />
    </IconButton>}
    <IconButton size="icon-xs" className={`rc-card-pin ${iconStyle} ${pinned ? "text-primary" : "text-muted-foreground"}`} label={pinned ? t("取消固定") : t("固定到顶部")}
      aria-pressed={pinned} onClick={() => handlers.current.togglePin(row)}>
      <Pin size={14} className="size-[14px]" />
    </IconButton>
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger aria-label={label} title={label}><Ellipsis /></DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="rc-card-menu ui-menu-content shadcn-scope" align="end" collisionPadding={8} sideOffset={4} loop>
          <DropdownMenu.Item className="ui-menu-item" onSelect={() => controls.select(row,"steps")}>
            <List/>{t("执行记录")}
          </DropdownMenu.Item>
          {previous && <DropdownMenu.Item className="ui-menu-item" onSelect={() => handlers.current.reorder(row,previous)}>
            <ArrowUp/>{t("前移一位")}
          </DropdownMenu.Item>}
          {next && <DropdownMenu.Item className="ui-menu-item" onSelect={() => handlers.current.reorder(row,next)}>
            <ArrowDown/>{t("后移一位")}
          </DropdownMenu.Item>}
          {row.can_stop && <DropdownMenu.Item className="ui-menu-item rc-card-stop" onSelect={() => controls.select(row,"stop")}>
            <Square/>{t("停止本轮")}
          </DropdownMenu.Item>}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  </div>
}

function Context({ row, controls }: Pick<CardProps,"row"|"controls">) {
  const port = envKey(row) === "local" ? row.ports?.find(value => Number.isInteger(value) && value > 0 && value < 65536) : undefined
  const files = row.files?.length || 0
  const children = row.children?.length || 0
  return <div className="rc-card-context">
    {row.branch && <GitBranch />}
    <span className="rc-clip" title={row.branch}>{row.branch}</span>
    {!!port && <button type="button" className="rc-card-preview" title={t("预览服务端口 {0}",port)}
      aria-label={t("预览服务端口 {0}",port)} onClick={() => controls.preview(row,port)}>
      :{port}<ExternalLink />
    </button>}
    {!!children && <button type="button" className="rc-card-children" title={t("执行拓扑")}
      aria-label={t("{0} 个子任务",children)} onClick={() => controls.select(row,"topology")}>
      <Workflow/>{children}<span>{t("子任务")}</span>
    </button>}
    {!!files && <button type="button" title={t("文件变更")} aria-label={t("{0} 个变更文件",files)}
      onClick={() => controls.select(row,"files")}>
      <FileText/>{files}<span>{t("文件")}</span>
    </button>}
  </div>
}

function ReviewStats({row}: {row: Run}) {
  // A completed test command is not evidence that every test passed.
  const test = row.steps?.slice().reverse().find(step => step.action === "test" || step.action === "go-test")
  const result = test?.completed_at_ms && test.status ? `${stepName(test)} · ${stateName(test.status)}` : ""
  const [added,removed] = totals(row)
  return <span className="rc-clip" title={result || row.summary}>
    {result}
    {!!row.files?.length && <>{result && " · "}{t("{0} 个文件",row.files.length)}
      {!!(added || removed) && <> · +{added} <span>−{removed}</span></>}</>}
    {!result && !row.files?.length && (row.summary || t("查看结果"))}
  </span>
}

function Notes({row}: {row: Run}) {
  if (phase(row) === "review") {
    return <span className="rc-card-notes rc-card-summary">
      {row.summary && <span title={row.summary}>{row.summary}</span>}
      {row.files?.slice(0,2).map(file => <span key={file.path} title={file.path}>
        <FileText size={14}/><span className="rc-clip">{file.path}</span>
      </span>)}
    </span>
  }
  return <span className="rc-card-notes">
    {recentSteps(row).map(step => {
      const timestamp = step.completed_at_ms || step.started_at_ms
      const label = stepName(step)
      return <span key={step.id} title={label}>
        <span className="rc-clip">{label}</span>
        {!!timestamp && <time>{new Date(timestamp).toTimeString().slice(0,8)}</time>}
      </span>
    })}
  </span>
}

function Footer({ row, controls, handlers, expanded }: CardProps) {
  const state = phase(row)
  const close = () => handlers.current.expand("")
  if (state === "approval" || state === "question" || state === "failed") {
    const failed = state === "failed"
    const prompt = activity(row) || phaseName(row)
    if (expanded) return <div className="rc-card-decision">
      <RunActions key={row.request_id} row={row} controls={controls} compact close={close} />
    </div>
    return <div className="rc-card-decision rc-card-prompt">
      <span className="rc-clip" title={prompt}>{prompt}</span>
      <button type="button" onClick={() => controls.select(row, failed ? row.has_log ? "log" : "steps" : "overview")}>
        {failed ? row.has_log ? t("查看日志") : t("执行记录") : t("查看详情")}
      </button>
      {failed ? row.can_retry && <button className="rc-card-primary" type="button" onClick={() => controls.select(row,"retry")}>
        {t("重试")}
      </button> : row.request_id && <button className="rc-card-primary" type="button" onClick={() => handlers.current.expand(keyOf(row))}>
        {state === "approval" ? t("授权选项") : t("回答")}
      </button>}
    </div>
  }
  if (state === "review") {
    return <div className="rc-card-result">
      <ReviewStats row={row}/>
      <button type="button" onClick={() => controls.select(row,"review")}>{t("验收")}<ChevronRight /></button>
    </div>
  }
  const text = state === "running" ? activity(row) || phaseName(row) : [phaseName(row),row.error].filter(Boolean).join(" · ")
  return <div className="rc-card-activity">
    {state === "running" && <span className="rc-card-wave" aria-hidden="true"><i/><i/><i/><i/><i/></span>}
    <span className="rc-clip">{text}</span>
  </div>
}

const Card = memo(function Card(props: CardProps) {
  const { row, pinned, selected, handlers, large, controls, expanded } = props
  const state = phase(row)
  const project = projectName(row)
  const environment = envName(row)
  const decision = state === "approval" || state === "question" || state === "failed"
  const activate = () => {
    if (decision && !expanded && (row.request_id || state === "failed")) handlers.current.expand(keyOf(row))
    else controls.select(row, state === "review" ? "review" : state === "running" && row.kind === "agent" && row.session ? "conversation" : "overview")
  }
  const prompt = state === "review" ? t("查看结果") : row.attention?.[0] || row.error || row.summary || activity(row)
  return <article className="rc-card" data-phase={state} data-pinned={pinned} data-decision={decision} data-expanded={expanded}>
    <button type="button" className="rc-row" data-key={keyOf(row)} aria-pressed={selected}
      aria-expanded={decision && (row.request_id || state === "failed") ? expanded : undefined}
      title={[row.title, row.branch, prompt].filter(Boolean).join("\n")}
      aria-label={[agentName(row), project, environment, row.title, row.branch, phaseName(row), prompt].filter(Boolean).join(" · ")}
      onPointerDown={e => handlers.current.drag.start(e)}
      onClick={e => { if (handlers.current.drag.clicked(e)) activate() }}>
      <span className="rc-card-top">
        <Mark row={row} />
        <span className="rc-clip" title={`${project} · ${environment}`}>{project}</span>
        {envKey(row) !== "local" && <span title={environment}><Cloud/></span>}
        <span className="rc-card-time"><RunTime row={row}/></span>
      </span>
      <strong className="rc-card-title rc-clip" title={row.title}>{row.title}</strong>
      {large && !decision && <Notes row={row}/>}
      <span className="sr-only">{phaseName(row)}</span>
    </button>
    <Actions {...props} />
    <Context row={row} controls={controls} />
    <Footer {...props} />
  </article>
})
