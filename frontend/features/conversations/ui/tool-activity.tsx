import {createContext, useContext, useMemo, useState, type PropsWithChildren, type ReactNode} from "react"
import {useAuiState, type ToolCallMessagePartProps} from "@assistant-ui/react"
import {CheckIcon, ChevronRightIcon, CircleMinusIcon, CircleHelpIcon, CopyIcon, LoaderCircleIcon, XIcon} from "lucide-react"
import {ToolGroupContent, ToolGroupRoot, ToolGroupTrigger} from "../components/assistant-ui/elements/tool-group.aui"
import type {ThreadGroupPart} from "../components/assistant-ui/elements/thread.aui"
import {TooltipIconButton} from "../components/assistant-ui/elements/tooltip-icon-button"
import {ChatToolImage} from "./media"
import {ChatFileButton} from "./file-preview"
import {blockDuration, executionGroups, toolPresentation, toolGroupSummary, type ExecutionGroup, type ToolRecord} from "../model/tool-presentation"
import {executionKey, type Entry} from "../model/messages"
import type {ChatController} from "../runtime/controller"
import {executionChildren, formatExecutionDuration, redactExecution, type Child} from "@/entities/conversations/execution"
import {useClock} from "@/entities/conversations/use-clock"
import {useCopyToClipboard} from "@/shared/hooks/use-copy-to-clipboard"
import {uiText} from "@/shared/i18n"

interface ExecutionContext {
  controller: ChatController
  openChild?: (id: string) => void
  observeResult?: (button:HTMLButtonElement | null) => undefined | (() => void)
  review?: {
    turnID: string
    runID?: string
    status?: "pending" | "accepted" | "changes_requested"
    actions?: ReactNode
    durationMs?: number
    tokens?: number
    stepCount?: number
    waitMs?: number
    changeScopeUnknown?: boolean
    verification?: string
    verificationFailures?: string[]
    error?: string
    files?: NonNullable<Entry["file_changes"]>
  }
}
export const ChatExecutionContext = createContext<ExecutionContext | null>(null)
export const ChatExecutionProvider = ChatExecutionContext.Provider

interface BlockContext {
  groups: Map<string, ExecutionGroup>
  opened: Set<string>
  toggle: (id: string) => void
  blocking?: string
}
const ExecutionBlockContext = createContext<BlockContext | null>(null)

function useDisclosure(identity:string, initiallyOpen:boolean) {
  const {controller} = useContext(ChatExecutionContext) || {}
  const [preference, setPreference] = useState<{identity:string;open:boolean}>()
  const open = preference?.identity === identity ? preference.open : controller?.executionExpansion.get(identity) ?? initiallyOpen
  const change = (open:boolean) => {
    controller?.executionExpansion.set(identity,open)
    setPreference({identity,open})
  }
  return {open,onOpenChange:change}
}

function BlockTime({parts,active}: {parts:ToolRecord[];active:boolean}) {
  const seconds = useClock(active)
  const time = formatExecutionDuration(blockDuration(parts,active ? seconds*1000 : undefined))
  return time ? <time>{time}</time> : null
}

function BlockSteps({parts,blocking,children}: PropsWithChildren<{parts:ToolRecord[];blocking?:string}>) {
  const [opened,setOpened] = useState<Set<string>>(new Set())
  const groups = useMemo(()=>{
    const groups = new Map<string,ExecutionGroup>()
    for (const group of executionGroups(parts)) if (group.ids.length > 1) for (const id of group.ids) groups.set(id,group)
    return groups
  },[parts])
  const toggle = (id:string) => setOpened(current=>{
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  return <ExecutionBlockContext.Provider value={{groups,opened,toggle,blocking}}>{children}</ExecutionBlockContext.Provider>
}

export function ChatToolGroup({group, children}: PropsWithChildren<{group: ThreadGroupPart}>) {
  const content = useAuiState(state => state.message.content)
  const custom = useAuiState(state => state.message.metadata.custom)
  const parts = group.indices.flatMap(index => content[index]?.type === "tool-call" ? [content[index]] : [])
  const key = parts[0]?.toolCallId
  const blocking = custom?.blocking === key
  const disclosure = useDisclosure(JSON.stringify(["block",custom?.runID,key]),blocking)
  const actions = parts.map(toolPresentation)
  const images = [...new Set(actions.flatMap(action => action.images))]
  const current = actions.filter(item=>item.state==="running").at(-1)
  const failures = actions.filter(item=>item.state==="failed")
  const failed = failures.length
  const blockingID = blocking ? parts.filter((_,i)=>actions[i].state==="failed").at(-1)?.toolCallId : undefined
  const read = new Set(actions.flatMap(action=>action.paths))
  const normalized = actions.some(item=>item.step)
  const caption = current?.title || (normalized ? failures.at(-1)?.title || [
    [...new Set(actions.filter(action=>action.step && action.kind!=="read").map(action=>action.title))].slice(0,2).join(" · "),
    read.size ? uiText("读取 {0} 个文件",read.size) : "",
  ].filter(Boolean).join(" · ") || uiText("执行记录") : toolGroupSummary(parts))
  return <ToolGroupRoot className="chat-execution" {...disclosure}
    data-execution-block={key} data-failed-steps={failed ? JSON.stringify(failures.map(item=>item.step?.id)) : undefined} data-turn-id={custom?.turnID} data-run-id={custom?.runID}
    data-execution-state={blocking ? "failed" : current ? "running" : "settled"}>
    <ToolGroupTrigger count={parts.length} title={caption} label={<>
      {current && <span className="chat-execution-wave" aria-hidden="true"><i/><i/><i/><i/><i/></span>}
      <span className="chat-execution-label truncate">{caption}</span>
      {normalized && !current && <span className="shrink-0">{uiText("{0} 步",parts.length)}</span>}
      {failed > 0 && (normalized || current) && <span className="chat-execution-failures">{uiText("{0} 步失败",failed)}</span>}
      <BlockTime parts={parts} active={!!current}/>
    </>} />
    <ToolGroupContent><BlockSteps parts={parts} blocking={blockingID}>{children}</BlockSteps></ToolGroupContent>
    {images.length > 0 && <section data-image-gallery="" className="chat-tool-images" aria-label={uiText("已查看的图片")}>{images.map(source => <ChatToolImage key={source} source={source} />)}</section>}
  </ToolGroupRoot>
}

function CopyExecutionText({value}: {value:string}) {
  const {isCopied,copyFailed,copyToClipboard} = useCopyToClipboard()
  if (!value.trim() || !value.replace(/\[redacted\]|[•\s]/gi,"")) return null
  return <TooltipIconButton type="button" tooltip={copyFailed ? uiText("复制失败") : isCopied ? uiText("已复制") : uiText("复制")}
    onClick={()=>void copyToClipboard(value)}>{isCopied ? <CheckIcon/> : <CopyIcon/>}</TooltipIconButton>
}

function ToolOutput({output}: {output:string}) {
  const [full,setFull] = useState(false)
  const lines = output.split("\n",21)
  return <>
    <div className="flex items-start gap-1.5">
      {/* biome-ignore lint/a11y/useSemanticElements: Preserve a named, keyboard-scrollable source viewer. */}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: The output may overflow in either direction. */}
      <pre className="aui-tool-fallback-result chat-tool-source flex-1 min-w-0" role="region" tabIndex={0} aria-label={uiText("操作输出")}>{full ? output : lines.slice(0,20).join("\n")}</pre>
      <CopyExecutionText value={output}/>
    </div>
    {lines.length>20 && <button type="button" className="text-xs" data-full-output="" aria-expanded={full} onClick={()=>setFull(!full)}>{full ? uiText("收起输出") : uiText("查看完整输出")}</button>}
  </>
}

export function ExecutionChildren({agents}: {agents:Child[]}) {
  const {controller,openChild} = useContext(ChatExecutionContext) || {}
  const session = controller?.getSnapshot().session?.id
  const Item = openChild ? "button" : "div"
  return <>{executionChildren(agents,session).map(({agent,name,duration}) =>
    <Item key={agent.id} className="chat-execution-agent" title={name}
      {...(openChild && {type:"button" as const,onClick:()=>openChild(agent.id)})}>
      <span className="chat-execution-label truncate">{name}</span>
      <span>{agent.status === "completed" ? uiText("已完成") : agent.status === "running" ? uiText("运行中") :
        agent.status === "failed" || agent.status === "errored" ? uiText("失败") : agent.status === "shutdown" ? uiText("已退出") : uiText("状态未知")}</span>
      {duration && <time>{duration}</time>}
    </Item>
  )}</>
}

function ExecutionDetails({part,children}: PropsWithChildren<{part: ToolCallMessagePartProps}>) {
  const {controller} = useContext(ChatExecutionContext) || {}
  const snapshot = controller?.getSnapshot()
  const matches = (entry:Entry)=>executionKey(entry) === part.toolCallId
  const entry = snapshot?.chat.entries.find(matches) || snapshot?.entries.find(matches)
  const result = part.result && typeof part.result === "object" ? part.result as Record<string,unknown> : {}
  const {step, children:agents} = toolPresentation(part)
  const fallback = typeof part.args.command === "string" ? part.args.command : part.args.activity
  const source = entry?.kind === "command" ? entry.command : entry?.kind === "activity" ? entry.text : fallback
  const command = typeof source === "string" && (!step || step.kind === "command" && step.action !== "command" || entry?.kind === "activity" && !!entry.activity_type) ? redactExecution(source) : ""
  const cwd = redactExecution(entry?.cwd || part.args.cwd || "")
  const output = redactExecution(entry?.output || (typeof result.output === "string" ? result.output : ""))
  const files = entry?.command_actions?.filter(action=>action.type === "read" && action.path) || []
  return <>
    <div className="aui-tool-fallback-args">
      {children}
      {command && <div className="flex items-start gap-1.5"><pre className="chat-tool-source flex-1 min-w-0">{command}</pre><CopyExecutionText value={command}/></div>}
      {[...new Set(files.map(file=>file.path))].map(path=>path && <ChatFileButton key={path} reference={{path}}>{redactExecution(path)}</ChatFileButton>)}
      {cwd && <p className="chat-tool-metadata">{uiText("工作目录 ·")} {cwd}</p>}
      {agents?.length ? <ExecutionChildren agents={agents}/> : null}
    </div>
    {output && <ToolOutput output={output}/>}
    {typeof result.exit_code === "number" && <p className="chat-tool-metadata">{uiText("退出码 {0}",result.exit_code)}</p>}
    {!children && !command && !cwd && !agents?.length && !files.length && !output && typeof result.exit_code !== "number" && <span className="chat-tool-metadata">{uiText("没有可显示的执行详情")}</span>}
  </>
}

const icons = {running:LoaderCircleIcon, failed:XIcon, completed:CheckIcon, cancelled:CircleMinusIcon, unknown:CircleHelpIcon}

export function ChatActivityTool({part,children}: PropsWithChildren<{part:ToolCallMessagePartProps}>) {
  const block = useContext(ExecutionBlockContext)
  const group = block?.groups.get(part.toolCallId)
  const disclosure = useDisclosure(JSON.stringify(["step",part.toolCallId]),block?.blocking===part.toolCallId)
  const summary = toolPresentation(part)
  const time = formatExecutionDuration(summary.duration)
  const Icon = icons[summary.state]
  const child = summary.children?.[0]
  const title = [summary.title,summary.detail,redactExecution(child?.path || child?.model || "")].filter(Boolean).join(" · ")
  const groupID = group?.ids[0]
  const visible = !groupID || block?.opened.has(groupID)
  const status = summary.state === "failed" ? uiText("失败") : summary.state === "cancelled" ? uiText("已取消") :
    summary.state === "running" ? uiText("运行中") : summary.state === "completed" ? uiText("已完成") : uiText("状态未知")
  return <>
    {group && groupID===part.toolCallId && block && <button type="button" data-merged-actions="" className="chat-execution-trigger chat-execution-group" aria-expanded={!!visible} onClick={()=>block.toggle(groupID)}>
      <ChevronRightIcon aria-hidden="true"/><CheckIcon aria-hidden="true"/>{group.title}
    </button>}
    {visible && <ToolGroupRoot step {...disclosure} className="chat-tool-activity" data-step-id={summary.step?.id} data-state={summary.state} data-nested={group ? "" : undefined}>
      <ToolGroupTrigger icon={<Icon aria-hidden="true" className={summary.state==="running" ? "animate-spin motion-reduce:animate-none" : undefined}/>}
        title={title} aria-label={uiText("{0} · {1}",title,status)} label={<span className="chat-execution-label truncate">{title}</span>} duration={time ? <time>{time}</time> : null}/>
      <ToolGroupContent step><ExecutionDetails part={part}>{children}</ExecutionDetails></ToolGroupContent>
    </ToolGroupRoot>}
  </>
}
