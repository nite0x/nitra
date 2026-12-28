import {uiText} from "@/shared/i18n"
import {createContext, Fragment, useContext, useId, useMemo, useState} from "react"
import {useAuiState, type ToolCallMessagePartComponent} from "@assistant-ui/react"
import {ChevronDownIcon} from "lucide-react"
import {ToolFallback} from "../components/assistant-ui/elements/tool-fallback.aui"
import {FileTypeIcon} from "@/shared/ui/file-type-icon"
import {ChatFileButton} from "./file-preview"
import {sourceFileReference} from "../model/links"
import {changePathLabel, summarizeFileChanges, type FileChangeCount, type FileChangePaths} from "../model/change-summary"
import {ChatActivityTool, ChatExecutionContext, ExecutionChildren} from "./tool-activity"
import type {ToolRecord} from "../model/tool-presentation"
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

function jumpToBlock(button: HTMLButtonElement, key: string) {
  const viewport = button.closest('[data-slot="aui_thread-viewport"]')
  const block = [...(viewport?.querySelectorAll<HTMLElement>("[data-execution-block]") || [])].find(node=>node.dataset.executionBlock === key)
  if (!block) return
  const process = block.closest("details")
  if (process) process.open = true
  const trigger = block.querySelector<HTMLButtonElement>('[data-slot="tool-group-trigger"]')
  if (trigger?.getAttribute("aria-expanded")==="false") trigger.click()
  block.scrollIntoView({block:"start",behavior:"instant"})
  viewport?.dispatchEvent(new Event("scroll"))
}

function summaryLabel(state?:string,status?:string) {
  if (status === "pending") return uiText("待验收")
  if (status === "accepted") return uiText("已验收")
  if (status === "superseded") return uiText("已由后续执行接替")
  if (state === "failed" || state === "errored") return uiText("失败")
  if (state === "interrupted") return uiText("已中断")
  if (state === "canceled" || state === "cancelled" || state === "stopped") return uiText("已取消")
  return uiText("本轮执行")
}

export function ChatChangeSummary() {
  const custom = useAuiState(state => state.message.metadata.custom)
  const content = useAuiState(state => state.message.content)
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
  const failures = Math.max(review?.failures || 0,execution?.failures || 0)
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
            <div className="chat-change-preview-heading"><span>{uiText("本轮变更记录")}{file.patches.length > 1 ? uiText(" · {0} 次修改", file.patches.length) : ""}</span><ChatFileButton reference={{path: file.path, line: file.line, binding_id:file.binding_id}}>{uiText("打开文件")}</ChatFileButton></div>
            {file.patches.length ? file.patches.map((patch, index) => /* biome-ignore lint/a11y/useSemanticElements: Keep preformatted patch source as the named scrollable reading region. */
              /* biome-ignore lint/a11y/noNoninteractiveTabindex: Overflowing patch source must support keyboard scrolling. */
              /* biome-ignore lint/suspicious/noArrayIndexKey: Historical patch records and their stateless source lines retain their ordered positions. */
              <pre key={index} tabIndex={0} role="region" aria-label={uiText("{0} 第 {1} 次修改的差异", label, index + 1)}>{patch.split("\n").map((line, lineIndex) => <span key={lineIndex} className={line.startsWith("+") ? "chat-diff-added" : line.startsWith("-") ? "chat-diff-deleted" : line.startsWith("@@") ? "chat-diff-hunk" : undefined}>{line || " "}</span>)}</pre>) : <p>{uiText("此文件没有可显示的文本差异，或差异预览已达到长度上限。")}</p>}
          </div>}
        </li>
      })}</ul>
    </section>}
    {execution && <section aria-label={uiText("本轮执行")}>
      <button type="button" className="chat-change-toggle" data-summary-toggle="" aria-expanded={detailsOpen} aria-controls={detailsID} onClick={() => setDetailsOpen(current => !current)}>
        <ChevronDownIcon aria-hidden="true" className={detailsOpen ? "is-open" : ""} />
        <span className="chat-change-title"><strong>{summaryLabel(execution.status,review?.status)} · {stepCount}</strong></span>
        {duration && <time>{duration}</time>}
      </button>
      <div id={detailsID} hidden={!detailsOpen} className="chat-turn-body">
        {detailsOpen && <>
          {review?.summary && !content.some(part=>part.type==="text" && part.text.trim()===review.summary?.trim()) && <p className="chat-turn-result">{redactExecution(review.summary)}</p>}
          {review?.changeScopeUnknown && <p>{uiText("变更范围未知")} {context?.controller.options.pane && <button type="button" onClick={context.controller.options.pane.files}>{uiText("查看文件")}</button>}</p>}
          <p>{[
            execution.tests.passed ? uiText("{0} 次测试命令成功",execution.tests.passed) : "",
            execution.tests.failed ? uiText("{0} 次测试命令失败",execution.tests.failed) : "",
            !execution.tests.passed && !execution.tests.failed ? uiText("未提供测试结果") : "",
            children?.length ? uiText("{0} 个子 Agent",children.length) : "",
            wait ? uiText("等待 {0}",wait) : "",
            tokens ? uiText("{0} Token",tokens) : "",
          ].filter(Boolean).join(" · ")}</p>
          {!!failures && <p className="chat-execution-failures">{uiText("{0} 步失败",failures)}</p>}
          {children?.length ? <ExecutionChildren agents={children}/> : null}
          <div className="chat-turn-jumps">{execution.blocks.map((key,index)=><button key={key} type="button" onClick={event=>jumpToBlock(event.currentTarget,key)}>{uiText("定位第 {0} 个区块",index+1)}</button>)}</div>
          {review?.actions}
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
