import {BackgroundTray} from "./background-tray"
import {ConversationQueue} from "./message-queue"
import {VoiceContext,useCodexDictation} from "../voice/use-voice-input"
import {uiText} from "@/shared/i18n"
import {PaneCreation} from "./pane-creation"
import {ConversationHeader, ConversationPaneButtons, ConversationWorkingContext} from "@/shared/ui/conversation-surface"
import {useChatState} from "../runtime/use-chat-state"
import {memo, useContext, useId, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore} from "react"
import {WebSpeechSynthesisAdapter, makeAssistantToolUI, ExportedMessageRepository, MessageNotSentError, type ThreadMessage} from "@assistant-ui/react"
import type {RunFocus} from "@/core/page-protocol"
import {useRunFocus} from "./run-focus"
import {FolderOpen, ChevronDownIcon, PlusIcon, TerminalIcon} from "lucide-react"
import {ConversationPanel, ConversationFeedback, ConversationOccupied, ConversationNotice, ConversationRunIndicator, useConversationRuntime} from "./conversation-panel"
import {TooltipIconButton} from "../components/assistant-ui/elements/tooltip-icon-button"
import {Alert, AlertDescription} from "@/shared/ui/primitives/alert"
import {Button} from "@/shared/ui/primitives/button"
import {Card, CardContent, CardFooter, CardHeader, CardTitle} from "@/shared/ui/primitives/card"
import {Label} from "@/shared/ui/primitives/label"
import {Input} from "@/shared/ui/primitives/input"
import {NativeSelect, NativeSelectOption} from "@/shared/ui/primitives/native-select"
import type {ChatController} from "../runtime/controller"
import {useChatReading} from "../runtime/use-chat-reading"
import {cleanText, convertEntries, mergeEntries, questionDraftKey, type Approval} from "../model/messages"
import {readElicitation} from "../model/approval"
import {ApprovalActions, ElicitationFields} from "./approval-fields"
import {AgentIcon} from "@/entities/conversations/agent-icon"
import {providerLabel, type SessionEditor, ChatControls, ChatProviderPicker, ChatSearch, ChatSessionMenu, ChatStatus} from "./controls"
import {ChatMediaProvider, ChatMessageText, ChatUserImage} from "./media"
import {ChatAttachmentAdapter} from "../runtime/attachments"
import {conversationContext, isGeneralConversationDirectory} from "@/entities/conversations/context"
import {ChatToolFallback, ChatChangeSummary, ChatChangePathsProvider} from "./file-changes"
import {QuestionComposer} from "./questions"
import {ChatUserText} from "./user-message"
import {sendShortcut} from "@/shared/hooks/use-send-shortcut"
import {ComposerMenu} from "./composer-menu"
import {useSessionDirectories} from "./session-directories"
import {ChatExecutionContext, ChatToolGroup, ChatExecutionProvider} from "./tool-activity"
import {ConversationTaskReference} from "./task-reference"
import {HistoryFeedback, HistoryUnavailable} from "./history-feedback"
import {TerminalCreationTools} from "./terminal-launcher"

function ConversationDraftTitle({controller}: {controller: ChatController}) {
  const title = uiText(controller.isNitraAssistant() ? "Bot" : "新建对话");
  return <span title={title}>{title}</span>;
}

function OccupiedConversation({controller, send}: {controller: ChatController; send: () => void}) {
  const state = useChatState(controller, s => ({managing:s.managing, submitting:s.submitting, session:s.session, capabilities:s.capabilities, chat:s.chat}));
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    setRetrying(true); controller.setError("");
    try {
      await controller.poll();
      const latest = controller.getSnapshot();
      if (!latest.chat.blocked && !latest.chat.busy && latest.chat.status !== "unknown" && latest.draft.trim()) send();
    } finally {setRetrying(false);}
  };
  return <ConversationOccupied description={uiText("请先在那边关闭会话，才能在这里继续。")}
    retrying={retrying || state.submitting} forking={state.managing}
    canRetry={!state.chat.busy} canFork={!!state.capabilities.fork && !state.chat.busy && !state.submitting && !state.session?.archived}
    onRetry={() => void retry()} onFork={() => void controller.manage("fork")} />;
}

const readParallelLayout = (root:HTMLElement) => {
  const split = root.hasAttribute("data-workspace-pane")
  const hosted = split || root.hasAttribute("data-workspace-conversation")
  return {
    hosted,
    split,
    zoomed: root.hasAttribute("data-workspace-zoomed"),
    canZoom: root.hasAttribute("data-workspace-can-zoom"),
    canSplitRight: root.hasAttribute("data-workspace-can-split-right"),
    canSplitDown: root.hasAttribute("data-workspace-can-split-down"),
    canSplitLeft: root.hasAttribute("data-workspace-can-split-left"),
    canSplitUp: root.hasAttribute("data-workspace-can-split-up"),
    canClose: split || root.hasAttribute("data-workspace-can-close"),
  }
}
function useParallelLayout(controller: ChatController) {
  const pane = controller.options.pane
  const root = pane?.host || document.documentElement
  const events = pane?.host || window
  const [layout,setLayout] = useState(() => readParallelLayout(root))
  useEffect(() => {
    const update = () => setLayout(readParallelLayout(root))
    events.addEventListener("workhub:parallel-layout",update)
    return () => events.removeEventListener("workhub:parallel-layout",update)
  }, [events,root])
  const command = pane?.command || ((detail: string) => window.dispatchEvent(new CustomEvent("workhub:parallel-command",{detail})))
  return layout.hosted ? {...layout, command} : undefined
}

const CommandTool = makeAssistantToolUI({toolName:uiText("执行命令"),render:ChatToolFallback});
const ChangeTool = makeAssistantToolUI({toolName:uiText("文件修改"),render:ChatToolFallback});
function AssistantLabel(){
  const execution=useContext(ChatExecutionContext);
  if(!execution)return null;
  const {controller}=execution;
  const {provider}=controller.getSnapshot();
  return <div className="chat-agent-label"><AgentIcon decorative size={16} agent={controller.isNitraAssistant()?"nitra-assistant":provider}/>{controller.isNitraAssistant()?"Nitra Bot":controller.isCloud()?"Codex Cloud":providerLabel(provider)}</div>
}
const chatComponents = {AssistantLabel, Text: ChatMessageText, UserText: ChatUserText, UserImage: ChatUserImage, ToolFallback: ChatToolFallback, ToolGroup: ChatToolGroup, AssistantMessageEnd: ChatChangeSummary};

// The workspace owns this stable button and its file-panel controller. Move it
// into working details, returning it before the React slot unmounts.
function ChatFileToggle() {
  const slot = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const button = document.getElementById("toggleConversationFiles");
    const original = button?.parentElement;
    if (!button || !original || !slot.current) return;
    slot.current.append(button);
    return () => {original.append(button);};
  }, []);
  return <span ref={slot} className="chat-file-toggle-slot" />;
}

function ConversationCreationSetup({controller, cloud, terminalMode, onTerminalMode, disabled, children}: {controller: ChatController; cloud: boolean; terminalMode: boolean; onTerminalMode: (enabled: boolean) => void; disabled: boolean; children?: React.ReactNode}) {
  const slot = useRef<HTMLDivElement>(null);
  const canChooseCloud = controller.options.environment === "local" && !controller.isNitraAssistant();
  const canChooseTerminal = controller.options.environment === "local" && !controller.isNitraAssistant();
  useLayoutEffect(() => {
    if (controller.options.pane) return;
    const setup = document.getElementById("sessionCreationSetup");
    const mount = setup?.parentElement;
    if (!setup || !mount || !slot.current) return;
    slot.current.append(setup);
    setup.setAttribute("data-inline-terminal-launcher", "true");
    const chatButton = setup.querySelector<HTMLButtonElement>("#conversationCreationChat");
    const terminalButton = setup.querySelector<HTMLButtonElement>('[data-conversation-kind="terminal"]');
    const cloudButton = setup.querySelector<HTMLButtonElement>("#conversationCreationCloud");
    if (chatButton) {
      chatButton.onclick = () => {
        onTerminalMode(false);
        if (canChooseCloud) controller.selectDraftExecution("local");
      };
    }
    if (terminalButton && canChooseTerminal) {
      terminalButton.onclick = (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (terminalButton.disabled) return;
        onTerminalMode(true);
      };
    }
    if (cloudButton && canChooseCloud) {
      cloudButton.hidden = false;
      cloudButton.onclick = () => {
        onTerminalMode(false);
        controller.selectDraftExecution("cloud");
      };
    }
    return () => {
      setup.removeAttribute("data-codex-cloud");
      setup.removeAttribute("data-inline-terminal-launcher");
      if (chatButton) {
        chatButton.onclick = null;
        chatButton.disabled = false;
        chatButton.setAttribute("aria-pressed", "true");
      }
      if (terminalButton) {
        terminalButton.onclick = null;
        terminalButton.setAttribute("aria-pressed", "false");
      }
      if (cloudButton && canChooseCloud) {
        cloudButton.onclick = null;
        cloudButton.disabled = false;
        cloudButton.hidden = true;
      }
      mount.append(setup);
    };
  }, [controller, canChooseCloud, canChooseTerminal, onTerminalMode]);
  useLayoutEffect(() => {
    const setup = slot.current?.firstElementChild;
    setup?.toggleAttribute("data-codex-cloud", cloud && !terminalMode);
    const chatButton = setup?.querySelector<HTMLButtonElement>("#conversationCreationChat");
    const terminalButton = setup?.querySelector<HTMLButtonElement>('[data-conversation-kind="terminal"]');
    const cloudButton = setup?.querySelector<HTMLButtonElement>("#conversationCreationCloud");
    if (chatButton) {
      chatButton.setAttribute("aria-pressed", String(!cloud && !terminalMode));
      chatButton.disabled = disabled;
    }
    if (terminalButton) {
      terminalButton.setAttribute("aria-pressed", String(terminalMode));
      terminalButton.disabled = disabled || !canChooseTerminal;
    }
    if (cloudButton && canChooseCloud) {
      cloudButton.setAttribute("aria-pressed", String(cloud && !terminalMode));
      cloudButton.disabled = disabled;
    }
  }, [canChooseCloud, canChooseTerminal, cloud, terminalMode, disabled]);
  if (controller.options.pane) return <div className="chat-creation-setup"><PaneCreation controller={controller} cloud={cloud} terminal={terminalMode} setTerminal={onTerminalMode} disabled={disabled}/>{children}</div>
  return <div className="chat-creation-setup"><div ref={slot} />{children}</div>;
}

function CloudEnvironmentField({controller, selected, disabled}: {controller: ChatController; selected: string; disabled: boolean}) {
  const environmentId = useId()
  const [environments, setEnvironments] = useState<{id: string; name: string; shared: boolean}[] | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  /* biome-ignore lint/correctness/useExhaustiveDependencies: A retry counter explicitly re-runs the failed cloud inventory request. */
  useEffect(() => {
    const abort = new AbortController();
    setError("");
    setEnvironments(null);
    void controller.options.request<{id: string; name: string; shared: boolean}[]>("/api/codex/cloud-environments", {signal:abort.signal}).then(rows => {
      if (abort.signal.aborted) return;
      setEnvironments(rows);
      const previous = controller.getSnapshot().cloudEnvironment;
      if (previous && !rows.some(row => row.id === previous)) controller.setCloudEnvironment("");
    }).catch(error => { if (!abort.signal.aborted) setError((error as Error).message); });
    return () => abort.abort();
  }, [controller, retry]);
  return <div className="mt-4 grid w-full max-w-[400px] gap-1.5"><Label htmlFor={environmentId} className="text-xs font-normal text-muted-foreground">{uiText("云端环境")}</Label>
    <NativeSelect id={environmentId} disabled={disabled || !environments?.length} value={environments?.some(row => row.id === selected) ? selected : ""} onChange={event => controller.setCloudEnvironment(event.target.value)}>
      <NativeSelectOption value="">{uiText(error ? "无法读取云端环境" : !environments ? "正在读取云端环境…" : environments.length ? "选择云端环境" : "没有可用的云端环境")}</NativeSelectOption>
      {environments?.map(environment => <NativeSelectOption key={environment.id} value={environment.id}>{environment.shared ? uiText("{0}（工作区共享）", environment.name) : environment.name}</NativeSelectOption>)}
    </NativeSelect>
    {error && <div className="flex items-center gap-2"><p role="alert" className="m-0 text-sm text-destructive">{error}</p><Button type="button" size="xs" variant="outline" onClick={() => setRetry(value => value+1)}>{uiText("重试")}</Button></div>}
  </div>;
}

const ChatRunIndicator = memo(function ChatRunIndicator({controller, portal}: {controller: ChatController; portal: React.RefObject<HTMLElement | null>}) {
  const state = useChatState(controller, s => ({stopping:s.stopping,submitting:s.submitting,chat:{busy:s.chat.busy,status:s.chat.status,external:s.chat.external,notice:s.chat.notice}}));
  if (controller.options.readOnly || (!state.chat.busy && !state.submitting && !state.stopping)) return null;
  const status = runStatus(state);
  const labels = {stopping: uiText("正在停止…"), waiting: uiText("等待你的确认"), starting: uiText("正在连接…"), running: state.chat.external ? uiText("Codex 正在运行…") : uiText("进行中…"), sending: uiText("正在发送…")};
  return <div className="chat-run-status" data-running={status === "running" && !state.chat.external ? true : undefined}><ConversationRunIndicator status={status} label={labels[status]} />{state.chat.notice && <ConversationNotice message={state.chat.notice} portal={portal} />}</div>;
});

function runStatus(state: {stopping:boolean; chat:{status:string;busy:boolean}}) {
  return state.stopping || state.chat.status === "stopping" ? "stopping"
    : state.chat.status === "waiting" ? "waiting"
    : state.chat.status === "starting" ? "starting"
    : state.chat.busy ? "running" : "sending";
}

function ApprovalCard({approval, controller}: {approval: Approval; controller: ChatController}) {
  const state = useSyncExternalStore(controller.subscribe, controller.getViewSnapshot);
  const [error, setError] = useState("");
  const disabled = !!state.connectionFailure || !!state.answering || state.stopping || !state.chat.busy || state.chat.status === "stopping";
  return <Card className="gap-3 py-4">{/* biome-ignore lint/a11y/useKeyWithClickEvents: This form delegates clicks from native buttons; those buttons already generate keyboard activation. */}
    <form data-request-id={approval.id} onSubmit={event => {
    event.preventDefault();
    if (disabled) return;
    setError("");
    const data = new FormData(event.currentTarget);
    const answers: Record<string, string[]> = {};
    for (const q of approval.questions || []) answers[q.id] = [String(data.get(`text:${q.id}`) || "").trim() || String(data.get(`choice:${q.id}`) || "")];
    const decision = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
    if (!decision || approval.redacted) return;
    try { void controller.answer(approval, decision, answers, readElicitation(event.currentTarget, approval.elicitation)); }
    catch (error) { setError((error as Error).message); }
  }} onClick={event => {
    if ((event.target as Element).closest("[data-elicitation-open]")) {
      event.preventDefault();
      if (!disabled && !approval.redacted) void controller.openApprovalURL(approval);
      return;
    }
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-chat-decision]");
    const decision = button?.dataset.chatDecision;
    if (decision && !disabled) { setError(""); void controller.answer(approval, decision, {}); }
  }}>
    <CardHeader className="px-4"><CardTitle>{cleanText(approval.title)}</CardTitle></CardHeader>
    <CardContent className="space-y-3 px-4 py-3">
      {approval.details && <pre className="m-0 max-h-36 overflow-auto whitespace-pre-wrap wrap-anywhere text-xs">{cleanText(approval.details)}</pre>}
      <ElicitationFields elicitation={approval.elicitation} disabled={disabled || approval.redacted} />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {(approval.questions || []).map(q => <fieldset key={q.id} className="m-0 min-w-0 space-y-2 border-0 p-0" disabled={disabled}>
        <legend className="mb-2 text-sm">{q.header} · {q.question}</legend>
        {q.options?.length ? <NativeSelect name={`choice:${q.id}`} aria-label={q.question}><NativeSelectOption value="">{uiText("选择一个回答，或在下方补充")}</NativeSelectOption>{q.options.map(o => <NativeSelectOption key={o.label} value={o.label}>{o.label} · {o.description}</NativeSelectOption>)}</NativeSelect> : null}
        <Input name={`text:${q.id}`} type={q.isSecret ? "password" : "text"} autoComplete="off" aria-label={q.question + uiText("（补充回答）")} placeholder={uiText("输入回答或补充说明")} />
      </fieldset>)}
    </CardContent>
    <CardFooter className="justify-end gap-2 px-4">
      <ApprovalActions approval={approval} disabled={disabled} sending={state.answering === approval.id} />
    </CardFooter>
  </form></Card>;
}

export function ChatPanel({controller, runFocus, openChild}: {controller: ChatController; runFocus?: RunFocus; openChild?: (id:string) => void}) {
  const readOnly = !!controller.options.readOnly;
  const editorRef = useRef<SessionEditor>(null);

  const panel = useRef<HTMLElement>(null);
  const layout = useParallelLayout(controller);
  const [trackProcess, setTrackProcess] = useState<() => void>();
  const [searchOpen, setSearchOpen] = useState(false);
  const [terminalMode, setTerminalMode] = useState(false);
  const [terminalLaunching, setTerminalLaunching] = useState(false);
  const focusComposer = useCallback(() => {
    panel.current?.querySelector<HTMLTextAreaElement>("textarea.aui-composer-input")?.focus();
  }, []);
  const closeSearch = () => {
    setSearchOpen(false); controller.setSearch("");
    panel.current?.querySelector<HTMLButtonElement>('[data-chat-menu-trigger]')?.focus();
  };
  const state = useSyncExternalStore(controller.subscribe, controller.getViewSnapshot);
  const cloud = controller.isCloud();
  const assistantDraft = !state.session && controller.isNitraAssistant();
  const activeTerminalMode = !readOnly && !state.session && !assistantDraft && controller.options.environment === "local" && terminalMode;
  useEffect(() => {
    if (state.session || assistantDraft || controller.options.environment !== "local") setTerminalMode(false);
  }, [state.session, assistantDraft, controller.options.environment]);
  const attachments = useMemo(() => new ChatAttachmentAdapter((name, data) => controller.options.request("/api/chat-attachments", {method: "POST", body: JSON.stringify({name, data})})), [controller]);
  const directories = useSessionDirectories(controller,state.session,state.provider,state.chat.busy || state.submitting);
  const question = !readOnly ? controller.question() : undefined;
  const approvals = state.chat.approvals.filter(a => a !== question);
  const previousQuestion = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (previousQuestion.current && !question) panel.current?.querySelector<HTMLTextAreaElement>(uiText("textarea[aria-label=\"对话消息\"]"))?.focus();
    previousQuestion.current = question?.id;
  }, [question]);
  const entries = useMemo(() => mergeEntries(state.entries, state.chat.entries), [state.entries, state.chat.entries]);
  const messages = useMemo(() => convertEntries(entries, state.chat), [entries, state.chat]);
  // The server owns a linear history. Replacing a local echo must remove its
  // old repository entry rather than retain it as an alternate branch.
  const messageRepository = useMemo(() => ExportedMessageRepository.fromArray(messages), [messages]);
  const voice=useCodexDictation(panel,controller);
  const speech = useMemo(()=>typeof SpeechSynthesisUtterance==="function" && window.speechSynthesis ? new WebSpeechSynthesisAdapter() : undefined,[]);
  const runtime = useConversationRuntime<ThreadMessage>(controller, {
    adapters: {speech,dictation:voice.adapter,...(cloud?{}:{attachments})},
    messageRepository,
    isRunning: state.chat.busy || state.submitting,
    isLoading: state.loading && messages.length === 0,
    hasEarlier: !!state.cursor,
    onLoadEarlier: () => controller.history(true),
    isSendDisabled: !cloud && directories.preparing || !!state.chat.external && (state.chat.busy || state.chat.status === "unknown") || !controller.canSend() || !!state.chat.blocked || state.submitting || !!state.session?.archived || (state.chat.busy && (state.provider === "agy" && state.chat.status !== "running" || !state.capabilities.steer || !state.chat.turn_id || !["running","waiting"].includes(state.chat.status))),
    onNew: async message => {
      reading.latest();
      const body = message.content.filter(p => p.type === "text").map(p => p.text).join("\n");
      const quote=message.metadata?.custom?.quote as {text:string}|undefined;
      const text=quote ? `${quote.text.split(/\r?\n/).map(line=>`> ${line}`).join("\n")}\n\n${body}` : body;
      if(quote&&text.length>32000) {
        const error=uiText("引用和消息合计不能超过 32000 个字符")
        controller.setError(error)
        throw new MessageNotSentError(error)
      }
      const images = [...message.content, ...(message.attachments || []).flatMap(a => a.content)].filter(p => p.type === "image").map(p => p.image);
      controller.draftAttachments = message.attachments || [];
      // The composer returns failed submissions to its draft. Let it own that
      // restoration, then mirror the result below so text is never appended twice.
      try { if (cloud) await controller.send(text, images, false); else await directories.send(text, images); } catch (error) {
        if (!panel.current && !controller.getSnapshot().draft) controller.setDraft(text);
        if (error instanceof MessageNotSentError) throw error;
        controller.setError((error as Error).message);
        throw new MessageNotSentError((error as Error).message);
      }
    },
    onCancel: state.connectionFailure || state.chat.external && state.chat.busy ? undefined : controller.stop,
  });
  const reading = useChatReading(controller, runtime.thread);
  const run = useRunFocus(controller, state, panel, runFocus, focusComposer);
  /* biome-ignore lint/correctness/useExhaustiveDependencies: A restored draft explicitly replays persisted attachments into the composer. */
  useEffect(() => {
    const composer = runtime.thread.composer;
    if (cloud) return;
    for (const attachment of controller.draftAttachments) {
      if (composer.getState().attachments.some(a => a.id === attachment.id)) continue;
      const restored = attachment.content ? {id: attachment.id, type: attachment.type, name: attachment.name, contentType: attachment.contentType, content: attachment.content} : attachment.file;
      if (restored) void composer.addAttachment(restored).catch(error => controller.setError((error as Error).message));
    }
    if(controller.draftQuote!==composer.getState().quote) composer.setQuote(controller.draftQuote);
    let previousAttachments = composer.getState().attachments;
    const unsubscribe = composer.subscribe(() => {
      const draft = composer.getState();
      if(controller.draftQuote!==draft.quote){
        controller.draftQuote=draft.quote;
        controller.attachmentsChanged();
      }
      if (draft.submission || controller.getSnapshot().submitting) return;
      if (draft.attachments.length === previousAttachments.length && draft.attachments.every((item, index) => item === previousAttachments[index])) return;
      previousAttachments = draft.attachments;
      controller.draftAttachments = draft.attachments;
      controller.attachmentsChanged();
    });
    const unsubscribeErrors = composer.unstable_on("attachmentAddError", event => controller.setError(event.message));
    return () => { unsubscribe(); unsubscribeErrors(); };
  }, [controller, runtime, cloud, state.draftRestore]);
  const path = (state.chat.busy ? state.chat.context?.cwd : directories.cwd) || state.context?.cwd || state.session?.cwd || directories.target.cwd || "";
  const displayPath = isGeneralConversationDirectory(path) ? uiText("普通对话") : path;
  const context = conversationContext(path, controller.options.overview, state.session?.primary_project_id || directories.target.project_id);
  const additionalDirectories = state.chat.context?.additional_directories || state.context?.additional_directories || state.session?.additional_directories || [];
  const changePaths = useMemo(() => ({cwd: path, additionalDirectories,
    projectRoots: controller.options.overview?.projects.flatMap(project => [project.path, ...project.worktrees.map(tree => tree.path)]) || [],
  }), [path, additionalDirectories, controller.options.overview]);
  const occupied = !readOnly && !!state.session && (state.chat.status === "conflict" || /占用|终端|客户端|写入锁|active writer|another app/i.test(state.chat.blocked || ""));
  const status = occupied ? undefined : state.chat.blocked;
  const notice = !occupied && state.chat.notice && (readOnly || (!state.chat.busy && !state.submitting && !state.stopping)) ? state.chat.notice : undefined;
  const feedback = (occupied || state.nativeResumeNotice || state.draftNotice || status || notice || state.chat.retrying || state.chat.can_handoff || state.error || state.chat.error) &&
    <ConversationFeedback messages={[status, state.nativeResumeNotice, state.draftNotice, state.chat.retrying]} error={state.error || (!occupied ? state.chat.error : undefined)}>
      {occupied && <OccupiedConversation controller={controller} send={() => runtime.thread.composer.send()} />}
      {notice && <ConversationNotice message={notice} portal={panel} />}
      {state.capabilities.handoff && state.chat.can_handoff && !state.chat.busy && <Button type="button" size="sm" variant="outline" disabled={state.submitting} onClick={() => void controller.handoff()}>{uiText("在这里继续（等终端本轮结束）")}</Button>}
    </ConversationFeedback>;
  const terminal = state.terminal;
  const showDirectoryPicker = !state.session && !!(controller.options.pane || document.getElementById("sessionBrowserDirectoryChoices"));
  const draftDirectoryName = !state.session && path && !isGeneralConversationDirectory(path) ? path.split(/[\\/]/).filter(Boolean).at(-1) : undefined;
  const contextSummary = state.session && !context.project ? undefined : (context.project || context.branch || draftDirectoryName) ? <>
    <span className="chat-workspace-project" title={context.project}><span>{context.project || draftDirectoryName || uiText("工作目录")}</span></span>
    {context.branch && <span className="chat-workspace-branch" title={uiText("分支 · {0}", context.branch)}><span>{context.branch}</span></span>}
  </> : <span className="chat-workspace-project" title={uiText("默认目录（无需项目）")}><span>{uiText("默认目录")}</span></span>;
  const contextTitle = [context.project || draftDirectoryName || (context.branch ? uiText("工作目录") : ""), context.branch].filter(Boolean).join(" · ") || (!state.session ? uiText("默认目录") : "");
  const workingDetails = <ConversationWorkingContext trigger={contextSummary} triggerTitle={contextTitle || undefined} header={directories.header}>
    {directories.context}
    {controller.options.pane ? path && !directories.suggestions.roots.length &&
      <Button type="button" variant="ghost" size="sm" onClick={controller.options.pane.files}><FolderOpen />{uiText("查看文件")}</Button>
      : <ChatFileToggle />}
    <div className="chat-context-footer">
      <div className="chat-context-footer-row">
        <details className="chat-context-meta">
          <summary><span>{controller.options.environmentName || (controller.options.environment === "local" ? uiText("本机") : controller.options.environment)}</span><span aria-hidden="true">·</span><span>{uiText("会话信息")}</span><ChevronDownIcon aria-hidden="true" /></summary>
          <dl className="chat-context-facts grid gap-2 text-xs">
            <dt>{uiText("执行环境")}</dt><dd>{controller.options.environmentName || (controller.options.environment === "local" ? uiText("本机") : controller.options.environment)}</dd>
            <dt>{uiText("项目")}</dt><dd>{context.projectID && controller.options.openProject ? <button type="button" className="chat-workspace-link" aria-label={uiText("打开项目详情：{0}", context.project)} onClick={() => context.projectID && controller.options.openProject?.(context.projectID,path)}>{context.project}</button> : context.project || uiText("工作目录")}</dd>
            {context.branch && <><dt>{uiText("分支")}</dt><dd>{context.branch}</dd></>}
            <dt>{state.chat.busy ? uiText("运行目录") : uiText("工作目录")}</dt><dd><code className="chat-workspace-path">{displayPath || uiText("普通对话")}</code></dd>
            <dt>{uiText("目录类型")}</dt><dd>{context.kind}</dd>
            {additionalDirectories.length > 0 && <><dt>{uiText("额外工作目录")}</dt><dd>{additionalDirectories.map(directory => <code key={directory} className="chat-context-directory">{directory}</code>)}</dd></>}
          </dl>
        </details>
        {!readOnly && state.session && <Button type="button" size="xs" variant="outline" className="chat-workspace-resume" disabled={!state.session.available} onClick={() => void controller.resume()}><TerminalIcon aria-hidden="true" />{uiText("在终端继续")}</Button>}
      </div>
      {(state.session || state.submitting || state.chat.blocked || state.chat.status !== "idle") && <ChatStatus controller={controller} />}
      {readOnly && <div className="flex items-center gap-2"><ChatControls controller={controller} portal={panel} managedDirectories={directories.managed} />{state.session && <Button type="button" variant="ghost" size="sm" data-session-action="global-resume" data-session={state.session.id} onClick={() => void controller.resume()} disabled={!state.session.available}>{uiText("在终端继续 ↗")}</Button>}</div>}
    </div>
  </ConversationWorkingContext>;
  return <VoiceContext.Provider value={voice}><ChatMediaProvider controller={controller} entries={entries}><ChatChangePathsProvider value={changePaths}>
    <ChatExecutionProvider value={{controller, review:run.review, openChild}}>
    <ConversationPanel runtime={runtime} panelRef={panel} reading={reading}
      header={<ConversationHeader title={state.session ? state.session.name || uiText("未命名对话") : <ConversationDraftTitle controller={controller} />} titleID={controller.options.pane ? controller.options.pane.host.id+"-title" : "assistantChatTitle"} titleHint={state.session?.name}
        actions={<>
            {(state.session || state.submitting || state.chat.blocked || state.chat.status !== "idle") && <ChatStatus controller={controller} />}
            {!readOnly && state.session && controller.options.newConversation && <TooltipIconButton tooltip={uiText("新建对话")} aria-label={uiText("新建对话")} onClick={controller.options.newConversation}><PlusIcon /></TooltipIconButton>}
            {!cloud && !readOnly && !controller.isNitraAssistant() && isGeneralConversationDirectory(path) && directories.link}
            {!cloud && !assistantDraft && !showDirectoryPicker && workingDetails}
            <ChatSessionMenu layout={layout} onTrack={trackProcess} editorRef={editorRef} controller={controller} portal={panel} onSearch={() => setSearchOpen(true)} />
            {layout?.split && <ConversationPaneButtons {...layout} />}
        </>}
        context={!assistantDraft && cloud ? <span className="chat-workspace-project">{"Codex Cloud" + (state.session?.cloud_environment ? " · " + state.session.cloud_environment : "")}</span> : undefined}>
        {!cloud && directories.dialog}
        {state.session && <ChatSearch controller={controller} container={reading.container} open={searchOpen} onClose={closeSearch} />}
      </ConversationHeader>}
      onKeyDownCapture={event => {
        if (event.target instanceof HTMLTextAreaElement && event.target.getAttribute("aria-expanded")==="true") return;
        if (state.chat.busy && state.capabilities.steer && event.key==="Enter" && (sendShortcut() === "enter" || event.ctrlKey || event.metaKey) && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && event.target instanceof HTMLTextAreaElement && event.target.closest(".aui-composer-root")) {event.preventDefault();event.stopPropagation();runtime.thread.composer.send();}
      }}
      onChange={event => {
        if (event.target instanceof HTMLTextAreaElement && event.target.closest(".aui-composer-root")) controller.setDraft(event.target.value);
      }}
      beforeThread={<>{run.feedback}<CommandTool/><ChangeTool/><ConversationTaskReference controller={controller} />{state.historyError && <HistoryFeedback error={state.historyError} code={state.historyErrorCode} running={state.chat.busy} provider={state.provider} loading={state.loading} hasMessages={messages.length > 0} onRetry={() => void controller.history(!!state.historyErrorOlder)} />}</>}
      thread={{
        dockComposer: !!state.session || assistantDraft,
        composerAfter: !readOnly && !state.session && !assistantDraft && !cloud && !activeTerminalMode && controller.options.pane && <>{directories.choice}{directories.creation}</>,
        emptyState: state.historyError ? <HistoryUnavailable /> : !readOnly && !state.session && <ConversationCreationSetup controller={controller} cloud={cloud} terminalMode={activeTerminalMode} onTerminalMode={setTerminalMode} disabled={state.submitting || terminalLaunching}>
          {!cloud && !activeTerminalMode && !assistantDraft && !controller.options.pane && directories.creation}
          {activeTerminalMode && <TerminalCreationTools controller={controller} projectId={directories.target.project_id} cwd={directories.target.cwd} disabled={state.submitting} onBusyChange={setTerminalLaunching} />}
          {!activeTerminalMode && state.cloudEnvironment !== undefined && <CloudEnvironmentField controller={controller} selected={state.cloudEnvironment} disabled={state.submitting} />}
        </ConversationCreationSetup>,
        composerStatus: !readOnly && !activeTerminalMode && <>{!cloud && !occupied && !question && !state.session?.archived && <ComposerMenu editorRef={editorRef} panel={panel} controller={controller} directories={directories} path={path} />}{!cloud && state.session && !state.session.archived && <><ConversationQueue controller={controller} send={directories.send}/>{controller.options.environment === "local" && <BackgroundTray setTrackProcess={setTrackProcess} key={state.session.id} session={state.session.id} controller={controller}/>}</>}<div className="chat-composer-status">{feedback}<ChatRunIndicator controller={controller} portal={panel} /></div></>,
        composerLeadingControls: !activeTerminalMode && <ChatProviderPicker controller={controller} onSelect={focusComposer} />, components: chatComponents,
        autoFocus: !!controller.options.focusComposer && !readOnly && !activeTerminalMode && !state.session && !document.documentElement.hasAttribute("data-workspace-inactive"), readOnly,
        composer: occupied || activeTerminalMode ? null : question ? <QuestionComposer key={questionDraftKey(question, state.chat.id)} approval={question} controller={controller} /> : undefined,
        composerControls: cloud || activeTerminalMode ? undefined : <ChatControls controller={controller} portal={panel} managedDirectories={directories.managed} />,
      }}
      composerRunning={runStatus(state) === "running" && !state.chat.external}
      composerInput={{placeholder: uiText(run.historical ? "发送消息将开始新一轮…" : state.session ? "补充说明、询问进展，或交代下一步…" : controller.isNitraAssistant() ? "询问项目、分支或工作树状态…" : "描述你要完成的任务…")}}
      composerPrediction={!readOnly && state.provider === "codex" && !state.submitting && !state.chat.busy && !state.chat.external && !state.session?.archived && !state.chat.blocked && state.chat.status === "completed" && state.chat.prediction?.source_turn_id === state.chat.turn_id && entries.at(-1)?.turn_id === state.chat.turn_id ? state.chat.prediction : undefined}
      onDismissPrediction={controller.dismissPrediction}
      afterThread={<>
      {readOnly && (terminal?.waiting || !!terminal?.confirmations?.length) && <Alert className="max-h-[40%] shrink-0 overflow-y-auto rounded-none" role="alert"><AlertDescription>
        <p>{uiText("终端有待确认事项，请在原终端处理。")}{!terminal.connected && uiText("连接已断开，以下提示尚未核实。")}</p>
        {terminal.confirmations?.map(item => <div key={item.id} className="space-y-2"><strong>{cleanText(item.title)}</strong>{item.details && <pre className="whitespace-pre-wrap wrap-anywhere">{cleanText(item.details)}</pre>}{item.questions?.map(q => <p key={q.id}>{cleanText(q.header)} · {cleanText(q.question)}{q.options?.map(o => <span key={o.label} className="block">{cleanText(o.label)} · {cleanText(o.description)}</span>)}</p>)}</div>)}
      </AlertDescription></Alert>}
      {!readOnly && approvals.length > 0 && <div className="max-h-[40%] shrink-0 space-y-2 overflow-y-auto border-t p-4" aria-live="polite">{approvals.map(a => <ApprovalCard key={a.id} approval={a} controller={controller} />)}</div>}
</>}
      feedback={readOnly && feedback} />
    </ChatExecutionProvider>
  </ChatChangePathsProvider></ChatMediaProvider></VoiceContext.Provider>;
}
