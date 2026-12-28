import {cleanExecutionText, redactExecution, type Step, type Child} from "@/entities/conversations/execution"
import {uiText} from "@/shared/i18n"
import type {ThreadMessageLike} from "@assistant-ui/react"
import type {Approval, Question} from "@/entities/conversations/approval"
export type {Approval, Question} from "@/entities/conversations/approval"
import {toolPresentation, type ToolRecord} from "./tool-presentation"
import {readQuestionReplies} from "./question-replies"
import {userInputText} from "./user-input"

export interface Entry {
  run_id?: string; revision?: number; sequence?: number;
  started_at_ms?: number; completed_at_ms?: number; step?: Step; children?: Child[];
  turn_status?: string; turn_duration_ms?: number; turn_wait_ms?: number; turn_tokens?: number; turn_step_count?: number;
  turn_files?: Entry["file_changes"];
  turn_verification?: string; turn_verification_failures?: string[];
  command_actions?: {type: string; path?: string}[];
  activity_type?: string;
  file_changes?: {path: string; additions: number; deletions: number; binding_id?:string; counts_unknown?: boolean; turn_diff?: boolean; patch?: string}[];
  id: string; turn_id: string; kind: string; text?: string; command?: string; cwd?: string;
  tool?: string; images?: string[]; local_images?: Record<string,string>; status?: string; output?: string | null; exit_code?: number | null; duration_ms?: number | null;
  visualizations?: Record<string, string>;
  delivery?: string; questions?: Question[]; question_status?: string;
}
export interface QuestionDraft { choice?: string; text: string }
export const questionDraftKey = (approval: Approval, run?: string) => JSON.stringify(approval.delivery === "async" ? ["async", approval.turn_id, approval.id] : [run, approval.id]);
export function pendingAsyncQuestion(entries: Entry[], resolved: ReadonlySet<string> = new Set()): Approval | undefined {
  let after = entries.length - 1;
  while (after >= 0 && entries[after].kind !== "user") after--;
  const entry = entries.slice(after + 1).reverse().find(e => e.delivery === "async" && e.questions?.length &&
    (!e.turn_status || ["running","waiting","completed"].includes(e.turn_status)) &&
    !["accepted", "skipped"].includes(e.question_status || "") && !resolved.has(entryKey(e)));
  return entry ? {id: entry.id, turn_id: entry.turn_id, kind: "questions", title: uiText("Codex 需要你的回答"), details: "", can_accept: true, questions: entry.questions, delivery: "async", question_status: entry.question_status} : undefined;
}
export interface ChatPrediction { source_turn_id: string; text: string }
export interface AgentCommand {name:string;description?:string}
export interface ChatState { background_id?: string; commands?: AgentCommand[]; prediction?: ChatPrediction; prediction_pending?: boolean; id?: string; revision?: number; turn_id?: string; status: string; busy: boolean; external?: boolean; entries: Entry[]; approvals: Approval[]; error?: string; retrying?: string; blocked?: string; can_handoff?: boolean; notice?: string; accepted_inputs?: string[]; context?: ChatContext; session_name?: string }
export interface HistoryPush { connected: boolean; entries: Entry[]; sync: number; message?: string; waiting?: boolean; confirmations?: {id: string; title: string; details?: string; questions?: Question[]}[] }
export interface Session { id: string; provider?: import("./settings").AgentProvider | "codex-cloud"; name: string; cwd: string; source?: string; cloud_environment?: string; yolu_assistant?: boolean; primary_project_id?: string; additional_directories?: string[]; available?: boolean; pinned?: boolean; archived?: boolean; model?: string; reasoningEffort?: string }
export const isCloudSession = (session?: Session | null) => session?.provider === "codex-cloud" || !!session?.cloud_environment;
export {defaultCapabilities, newConversationSettings, normalizeProvider, type AgentProvider, type PermissionMode, type ProviderCapabilities, type TurnSettings} from "./settings";
export interface ChatContext {model?:string;reasoningEffort?:string;mode?:string;serviceTier?:string;cwd?:string;approvalPolicy?:unknown;approvalsReviewer?:string;sandbox?:{type?:string;writableRoots?:string[];networkAccess?:boolean};additional_directories?:string[]}
export type {ChatModel} from "./settings";
export const entryKey = (e: Entry) => JSON.stringify([e.turn_id, e.id]);
// A compact read marker also detects a reply growing while its item ID stays the same.
export function latestEntryFingerprint(entries: Entry[]): string {
  const tail = entries.at(-1);
  if (!tail) return "";
  const content = JSON.stringify([tail.kind, tail.text, tail.command, tail.output, tail.images]);
  let hash = 2166136261;
  for (let i = 0; i < content.length; i++) hash = Math.imul(hash ^ content.charCodeAt(i), 16777619);
  return `${entryKey(tail)}:${(hash >>> 0).toString(16)}`;
}
export const cleanText = cleanExecutionText
// Search and reading bookmarks retain the public [turn,item] identity. Runtime
// events also carry the run ID, which can differ from the provider turn ID.
export const executionKey = (e: Entry) => e.run_id ? JSON.stringify([e.run_id,e.turn_id,e.id]) : entryKey(e)
const terminal = (state?: string) => !!state && ["completed","succeeded","failed","errored","error","interrupted","declined","stopped","canceled","cancelled","exited"].includes(state)
function reconcile(previous: Entry, current: Entry) {
  const before = previous.revision ?? previous.sequence, after = current.revision ?? current.sequence
  if (before !== undefined && after !== undefined && before > after) return previous
  if (terminal(previous.status) && !terminal(current.status) && current.status) return previous
  // A saved page may omit live-only timing or projection fields.
  return previous === current ? previous : {...previous,...current}
}
export function mergeEntries(saved: Entry[], live: Entry[]) {
  const entries: Entry[] = []
  const exact = new Map<string,number>()
  const legacy = new Map<string,number>()
  const add = (source: Entry, index:number) => {
    const e = source.id ? source : {...source, id:`~source:${source.sequence ?? index}`}
    const anchor = entryKey(e)
    const key = executionKey(e)
    const alias = legacy.get(anchor)
    const position = exact.get(key) ?? (alias !== undefined && (!e.run_id || !entries[alias].run_id) ? alias : undefined)
    if (position !== undefined) {
      entries[position] = reconcile(entries[position],e)
      exact.set(executionKey(entries[position]),position)
    } else {
      legacy.set(anchor,entries.length)
      exact.set(key,entries.length)
      entries.push(e)
    }
  }
  saved.forEach(add)
  live.forEach(add)
  return entries
}
// Merge a chronological saved page around known anchors. A completed live
// snapshot can arrive before the initial history response; those newer items
// must remain after the saved page, including after a full page reload.
export function mergeHistoryEntries(saved:Entry[],fresh:Entry[]) {
  // Only a record missing a run ID may match a legacy [turn,item] key.
  const legacy = new Set([...saved,...fresh].filter(e=>!e.run_id).map(entryKey))
  const identity = (e:Entry) => legacy.has(entryKey(e)) ? entryKey(e) : executionKey(e)
  const page = mergeEntries([],fresh)
  const known = new Set(saved.map(identity))
  const incoming = new Map(page.map(e=>[identity(e),e]))
  const last = saved.filter(e=>incoming.has(identity(e))).at(-1)
  if (!last) return mergeEntries(page,saved)
  const before = new Map<string,Entry[]>()
  let next = ""
  for (let i=page.length-1;i>=0;i--) {
    const item=page[i], key=identity(item)
    if (known.has(key)) next=key
    else {
      const bucket=before.get(next) || []
      bucket.push(item)
      before.set(next,bucket)
    }
  }
  const out:Entry[]=[]
  for (const entry of saved) {
    const key=identity(entry), update=incoming.get(key)
    out.push(...(before.get(key)||[]).reverse(),update ? reconcile(entry,update) : entry)
    if (entry===last) out.push(...(before.get("")||[]).reverse())
  }
  return mergeEntries([],out)
}
export function convertEntry(entry: Entry): ThreadMessageLike {
  const id = entryKey(entry);
  const images = (entry.images || []).filter(image=>/^data:image\/(png|jpeg|gif|webp);base64,/.test(image) || !!entry.local_images?.[image]).map(image=>({type:"image" as const,image}));
  if (entry.kind === "user") {
    const text = userInputText(cleanText(entry.text), images.map(part => part.image));
    const quote=/^((?:> [^\n]*\n)+)\n([\s\S]+)$/.exec(text);
    if(quote) return {id,role:"user",content:[{type:"text",text:quote[2]},...images],metadata:{custom:{quote:{text:quote[1].slice(0,-1).replace(/^> /gm,""),messageId:""}}}};
    const replies = readQuestionReplies(text)?.map(reply => ({question: cleanText(reply.question), answer: cleanText(reply.answer)}));
    return {id, role: "user", content: [{type: "text", text: replies ? replies.map(reply => `${reply.question}\n${reply.answer}`).join("\n\n") : text}, ...images],
      ...(replies ? {metadata: {custom: {questionReplies: replies}}} : {})};
  }
  const status = entry.status === "inProgress" || entry.status === "running" ? {type: "running" as const} : {type: "complete" as const, reason: "stop" as const};
  // assistant-ui rejects local paths in assistant image parts. Reuse our
  // authenticated Markdown image renderer for refs, leaving inline images as-is.
  if (entry.kind === "assistant") return { id, role: "assistant", status, content: [{type: "text", text: cleanText(entry.text)}, ...images.map(part => entry.local_images?.[part.image] ? {type:"text" as const,text:uiText("![生成的图片](<{0}>)", encodeURI(part.image))} : part)] };
  const change = entry.kind === "change" || entry.step?.kind === "change" || entry.kind === "tool" && entry.file_changes?.length
  const activity = entry.kind === "activity" || entry.kind === "tool"
  // The authenticated history already owns the details. Modern snapshots only
  // need their safe step in assistant-ui; resolve command and output on expand.
  const deferred = !!entry.step
  const cwd: Record<string,string> = entry.cwd && (change || !deferred) ? {cwd:redactExecution(entry.cwd)} : {}
  const args: Record<string, string | string[] | NonNullable<Entry["file_changes"]> | NonNullable<Entry["command_actions"]>> = change
    ? {changes:redactExecution(entry.text || ""), ...(entry.file_changes ? {files:entry.file_changes} : {}), ...cwd}
    : activity ? {activity:deferred || entry.kind === "tool" ? "" : redactExecution(entry.text || ""), ...(entry.activity_type ? {activity_type:entry.activity_type} : {}), ...(images.length ? {images:images.map(part => part.image)} : {})}
    : {command:deferred ? "" : redactExecution(entry.command || ""), ...(entry.command_actions?.length ? {actions:entry.command_actions} : {}), ...cwd}
  const result = {status:entry.status || "unknown", ...(!deferred && entry.output != null ? {output:redactExecution(entry.output)} : {}), ...(entry.exit_code != null ? {exit_code:entry.exit_code} : {}), ...(entry.duration_ms != null && entry.duration_ms > 0 ? {duration_ms:entry.duration_ms} : {})}
  return {id,role:"assistant",status,content:[{
    type:"tool-call", toolCallId:executionKey(entry),
    toolName:redactExecution(entry.tool || ({command:uiText("执行命令"),change:uiText("文件修改")}[entry.kind] || entry.kind)),
    args, argsText:JSON.stringify(args,null,2),
    artifact:{step:entry.step,children:entry.children},
    ...(status.type !== "running" || entry.output != null ? {result} : {}),
    ...(status.type === "running" ? {isPreliminary:true} : {}),
    ...(entry.status === "failed" ? {isError:true} : {}),
  }]}
}

export interface TurnExecution {
  files?: Entry["file_changes"]
  verification?: string
  verificationFailures?: string[]
  blocks: string[]
  parts: ToolRecord[]
  failures: number
  steps: number
  tokens?: number
  durationMs?: number
  waitMs?: number
  status?: string
  tests: {passed:number;failed:number}
  children: Child[]
}
type TurnState = Pick<ChatState,"id"|"turn_id"|"busy"|"status">
type Part = Exclude<ThreadMessageLike["content"],string>[number]
type Turn = {
  runID?: string
  turnID: string
  live: boolean
  state?: string
  latest?: {-readonly [K in keyof ThreadMessageLike]: ThreadMessageLike[K]}
  lastBlock?: string
  summary: TurnExecution
}

function visibleEntry(entry: Entry) {
  if (entry.kind === "user" || entry.kind === "change" || entry.kind === "command") return true
  if (entry.kind === "assistant") return !!entry.text?.trim() || !!entry.images?.length || !!entry.questions?.length
  return (entry.kind === "tool" || entry.kind === "activity") && !["heartbeat","transport","delta"].includes(entry.activity_type || "") &&
    !!(entry.step || entry.tool || entry.text || entry.activity_type || entry.file_changes?.length || entry.command_actions?.length)
}

// Retain one assistant-ui message per uninterrupted reply. A user supplement
// splits the reply, but only the last assistant message owns the turn summary.
export function convertEntries(entries: Entry[], chat?: TurnState): ThreadMessageLike[] {
  const messages: ThreadMessageLike[] = []
  const turns = new Map<string,Turn>()
  const runs = new Map<string,string>()
  for (const entry of entries) if (entry.run_id && entry.turn_id) runs.set(entry.turn_id, entry.run_id)
  const messageIDs = new Set<string>()
  let legacyTurn = "", previous: Turn | undefined
  let content: Part[] = []
  for (const entry of entries) {
    if (!visibleEntry(entry)) continue
    if (entry.kind === "user" && !entry.turn_id) legacyTurn = entry.id
    const live = !!chat && !!(chat.turn_id && entry.turn_id === chat.turn_id || chat.id && entry.run_id === chat.id) &&
      !(chat.id && entry.run_id && chat.id !== entry.run_id)
    const runID = entry.run_id || runs.get(entry.turn_id) || (live ? chat.id : undefined)
    const key = JSON.stringify([runID,entry.turn_id,entry.turn_id || runID ? undefined : legacyTurn])
    let turn = turns.get(key)
    if (!turn) {
      turn = {runID,turnID:entry.turn_id,live,summary:{blocks:[],parts:[],failures:0,steps:0,tests:{passed:0,failed:0},children:[]}}
      turns.set(key,turn)
    }
    turn.live ||= live
    turn.state = live ? (chat.status === "interrupted" && entry.turn_status === "stopped" ? "stopped" : chat.status) : entry.turn_status || turn.state
    const summary = turn.summary
    summary.durationMs = entry.turn_duration_ms || summary.durationMs
    summary.waitMs = entry.turn_wait_ms || summary.waitMs
    summary.tokens = entry.turn_tokens || summary.tokens
    if (entry.turn_verification) summary.verification = entry.turn_verification
    if (entry.turn_verification_failures) summary.verificationFailures = entry.turn_verification_failures
    if (entry.turn_files) summary.files = entry.turn_files
    summary.steps = Math.max(summary.steps,entry.turn_step_count || 0)
    const message = {...convertEntry(entry)}
    if (messageIDs.has(message.id!)) message.id = executionKey(entry)
    if (message.role !== "assistant") {
      messages.push(message)
      messageIDs.add(message.id!)
      previous = undefined
      continue
    }
    if (previous !== turn || !turn.latest) {
      content = []
      turn.latest = {...message, content,metadata:{custom:{turnID:entry.turn_id,runID}}}
      messages.push(turn.latest)
      messageIDs.add(message.id!)
    } else if (message.status?.type === "running") {
      turn.latest.status = message.status
    }
    const parts = typeof message.content === "string" ? [{type:"text" as const,text:message.content}] : message.content
    for (const part of parts) {
      const last = content.at(-1)
      if (last?.type === "text" && part.type === "text") content[content.length-1] = {...last,text:`${last.text}\n\n${part.text}`}
      else content.push(part)
      if (part.type !== "tool-call") continue
      if (last?.type !== "tool-call") {
        turn.lastBlock = part.toolCallId
        summary.blocks.push(part.toolCallId || "")
      }
      summary.parts.push(part)
      const presentation = toolPresentation(part)
      if (presentation.state === "failed") summary.failures++
      // A shell reports the compound command's status, not the first
      // operation's result. Only an isolated test supplies test evidence.
      if ((presentation.step?.action === "test" || presentation.step?.action === "go-test") && (presentation.step.action_count || 1) === 1) {
        if (entry.exit_code === 0 && presentation.state === "completed") summary.tests.passed++
        else if (presentation.state === "failed") summary.tests.failed++
      }
      if (entry.children?.length) summary.children.push(...entry.children)
    }
    previous = turn
  }
  for (const turn of turns.values()) {
    const {summary, latest, state} = turn
    if (!latest || (!summary.parts.length && !summary.files?.length && !(turn.runID && terminal(state)))) continue
    const custom = latest.metadata!.custom!
    summary.status = state
    summary.steps = Math.max(summary.steps,summary.parts.length)
    const active = state === "unknown" || turn.live && chat?.busy || !terminal(state) && (latest.status?.type === "running" || state === "running" || state === "waiting")
    // A completed edit remains inspectable while the provider is still
    // working. Only the final reply receives the full turn overview.
    if (active) custom.activeParts = summary.parts
    else {
      summary.children = [...new Map(summary.children.map(child=>[child.id,child])).values()]
      custom.execution = summary
      if (latest === messages.at(-1) && (state === "failed" || state === "errored")) custom.blocking = turn.lastBlock
    }
  }
  return messages
}
export const idleChat = (): ChatState => ({status: "idle", busy: false, entries: [], approvals: []});

// The stream carries display snapshots, never raw reasoning or credentials.
export async function readSnapshots<T = ChatState>(response: Response, receive: (state: T) => void) {
  if (!response.ok || !response.body) throw new Error(uiText("实时连接失败，请稍后重试"));
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const {value, done} = await reader.read();
      buffer += decoder.decode(value, {stream: !done});
      for (let boundary = /\r?\n\r?\n/.exec(buffer); boundary; boundary = /\r?\n\r?\n/.exec(buffer)) {
        const event = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const data = event.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
        if (data) receive(JSON.parse(data));
      }
      if (buffer.length > 8 * 1024 * 1024) throw new Error(uiText("实时事件过大，请刷新历史"));
      if (done) break;
    }
  } finally { reader.releaseLock(); }
}
