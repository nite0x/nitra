import {hostCapabilities} from "@/shared/lib/host-capabilities"
import {uiText} from "@/shared/i18n"
import {createContext, Fragment, useContext, useId, useMemo, useState} from "react"
import {useAuiState, type ToolCallMessagePartComponent} from "@assistant-ui/react"
import {CheckIcon, ChevronDownIcon, SquareIcon, XIcon} from "lucide-react"
import {ToolFallback} from "../components/assistant-ui/elements/tool-fallback.aui"
import {FileTypeIcon} from "@/shared/ui/file-type-icon"
import {ChatFileButton} from "./file-preview"
import {sourceFileReference} from "../model/links"
import {changePathLabel, summarizeFileChanges, type FileChangeCount, type FileChangePaths} from "../model/change-summary"
import {ChatActivityTool, ChatExecutionContext, ExecutionChildren} from "./tool-activity"
import {locateFailure} from "./result-location"
import {toolPresentation, type ToolRecord} from "../model/tool-presentation"
import {formatExecutionDuration, redactExecution} from "@/entities/conversations/execution"
import type {Entry, TurnExecution} from "../model/messages"

const ChangePathsContext = createContext<FileChangePaths>({projectRoots: []});
export const ChatChangePathsProvider = ChangePathsContext.Provider;

function ChangeCounts({additions, deletions}: {additions: number; deletions: number}) {
  return <span className="chat-change-counts" role="img" aria-label={uiText("新增 {0} 行，删除 {1} 行", additions, deletions)}><span className="chat-change-added">+{additions}</span><span className="chat-change-deleted">-{deletions}</span></span>;
}

const fileKey = (file: FileChangeCount) => JSON.stringify([file.binding_id, file.path])

function summaryFiles(content: readonly ToolRecord[], evidence: Entry["file_changes"] | undefined, roots:FileChangePaths) {
  const recorded = summarizeFileChanges(content)
  if (!evidence) return recorded
  return evidence.map(file=>{
    if (file.turn_diff) {
      const line = Number(file.patch?.match(/^@@ -\d+(?:,\d+)? \+(\d+)/)?.[1]) || 1
      return {...file,line,patches:file.patch ? [file.patch] : []}
    }
    const matches = recorded.filter(item=> {
      if (item.binding_id && file.binding_id && item.binding_id!==file.binding_id) return false
      return item.path === file.path || changePathLabel(item.path,roots).label === file.path
    })
    const change = matches.length === 1 ? matches[0] : undefined
    return {...file,path:file.binding_id ? file.path : change?.path || file.path,line:change?.line || 1,patches:change?.patches || []}
  })
}

function summaryLabel(state?:string) {
  if (state === "failed" || state === "errored") return uiText("执行失败")
  if (state === "interrupted") return uiText("已中断")
  if (state === "canceled" || state === "cancelled" || state === "stopped") return uiText("已停止")
  if (state === "completed" || state === "succeeded") return uiText("已完成")
  return uiText("本轮执行")
}

function verificationLabel(status?:string) {
  switch (status) {
    case "passed": return uiText("验证通过")
    case "failed": return uiText("验证失败")
    case "not_run": return uiText("未执行验证")
    case "partial": return uiText("部分验证通过")
    default: return uiText("未提供测试结果")
  }
}

export function ChatChangeSummary() {
  const custom = useAuiState(state => state.message.metadata.custom)
  const execution = custom?.execution as TurnExecution | undefined
  const active = custom?.activeParts as ToolRecord[] | undefined
  const context = useContext(ChatExecutionContext)
  const review = execution && context?.review?.turnID === custom?.turnID && (!custom?.runID || !context?.review?.runID || custom.runID === context.review.runID) ? context?.review : undefined
  const paths = useContext(ChangePathsContext)
  const evidence = review?.files ?? execution?.files
  const files = useMemo(() => summaryFiles(execution?.parts || active || [],evidence,paths), [execution,active,evidence,paths])
  const [expanded, setExpanded] = useState<string[]>([])
  const [filesOpen, setFilesOpen] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [missing,setMissing] = useState(false)
  const detailsID = useId()
  const filesID = useId()
  if (!execution && !files.length) return null
  const allOpen = files.length > 0 && filesOpen && files.every(file => expanded.includes(fileKey(file)))
  const additions = files.reduce((sum, file) => sum + file.additions, 0)
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0)
  const counted = files.length>0 && !files.some(file=>file.counts_unknown)
  const steps = Math.max(review?.stepCount || 0, execution?.steps || 0)
  const duration = formatExecutionDuration(review?.durationMs || execution?.durationMs)
  const wait = formatExecutionDuration(review?.waitMs || execution?.waitMs)
  const tokens = review?.tokens || execution?.tokens
  const verification = review?.verification ?? execution?.verification
  const failures = review?.verificationFailures ?? execution?.verificationFailures ?? []
  const failureSteps = detailsOpen && failures.length ? new Map(execution?.parts.map(part=>{
    const item = toolPresentation(part)
    return [item.step?.id,item]
  })) : undefined
  const failed = execution?.status==="failed" || execution?.status==="errored"
  const success = execution?.status==="completed" || execution?.status==="succeeded"
  const StatusIcon = failed ? XIcon : success ? CheckIcon : SquareIcon
  const reviewLabel = review?.status==="accepted" ? uiText("已验收") : review?.status==="pending" ? uiText("待验收") :
    review?.status==="changes_requested" ? uiText("已要求修改") : ""
  const stepCount = execution && steps > execution.parts.length ? uiText("最近 {0} 步 · 共 {1} 步",execution.parts.length,steps) : uiText("{0} 步",steps)
  const children = execution?.children.filter(child=>child.id && child.id!==context?.controller.getSnapshot().session?.id)
  const viewFiles = files.length>0 && <button type="button" className="chat-change-view" aria-expanded={allOpen} onClick={() => {setFilesOpen(true); setExpanded(allOpen ? [] : files.map(fileKey))}}>{allOpen ? uiText("收起变更") : uiText("查看变更")}</button>
  return <div className="chat-turn-summary" data-turn-summary={execution ? "" : undefined} data-turn-id={custom?.turnID} data-run-id={custom?.runID}>
    {files.length > 0 && <section className="chat-change-summary" aria-label={uiText("本轮修改的文件")}>
      <header className="chat-change-heading">
        <button type="button" className="chat-change-toggle" aria-expanded={filesOpen} aria-controls={filesID} onClick={() => setFilesOpen(current => !current)}>
          <ChevronDownIcon aria-hidden="true" className={filesOpen ? "is-open" : ""} />
          <span className="chat-change-title"><strong>{uiText("已编辑 {0} 个文件",files.length)}</strong>{counted && <ChangeCounts additions={additions} deletions={deletions} />}</span>
        </button>
        {viewFiles}
      </header>
      <ul id={filesID} className="chat-change-files" hidden={!filesOpen}>{files.map(file => {
        const key = fileKey(file)
        const open = expanded.includes(key)
        const {label:display, fullPath} = file.binding_id ? {label:file.path,fullPath:file.path} : changePathLabel(file.path, paths)
        const label = redactExecution(display)
        const slash = Math.max(label.lastIndexOf("/"), label.lastIndexOf("\\"))
        return <li key={key}>
          <button type="button" className="chat-change-file" title={redactExecution(fullPath)} aria-expanded={open} onClick={() => setExpanded(current => open ? current.filter(id => id !== key) : [...current, key])}>
            <ChevronDownIcon aria-hidden="true" className={open ? "is-open" : ""} />
            <FileTypeIcon path={label} />
            <span className="chat-change-path"><span>{label.slice(0, slash + 1)}</span>{label.slice(slash + 1)}</span>
            {!file.counts_unknown && <ChangeCounts additions={file.additions} deletions={file.deletions} />}
          </button>
          {filesOpen && open && <div className="chat-change-preview">
            <div className="chat-change-preview-heading"><span>{uiText("本轮变更记录")}{file.patches.length > 1 ? uiText(" · {0} 次修改", file.patches.length) : ""}</span>{hostCapabilities.files && <ChatFileButton reference={{path: file.path, line: file.line, binding_id:file.binding_id}}>{uiText("打开文件")}</ChatFileButton>}</div>
            {file.patches.length ? file.patches.map((patch, index) => /* biome-ignore lint/a11y/useSemanticElements: Keep preformatted patch source as the named scrollable reading region. */
              /* biome-ignore lint/a11y/noNoninteractiveTabindex: Overflowing patch source must support keyboard scrolling. */
              /* biome-ignore lint/suspicious/noArrayIndexKey: Historical patch records and their stateless source lines retain their ordered positions. */
              <pre key={index} tabIndex={0} role="region" aria-label={uiText("{0} 第 {1} 次修改的差异", label, index + 1)}>{patch.split("\n").map((line, lineIndex) => <span key={lineIndex} className={line.startsWith("+") ? "chat-diff-added" : line.startsWith("-") ? "chat-diff-deleted" : line.startsWith("@@") ? "chat-diff-hunk" : undefined}>{line || " "}</span>)}</pre>) : <p>{uiText("此文件没有可显示的文本差异，或差异预览已达到长度上限。")}</p>}
          </div>}
        </li>
      })}</ul>
    </section>}
    {execution && <section aria-label={uiText("本轮执行")}>
      <button ref={execution.status && custom?.runID ? context?.observeResult : undefined} key={String(custom?.runID)}
        type="button" className="chat-change-toggle" data-summary-toggle="" data-run-id={custom?.runID} data-turn-id={custom?.turnID}
        aria-expanded={detailsOpen} aria-controls={detailsID} onClick={() => setDetailsOpen(current => !current)}>
        <StatusIcon aria-hidden="true" className={failed ? "chat-execution-failures" : undefined}/>
        <span className="chat-change-title">{summaryLabel(execution.status)}{steps ? ` · ${stepCount}` : ""}</span>
        {duration && <time>· {duration}</time>}
        {failures.length ? <span className="chat-execution-failures">· {uiText("{0} 项异常",failures.length)}</span> :
          verification && verification!=="unknown" && verification!=="not_run" ? <span>· {verificationLabel(verification)}</span> : null}
        {reviewLabel && <span>· {reviewLabel}</span>}
        <ChevronDownIcon aria-hidden="true" className={detailsOpen ? "is-open" : ""} />
      </button>
      {review?.actions}
      <div id={detailsID} hidden={!detailsOpen} className="chat-turn-body">
        {detailsOpen && <>
          {failed && review?.error && <p className="chat-execution-failures">{redactExecution(review.error)}</p>}
          {failures.map(id=>{
            const step = failureSteps?.get(id)
            return <button type="button" className="chat-change-toggle chat-execution-failures" key={id} onClick={async event=>{
              if (context) setMissing(!await locateFailure(event.currentTarget,id,context.controller))
            }}>{step ? uiText("{0}失败",step.title) : uiText("验证失败")}</button>
          })}
          {missing && <p role="status">{uiText("未找到该步骤")}</p>}
          {review?.changeScopeUnknown && <p>{uiText("变更范围未知")} {hostCapabilities.files && context?.controller.options.pane && <button type="button" onClick={context.controller.options.pane.files}>{uiText("查看文件")}</button>}</p>}
          <p>{[
            verificationLabel(verification),
            children?.length ? uiText("{0} 个子 Agent",children.length) : "",
            wait ? uiText("等待 {0}",wait) : "",
            tokens ? uiText("{0} Token",tokens) : "",
          ].filter(Boolean).join(" · ")}</p>
          {children?.length ? <ExecutionChildren agents={children}/> : null}
        </>}
      </div>
    </section>}
  </div>
}

export function changedLine(lines: string[]) {
  let current = 0;
  let first: number | undefined;
  for (const line of lines) {
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) { current = Math.max(1,Number(hunk[1])); first ??= current; continue; }
    if (!current) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) return current;
    if (line.startsWith(" ")) current++;
  }
  return first || 1;
}

function ChangeText({text,files}: {text: string; files?:FileChangeCount[]}) {
  const lines = text.split("\n");
  const headers = lines.flatMap((label,index) => {
    if (/^[+\-@ ]|^\\ /.test(label)) return [];
    const reference = sourceFileReference(label);
    return reference ? [{index,reference,label}] : [];
  });
  const links = new Map(headers.map((header,index) => [header.index,{
    ...header.reference,
    binding_id:files?.find(file => file.path===header.reference.path)?.binding_id,
    line: /(?:#L?\d+|:\d+(?:-\d+)?(?::\d+)?)$/i.test(header.label) ? header.reference.line : changedLine(lines.slice(header.index+1,headers[index+1]?.index)),
  }]));
  return <pre className="aui-tool-fallback-args-value bg-muted/50 text-foreground/90 rounded-md p-2.5 text-xs break-words whitespace-pre-wrap">{lines.map((line,index) => {
    const reference = links.get(index);
    // biome-ignore lint/suspicious/noArrayIndexKey: Source lines are stateless positions within one patch snapshot.
    return <Fragment key={index}>{reference ? <ChatFileButton reference={reference}>{line}</ChatFileButton> : line}{index<lines.length-1?"\n":""}</Fragment>;
  })}</pre>;
}

export const ChatToolFallback: ToolCallMessagePartComponent = props => {
  if (props.approval || props.status?.type === "requires-action") return <ToolFallback {...props} />;
  return <ChatActivityTool part={props}>{typeof props.args?.changes === "string" && <ChangeText text={props.args.changes} files={props.args.files as FileChangeCount[]}/>}</ChatActivityTool>
}
