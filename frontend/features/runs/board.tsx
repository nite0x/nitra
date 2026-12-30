import {setupPaneScrollbar} from "@/shared/lib/overlay-scrollbar"
import {hostCapabilities} from "@/shared/lib/host-capabilities"
import {LinkBot} from "@/entities/conversations/link-bot"
import { type ReactNode, type CSSProperties, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { DropdownMenu } from "radix-ui"
import {
  ArrowDown, ArrowUp, Check, CircleX, Minus, ChevronRight, Cloud, Ellipsis, ExternalLink, FileText, GitBranch, List,
  MessageSquare, Pin, Square,
} from "lucide-react"
import { defaults, useComposerActivity } from "@/entities/conversations/composer-activity"
import { formatExecutionDuration, redactExecution, stepDuration } from "@/entities/conversations/execution"
import { uiText as t } from "@/shared/i18n"
import { IconButton } from "@/shared/ui/actions/button"
import { ProjectIcon } from "@/shared/ui/resource-icons"
import { RunActions } from "./actions"
import { useCardDrag } from "./board-drag"
import { batches, groupKey, layout } from "./board-model"
import { request, Mark, RunTime, type Controls } from "./common"
import { activity, agentName, done, envKey, envName, failed, keyOf, parentHandling, pending, phase, verificationFailed, phaseName, projectName, recentSteps, stateName, stepCountLabel, stepName, stepTime, totals, type Run } from "./model"
import type { Preferences } from "./preferences"
import { InternalTree, useCollapseInternal } from "./internal-tree"
import type { RunGroup } from "./relations"
import { Pick, type Stack, StackIdentity, StackPanel, StackToggle } from "./stack"
import "./board.css"

type BoardProps = {
  preview?: boolean
  reveal?: (row:Run) => void
  stacks?: RunGroup[]
  stack?: string
  setStack?: (key:string) => void
  jump?: Run
  matches?: Run[]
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

function useInteractions({ stack, setStack, stacks, matches, jump, preview, preferences, controls, pin, move, expand, update, expanded }: BoardProps,
                         groups: ReturnType<typeof batches>, scroll: ReturnType<typeof useDimensions>["scroll"]) {
  const focusKey = useRef("")
  const collapseInternal = useCollapseInternal()
  const toggleStack = useCallback((group:RunGroup,open:boolean) => {
    focusKey.current = keyOf(group.anchor)
    setStack?.(open ? group.key : "")
  }, [setStack])
  useLayoutEffect(() => {
    if (jump) focusKey.current = keyOf(jump)
  }, [jump])
  const locate = useCallback((row: Run) => {
    const group = stacks?.find(item => item.children.includes(row))
    if (group) setStack?.(group.key)
    const key = groupKey(group?.anchor || row, preferences)
    if (preferences.folded.includes(key)) update({ folded: preferences.folded.filter(item => item !== key) })
    focusKey.current = keyOf(row)
  }, [preferences, update, stacks, setStack])

  useLayoutEffect(() => {
    if (!focusKey.current || !scroll.current) return
    const target = Array.from(scroll.current.querySelectorAll<HTMLButtonElement>(".rc-row"))
      .find(button => button.dataset.key === focusKey.current)
    focusKey.current = ""
    if (!target) return
    const card = target.closest(".rc-card")
    const close = card?.querySelector<HTMLButtonElement>(".rc-action-title button")
    const control = target.dataset.key === expanded && close ? close : target
    control.focus({ preventScroll: true })
    card?.scrollIntoView({ block: "nearest" })
  })

  const last = useRef("")
  useEffect(() => {
    if (preview) return
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.repeat ||
          !scroll.current?.getClientRects().length ||
          (scroll.current.closest('[data-resource-type="runs"]') && event.target instanceof Element &&
            event.target !== document.body && !event.target.closest(".rc-center")) ||
          document.querySelector('dialog[open], [role="dialog"][data-state=open], [role="menu"][data-state=open], :popover-open') ||
          (event.target instanceof Element && event.target.closest('input:not([type=checkbox]), textarea, select, [contenteditable=true]'))) return
      if (event.key === "Escape" && expanded) {
        event.preventDefault()
        focusKey.current = expanded
        expand("")
      }
      else if (event.key === "Escape") {
        if (collapseInternal()) { event.preventDefault(); return }
        const active = scroll.current.querySelector(".rc-stack-panel") && stacks?.find(group => group.key === stack)
        if (active) {event.preventDefault();toggleStack(active,false)}
        else scroll.current.closest(".rc-center")?.querySelector<HTMLButtonElement>(".rc-bot-minimize")?.click()
      }
      if (event.key !== "j") return
      const items = (matches || groups.flatMap(group => group.items))
        .filter(pending)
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
  }, [preview, expanded, expand, locate, groups, controls, scroll, collapseInternal, stack, stacks, toggleStack, matches])

  const reorder = (from: Run, to: Run) => {
    locate(from)
    move(from, to)
  }
  const togglePin = (row: Run) => {
    focusKey.current = keyOf(row)
    pin(row)
  }
  const toggleOptions = (key: string) => {
    focusKey.current = key || expanded
    expand(key)
  }
  const drag = useCardDrag(groups, preferences.pins, reorder, controls.split, preview)
  // Streaming updates may replace a neighbor or an action target. Keep the
  // event handlers current without invalidating every memoized card.
  const current = useRef({ reorder, togglePin, toggleOptions, drag })
  useLayoutEffect(() => { current.current = { reorder, togglePin, toggleOptions, drag } })
  return {handlers:current, edge:drag.edge, toggleStack, locate}
}

export function Board(props: BoardProps) {
  const { rows, selected, preferences, controls, expanded, update } = props
  const { width, height, scroll } = useDimensions()
  useLayoutEffect(() => props.preview ? undefined : setupPaneScrollbar(scroll.current), [props.preview, scroll])
  const motion = useComposerActivity()
  const groups = useMemo(() => batches(rows, preferences), [rows, preferences])
  const { columns, spans, density } = layout(groups, preferences, width, height, !!props.stacks?.length, hostCapabilities.compactNavigation && width < 460)
  const {handlers, edge, toggleStack, locate} = useInteractions(props, groups, scroll)
  const stacks = new Map(props.stacks?.map(group => [keyOf(group.anchor),group]))
  const matches = new Set(props.matches?.map(keyOf))
  const stackFor = (group:RunGroup): Stack => ({
    group, visible:group.children.filter(row => matches.has(keyOf(row))), open:group.key === props.stack,
    toggle:() => toggleStack(group,group.key !== props.stack),
    handle:row => {
      if (row.request_id && !row.read_only && ["approval","question"].includes(phase(row))) {
        locate(row)
        props.expand(keyOf(row))
      } else controls.select(row,phase(row) === "review" ? "review" : "overview")
    },
  })
  function renderGrid(items:Run[],span:number) {
    const active = items.findIndex(item => stacks.get(keyOf(item))?.key === props.stack && !!props.stack)
    const after = Math.min(items.length, (Math.floor(active / span)+1)*span)
    const cards = items.map((row,n) => {
      const id = keyOf(row)
      const fixed = pinned.has(id)
      const group = stacks.get(id)
      const neighbor = (item?: Run) => !props.preview && item && pinned.has(keyOf(item)) === fixed ? item : undefined
      return <Card row={row} key={id} pinned={fixed} selected={id === selected} expanded={id === expanded}
        controls={controls} handlers={handlers} density={density} reveal={props.reveal} stack={group && stackFor(group)}
        previous={neighbor(items[n-1])} next={neighbor(items[n+1])} />
    })
    const group = active >= 0 && stacks.get(keyOf(items[active]))
    if (group) {
      const stack = stackFor(group)
      cards.splice(after,0,<StackPanel key={group.key} stack={stack} columns={span} column={active % span}>
        {stack.visible.map(row => <Card key={keyOf(row)} row={row} nested pinned={pinned.has(keyOf(row))} controls={controls}
          selected={keyOf(row) === selected} expanded={keyOf(row) === expanded} handlers={handlers} density={density}/>)}
      </StackPanel>)
    }
    return cards
  }
  useEffect(() => {
    const area = scroll.current
    if (!area || !props.stack) return
    const close = (e:MouseEvent) => {
      if (e.target instanceof Element && e.target.matches(".rc-scroll,.rc-board,.rc-grid,.rc-batch,.rc-stack-panel")
        && !window.getSelection()?.toString() && !document.querySelector('[role="dialog"],[role="menu"]')) props.setStack?.("")
    }
    area.addEventListener("click",close)
    return () => area.removeEventListener("click",close)
  },[scroll,props.stack,props.setStack])
  const toggle = (key: string) => update({ folded: preferences.folded.includes(key) ?
    preferences.folded.filter(item => item !== key) : [...preferences.folded, key] })
  const count = (items:Run[]) => items.reduce((sum,row) => {
    const group = stacks.get(keyOf(row))
    return sum + (group ? group.children.filter(child => matches.has(keyOf(child))).length + Number(!!group.parent && matches.has(keyOf(row))) : 1)
  },0)
  const pinned = new Set(preferences.pins)
  return <div className="rc-scroll" ref={scroll}>
    {edge && <div className="pane-layout-drop-preview rc-drop-preview" data-edge={edge} aria-hidden="true">
      <span className="pane-layout-drop-badge">
        {{left:t("向左分屏"), right:t("向右分屏"), top:t("向上分屏"), bottom:t("向下分屏")}[edge]}
      </span>
    </div>}
    <div className="rc-board" data-size={density} data-motion={motion.enabled} style={{
      gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`,
      "--rc-period": `${defaults.speed / motion.speed}s`,
    } as CSSProperties}>
      {groups.map(({ key, items, folded, title }, i) =>
        <section key={key} className="rc-batch" style={{ gridColumn: `span ${spans[i]}` }}>
          {title && <h3><button type="button" aria-expanded={!folded} title={title} onClick={() => toggle(key)}>
            <ChevronRight />{key === "pinned" && <Pin />}<span className="rc-clip">{title}</span><small>{count(items)}</small>
          </button>
            {key === "state:ended" && <RecentMenu controls={controls} pins={pinned}
              rows={items.flatMap(row => [row,...(stacks.get(keyOf(row))?.children || [])])
                .filter(row => (!props.matches || matches.has(keyOf(row))) && phase(row) === "ended" &&
                  !row[parentHandling] && !row.read_only && row.kind === "agent" && row.session)}/>}
          </h3>}
          {!folded && <div className="rc-grid" data-group={key} style={{gridTemplateColumns: `repeat(${spans[i]},minmax(0,1fr))`}}>
            {renderGrid(items,spans[i])}
          </div>}
        </section>
      )}
    </div>
  </div>
}

function RecentMenu({controls,rows,pins}:{controls:Controls;rows:Run[];pins:Set<string>}) {
  const unread = rows.filter(row => row.unread)
  const removable = rows.filter(row => !row.unread && !pins.has(keyOf(row)))
  return <DropdownMenu.Root modal={false}>
    <DropdownMenu.Trigger aria-label={t("更多操作")} title={t("更多操作")}><Ellipsis /></DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="rc-card-menu ui-menu-content shadcn-scope" align="end" collisionPadding={8} sideOffset={4} loop>
        <DropdownMenu.Item className="ui-menu-item" disabled={!unread.length}
          onSelect={() => controls.change?.(unread,"read")}>{t("全部标为已读")}</DropdownMenu.Item>
        <DropdownMenu.Item className="ui-menu-item" disabled={!removable.length}
          onSelect={() => controls.change?.(removable,"dismiss_read")}>{t("移除已读")}</DropdownMenu.Item>
        <DropdownMenu.Item className="ui-menu-item" onSelect={() => controls.history?.()}>{t("查看运行历史")}</DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>
}

type CardProps = {
  row: Run; controls: Controls; handlers: ReturnType<typeof useInteractions>["handlers"]; pinned: boolean; selected: boolean
  reveal?:(row:Run)=>void; nested?:boolean; stack?:Stack; expanded: boolean; density: Exclude<Preferences["size"],"auto">; previous?: Run; next?: Run
}

function Actions({ row, nested, stack, controls, handlers, pinned, previous, next }: CardProps) {
  const label = t("更多操作")
  const iconStyle = "size-[24px] [@media(hover:none)]:size-[36px] transition-opacity duration-[120ms] motion-reduce:transition-none"
  return <div className="rc-card-tools">
    {row.session && <IconButton size="icon-xs" className={`${iconStyle} text-muted-foreground`} label={t("打开原对话")} onClick={() => controls.conversation(row)}>
      <MessageSquare size={14} className="size-[14px]" />
    </IconButton>}
    {(!nested || done(row.status)) && <IconButton size="icon-xs" className={`rc-card-pin ${iconStyle} ${pinned ? "text-primary" : "text-muted-foreground"}`} label={pinned ? t("取消固定") : t("固定到顶部")}
      aria-pressed={pinned} onClick={() => handlers.current.togglePin(row)}>
      <Pin size={14} className="size-[14px]" />
    </IconButton>}
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger aria-label={label} title={label}><Ellipsis /></DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="rc-card-menu ui-menu-content shadcn-scope" align="end" collisionPadding={8} sideOffset={4} loop>
          {(!stack || stack.group.parent) && <DropdownMenu.Item className="ui-menu-item" onSelect={() => controls.select(row,"steps")}>
            <List/>{t("执行记录")}
          </DropdownMenu.Item>}
          {row.session && row.kind === "agent" && done(row.status) && !row.read_only && <>
            <DropdownMenu.Item className="ui-menu-item" onSelect={() => controls.change?.([row],row.unread ? "read" : "unread")}>
              {row.unread ? t("标记为已读") : t("标记为未读")}
            </DropdownMenu.Item>
            {failed(row.status) && !row.ignored?.includes("execution_error") &&
              <DropdownMenu.Item className="ui-menu-item" onSelect={() => controls.change?.([row],"ignore","execution_error")}>
                {t("忽略执行失败提醒")}
              </DropdownMenu.Item>}
            {verificationFailed(row) && !row.ignored?.includes("verification_failed") &&
              <DropdownMenu.Item className="ui-menu-item" onSelect={() => controls.change?.([row],"ignore","verification_failed")}>
                {t("忽略验证失败提醒")}
              </DropdownMenu.Item>}
            {!pending(row) && !row[parentHandling] &&
              <DropdownMenu.Item className="ui-menu-item" onSelect={() => controls.change?.([row],"dismiss")}>
                {pinned ? t("取消固定并移出") : t("移出运行中心")}
              </DropdownMenu.Item>}
          </>}
          {hostCapabilities.assistant && row.session && row.kind==="agent" && <LinkBot className="ui-menu-item" session={row.session} run={row.id} environment={row.environment} request={request}/>}
          {previous && <DropdownMenu.Item className="ui-menu-item" onSelect={() => handlers.current.reorder(row,previous)}>
            <ArrowUp/>{t("前移一位")}
          </DropdownMenu.Item>}
          {next && <DropdownMenu.Item className="ui-menu-item" onSelect={() => handlers.current.reorder(row,next)}>
            <ArrowDown/>{t("后移一位")}
          </DropdownMenu.Item>}
          {(!stack || stack.group.parent) && row.has_log && <DropdownMenu.Item className="ui-menu-item" onSelect={() => controls.select(row,"log")}>
            <FileText/>{t("查看日志")}
          </DropdownMenu.Item>}
          {(!stack || stack.group.parent) && row.can_stop && !row.read_only && row.status !== "stopping" && row.status !== "unknown" && <DropdownMenu.Item className="ui-menu-item rc-card-stop" onSelect={() => controls.select(row,"stop")}>
            <Square/>{t("停止本轮")}
          </DropdownMenu.Item>}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  </div>
}

function Context({ row, controls }: Pick<CardProps,"row"|"controls">) {
  const port = hostCapabilities.services && envKey(row) === "local" ? row.ports?.find(value => Number.isInteger(value) && value > 0 && value < 65536) : undefined
  const branch = redactExecution(row.branch || "")
  const files = row.files?.length || 0
  return <div className="rc-card-context">
    {branch && <GitBranch />}
    <span className="rc-clip" title={branch}>{branch}</span>
    {!!port && <button type="button" className="rc-card-preview" title={t("预览服务端口 {0}",port)}
      aria-label={t("预览服务端口 {0}",port)} onClick={() => controls.preview(row,port)}>
      :{port}<ExternalLink />
    </button>}
    {!!files && <button type="button" title={t("文件变更")} aria-label={files === 1 ? t("1 个变更文件") : t("{0} 个变更文件",files)}
      onClick={() => controls.select(row,"files")}>
      <FileText/>{files}<span>{t("文件")}</span>
    </button>}
  </div>
}

function ReviewStats({row}: {row: Run}) {
  const result = verificationFailed(row) ? t("验证失败") : row.verification === "passed" ? t("验证通过") : ""
  const [added,removed] = totals(row)
  return <span className="rc-clip" title={result || t("本轮记录的变更")}>
    {result}
    {!!row.files?.length && <>{result && " · "}{row.files.length === 1 ? t("1 个文件") : t("{0} 个文件",row.files.length)}
      {!!(added || removed) && <> · +{added} <span>−{removed}</span></>}</>}
    {!result && !row.files?.length && t("查看结果")}
  </span>
}

function Notes({row, density}: Pick<CardProps,"row"|"density">) {
  const recent = recentSteps(row).slice(0, density === "large" ? 3 : density === "medium" ? 2 : 1)
  if (!recent.length) return null
  return <span className="rc-card-notes">
    {recent.map(step => {
      const timestamp = stepTime(step)
      const clock = timestamp && new Date(timestamp).toTimeString().slice(0,8)
      const failed = step.status === "failed" || step.status === "errored"
      const success = ["completed","succeeded"].includes(step.status) || (step.status === "exited" && step.exit_code === 0)
      const Icon = failed ? CircleX : success ? Check : Minus
      const duration = formatExecutionDuration(stepDuration(step))
      const result = failed && step.exit_code ? t("退出码 {0}", step.exit_code) : stateName(step.status)
      const label = success ? stepName(step) : `${result} · ${stepName(step)}`
      return <span key={step.id} title={[success && t("已完成"),label,duration,clock].filter(Boolean).join(" · ")} data-failed={failed}>
        <Icon aria-hidden="true" data-success={success}/>
        <span className="rc-clip">{label}</span>
        {duration && <span className="rc-step-duration">{duration}</span>}
        {clock && <time>{clock}</time>}
      </span>
    })}
  </span>
}

function Footer({ row, controls, handlers, expanded, density }: CardProps) {
  const state = phase(row)
  const close = () => handlers.current.toggleOptions("")
  if (state === "approval" || state === "question" || state === "failed") {
    const failed = state === "failed"
    const prompt = activity(row) || phaseName(row)
    const note = !failed && density === "large" && row.approval_note ? t(redactExecution(row.approval_note)) : ""
    const conversation = row.kind === "agent" && !!row.session
    if (expanded) return <div className="rc-card-decision">
      <RunActions key={row.request_id} row={row} controls={controls} compact close={close} />
    </div>
    return <div className="rc-card-decision rc-card-prompt">
      <span className="rc-clip" title={[prompt,note].filter(Boolean).join("\n")}>{prompt}
        {note && <small>{note}</small>}
      </span>
      <button type="button" onClick={() => controls.select(row, failed && row.has_log ? "log" : conversation ? "conversation" : "overview")}>
        {failed && row.has_log ? t("查看日志") : conversation ? t("打开对话") : t("执行记录")}
      </button>
      {failed ? row.can_retry && !row.read_only && <button className="rc-card-primary" type="button" onClick={() => controls.select(row,"retry")}>
        {t("重试")}
      </button> : row.request_id && !row.read_only && <button className="rc-card-primary" type="button"
        aria-expanded={expanded} onClick={() => handlers.current.toggleOptions(keyOf(row))}>
        {state === "approval" ? t("授权选项") : t("回答")}
      </button>}
    </div>
  }
  if (state === "verification") {
    return <div className="rc-card-result">
      <span className="rc-clip">{stateName(row.status)} · {t("验证失败")}</span>
      <button type="button" onClick={() => controls.select(row,"steps")}>{t("查看异常")}<ChevronRight /></button>
    </div>
  }
  if (state === "review") {
    return <div className="rc-card-result">
      <ReviewStats row={row}/>
      <button type="button" onClick={() => controls.select(row,"review")}>{row.read_only ? t("查看结果") : t("验收")}<ChevronRight /></button>
    </div>
  }
  const text = activity(row)
  const count = !row.delegation && (density !== "large" && row.step_count && row.step_count > 1
    ? t("共 {0} 步", row.step_count) : stepCountLabel(row))
  return <div className="rc-card-activity">
    {state === "running" && row.status !== "stopping" && <RunWave/>}
    <span className="rc-clip" title={text}>{text}</span>
    {count && <span className="rc-card-count">{count}</span>}
  </div>
}

const Card = memo(function Card(props: CardProps) {
  const { row, pinned, selected, handlers, density, controls, expanded, stack } = props
  const shell = stack && !stack.group.parent
  const state = phase(row)
  const project = projectName(row)
  const environment = envName(row)
  const decision = state === "approval" || state === "question" || state === "failed"
  const activate = () => controls.select(row, row.kind === "agent" && row.session ? "conversation" : "overview")
  const prompt = state === "review" ? t("查看结果") : activity(row)
  const count = stepCountLabel(row)
  const title = redactExecution(row.title)
  const branch = redactExecution(row.branch || "")
  return <RunCard row={row} stack={stack && (stack.open ? "open":"closed")} pinned={pinned} decision={decision} expanded={expanded}>
    <button type="button" className="rc-row" data-key={keyOf(row)} aria-pressed={selected}
      aria-expanded={shell ? stack.open : undefined}
      title={shell ? stack.group.title : [title, branch, prompt, count].filter(Boolean).join("\n")}
      aria-label={shell ? stack.group.title : [agentName(row), project, environment, title, row.unread && t("未读"), branch, phaseName(row), prompt, count].filter(Boolean).join(" · ")}
      onPointerDown={e => !props.nested && handlers.current.drag.start(e)}
      onClick={e => { if (props.nested || handlers.current.drag.clicked(e)) { if (shell) stack.toggle(); else activate() } }}>
      {shell ? <StackIdentity group={stack.group}/> : <RunIdentity row={row}/>}
      {!decision && !stack && <Notes row={row} density={density}/>}
      {!shell && <span className="sr-only">{phaseName(row)}</span>}
    </button>
    {stack ? <Pick rows={stack.group.children} group/> : row.kind === "agent" && row.session && <Pick rows={[row]}/>}
    <Actions {...props} />
    {!shell && <>
    <Context row={row} controls={controls} />
    {props.reveal && row.delegation && <button type="button" className="rc-origin rc-clip" onClick={() => props.reveal?.(row)}>
      {redactExecution(row.delegation.source)} · {redactExecution(row.delegation.title)}
    </button>}
    <InternalTree row={row}/>
    <Footer {...props} />
    </>}
    {stack && <StackToggle stack={stack}/>}
  </RunCard>
})

export function RunCard({row,stack,pinned,decision,expanded,children,status}:{
  row:Run;stack?:string;pinned?:boolean;decision?:boolean;expanded?:boolean;children:ReactNode;status?:string
}){
 return <article className="rc-card" data-stack={stack} data-phase={phase(row)} data-pinned={pinned} data-decision={decision} data-expanded={expanded} data-status={status}>{children}</article>
}

export function RunWave() {
  return <span className="rc-card-wave" aria-hidden="true"><i/><i/><i/><i/><i/></span>
}

export function RunIdentity({row, detailed = false}: {row: Run; detailed?: boolean}) {
  const project = projectName(row)
  const environment = envName(row)
  const title = redactExecution(row.title)
  return <>
      <span className="rc-card-top">
        <Mark row={row} />
        {row.unread && <span className="rc-unread" title={t("未读")} />}
        {detailed && row.project_id && <ProjectIcon />}
        <span className="rc-clip" title={`${project} · ${environment}`}>{detailed ? [agentName(row), project, environment, redactExecution(row.branch || "")].filter(Boolean).join(" · ") : project}</span>
        {(envKey(row) !== "local" || row.provider === "codex-cloud") && <span title={environment}><Cloud/></span>}
        <span className="rc-card-time"><RunTime row={row}/></span>
      </span>
      <strong className="rc-card-title rc-clip" title={title}>{title}</strong>
  </>
}
