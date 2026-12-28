import { ChevronDown, Layers } from "lucide-react"
import { DropdownMenu } from "radix-ui"
import type { CSSProperties, ReactNode } from "react"
import { redactExecution } from "@/entities/conversations/execution"
import { uiText as t } from "@/shared/i18n"
import { Button } from "@/shared/ui/primitives/button"
import { useRunBot } from "./bot"
import { agentName, envName, keyOf, phase, phaseName, projectKey, projectName, type Run } from "./model"
import type { RunGroup } from "./relations"
import "./stack.css"

export type Stack = {
  group: RunGroup
  visible: Run[]
  open: boolean
  toggle: () => void
  handle: (row: Run) => void
}

export function Pick({rows,group=false}:{rows:Run[];group?:boolean}) {
  const bot = useRunBot()
  if (!bot || !rows.length) return null
  const count = rows.filter(row => bot.selected(row)).length
  const label = group ? t("引用整组") : t("引用到 Bot")
  return <input className="rc-pick" type="checkbox" aria-label={label} title={label}
    checked={count === rows.length} ref={el => {if (el) el.indeterminate = !!count && count < rows.length}}
    onChange={() => bot.toggle(rows)}/>
}

export function StackIdentity({group}:{group:RunGroup}) {
  const projects = new Set(group.children.map(projectKey))
  const project = projects.size > 1 ? t("跨项目") : projectName(group.children[0])
  const agents = [...new Set(group.children.map(agentName))].join(" · ")
  return <>
    <span className="rc-card-top"><Layers/><span className="rc-clip">{group.source} · {project}</span></span>
    <strong className="rc-card-title rc-clip" title={group.title}>{group.title}</strong>
    <span className="rc-clip rc-agents" title={agents}>{agents}</span>
  </>
}

function Status({items,handle}:{items:Run[];handle:Stack["handle"]}) {
  const first = items[0]
  const label = phaseName(first)+" "+items.length
  if (!["approval","question","failed","verification","review"].includes(phase(first))) return <span>{label}</span>
  if (items.length === 1) return <button type="button" onClick={() => handle(first)}>{label}</button>
  return <DropdownMenu.Root modal={false}>
    <DropdownMenu.Trigger>{label}</DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="rc-card-menu ui-menu-content shadcn-scope" collisionPadding={8}>
        {items.map(row => <DropdownMenu.Item className="ui-menu-item" key={keyOf(row)} onSelect={() => handle(row)}>
          {redactExecution(row.title)} · {projectName(row)} · {envName(row)} · {row.session}
        </DropdownMenu.Item>)}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>
}

export function StackToggle({stack}:{stack:Stack}) {
  const {group,visible,open,toggle,handle} = stack
  const total = group.children.length
  const states = new Map<string,Run[]>()
  for (const row of visible) {
    const name = phaseName(row)
    const items = states.get(name) || []
    items.push(row)
    states.set(name,items)
  }
  return <div className="rc-stack-controls">
    {group.parent && <div className="rc-agents rc-clip">{group.source} · {[...new Set(group.children.map(agentName))].join(" · ")} · {[...new Set(group.children.map(projectName))].join(" · ")}</div>}
    <div className="rc-counts">{[...states].map(([name,items]) => <span key={name} data-state={phase(items[0])}><Status items={items} handle={handle}/></span>)}</div>
    <button type="button" className="rc-stack-toggle" aria-expanded={open} onClick={toggle}>
      <ChevronDown size={14}/>{open ? t("收起") : t("展开 {0} 个独立对话",total)}
      {visible.length !== total && <small>{t("匹配 {0}/{1}",visible.length,total)}</small>}
    </button>
  </div>
}

export function StackPanel({stack,columns,column,children}:{stack:Stack;columns:number;column:number;children:ReactNode}) {
  const {group,visible,toggle} = stack
  const bot = useRunBot()
  const filtered = visible.length !== group.children.length
  return <div className="rc-stack-panel" style={{"--rc-pointer":`calc((100% + var(--rc-gap)) * ${(column + .5)/columns} - var(--rc-gap) / 2)`} as CSSProperties}>
    <div className="rc-stack-body">
    <header>
      <strong className="rc-clip">{group.title}</strong>
      <span>{t("{0} 个独立对话",group.children.length)}</span>
      {bot && <>
        {filtered && !!visible.length && <Button size="xs" variant="ghost" onClick={() => bot.toggle(visible)}>{t("引用可见项")} ({visible.length})</Button>}
        <Button size="xs" variant="ghost" onClick={() => bot.toggle(group.children)}>
          {group.children.every(row => bot.selected(row)) ? t("取消引用整组") : t("引用整组")} ({group.children.length})
        </Button>
        {!!visible.length && <Button size="xs" variant="ghost" onClick={() => bot.summary(visible)}>
          {filtered ? t("汇总可见项") : t("汇总进展")}
        </Button>}
      </>}
      <Button size="xs" variant="ghost" onClick={toggle}>{t("收起")}</Button>
    </header>
    <div className="rc-grid" style={{gridTemplateColumns:`repeat(${columns},minmax(0,1fr))`}}>{children}</div>
    </div>
  </div>
}
