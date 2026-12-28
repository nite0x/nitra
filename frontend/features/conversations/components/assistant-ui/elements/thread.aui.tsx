import {ComposerActivityBorder} from "@/entities/conversations/composer-activity-border"
import {uiText} from "@/shared/i18n"
import {useSendShortcut} from "@/shared/hooks/use-send-shortcut"
import {useVoiceInput} from "../../../voice/use-voice-input"
"use client";

import {ComposerAddAttachment, ComposerAttachments, UserMessageAttachments} from "./attachment.aui"
import {File, getFileHref} from "./file"
import {ThreadFollowupSuggestions} from "./follow-up-suggestions.aui"
import {Image} from "./image"
import {RetainedMessageRoot} from "./message-body"
import {MarkdownText} from "./markdown-text"
import {ToolFallback} from "./tool-fallback.aui"
import {ToolGroupContent, ToolGroupRoot, ToolGroupTrigger} from "./tool-group.aui"
import {TooltipIconButton} from "./tooltip-icon-button"
import {Button} from "@/shared/ui/primitives/button"
import {Skeleton} from "@/shared/ui/primitives/skeleton"
import {cn} from "@/shared/lib/utils"
import {SelectionToolbarPrimitive, unstable_useComposerInputHistory as useInputHistory, ActionBarMorePrimitive, ActionBarPrimitive, AuiIf, type AssistantState, BranchPickerPrimitive, ComposerPrimitive, ErrorPrimitive, groupPartByType, MessagePrimitive, SuggestionPrimitive, ThreadPrimitive, type FileMessagePartComponent, type ImageMessagePartComponent, type TextMessagePartComponent, type ToolCallMessagePartComponent, useAuiState, useAui} from "@assistant-ui/react"
import {Volume2Icon, XIcon, ArrowDownIcon, ArrowRightIcon, AudioLinesIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon, CopyIcon, DownloadIcon, MicIcon, LoaderCircleIcon, MoreHorizontalIcon, PencilIcon, PhoneIcon, RefreshCwIcon, SquareIcon, PlayIcon, ThumbsDownIcon, ThumbsUpIcon} from "lucide-react"
import {useLayoutEffect, useId, createContext, useContext, useRef, type ComponentType, type FC, type PropsWithChildren, type ReactNode} from "react"

export type ThreadGroupPart = MessagePrimitive.GroupedParts.GroupPart;

const shouldShowComposerResume = (s: AssistantState) =>
  !!s.thread.canResume && s.composer.type === "thread" && s.composer.isEmpty;

/**
 * Optional component overrides for the thread. `AssistantMessage` and
 * `Welcome` replace whole sections; the remaining slots override how the
 * assistant message renders tool calls and part groups. Tool UIs registered
 * by name (toolkit `render`, `useAssistantDataUI`) take precedence over
 * `ToolFallback`. Subagents use the same execution details as other calls.
 */
export type ThreadComponents = {
  Text?: ComponentType;
  UserText?: TextMessagePartComponent;
  UserImage?: ImageMessagePartComponent;
  AssistantMessage?: ComponentType | undefined;
  AssistantLabel?: ComponentType;
  AssistantMessageEnd?: ComponentType | undefined;
  Welcome?: ComponentType | undefined;
  ToolFallback?: ToolCallMessagePartComponent | undefined;
  ToolGroup?:
    | ComponentType<PropsWithChildren<{ group: ThreadGroupPart }>>
    | undefined;
};

const messageGroupBy = groupPartByType({
  "tool-call": ["group-tool"],
  "standalone-tool-call": [],
});

export type ThreadProps = {
  /** Use null to hide the composer while keeping its status visible. */
  composer?: ReactNode;
  composerAfter?: ReactNode;
  composerStatus?: ReactNode;
  composerControls?: ReactNode;
  composerLeadingControls?: ReactNode;
  components?: ThreadComponents | undefined;
  autoFocus?: boolean | undefined;
  managedScroll?: boolean | undefined;
  readOnly?: boolean | undefined;
  dockComposer?: boolean;
  emptyState?: ReactNode;
};

const EMPTY_COMPONENTS: ThreadComponents = {};

const ThreadComponentsContext =
  createContext<ThreadComponents>(EMPTY_COMPONENTS);

// Startup exposes a loading placeholder thread; keep its welcome visible.
const isNewChatView = (s: AssistantState) =>
  s.thread.messages.length === 0 &&
  (!s.thread.isLoading || s.threads.isLoading);

// A switched thread that is still fetching its history: skeleton, not welcome.
const isHistoryLoadingView = (s: AssistantState) =>
  s.thread.messages.length === 0 &&
  s.thread.isLoading &&
  !s.thread.isDisabled &&
  !s.threads.isLoading;

const ThreadHistorySkeleton: FC<{className?: string}> = ({className}) => (
  <div
    data-slot="aui_thread-history-skeleton"
    role="status"
    className={cn("animate-in fade-in fill-mode-both flex flex-col gap-y-6 [animation-delay:150ms] [animation-duration:200ms]", className)}
  >
    <span className="sr-only">{uiText("正在读取历史…")}</span>
    <Skeleton className="ml-auto h-9 w-2/5 rounded-lg motion-reduce:animate-none" />
    <div className="flex flex-col gap-y-2">
      <Skeleton className="h-4 w-11/12 motion-reduce:animate-none" />
      <Skeleton className="h-4 w-4/5 motion-reduce:animate-none" />
      <Skeleton className="h-4 w-3/5 motion-reduce:animate-none" />
    </div>
    <Skeleton className="ml-auto h-9 w-1/3 rounded-lg motion-reduce:animate-none" />
    <div className="flex flex-col gap-y-2">
      <Skeleton className="h-4 w-10/12 motion-reduce:animate-none" />
      <Skeleton className="h-4 w-2/3 motion-reduce:animate-none" />
    </div>
  </div>
);

export const Thread: FC<ThreadProps> = ({
  components = EMPTY_COMPONENTS,
  composer,
  composerAfter,
  composerStatus,
  composerControls,
  composerLeadingControls,
  autoFocus = true,
  managedScroll = false,
  readOnly = false,
  dockComposer = false,
  emptyState,
}) => {
  const isEmpty = useAuiState(isNewChatView);

  return (
    <ThreadComponentsContext.Provider value={components}>
      <ThreadRoot composerAfter={composerAfter} composer={composer} composerStatus={composerStatus} composerControls={composerControls} composerLeadingControls={composerLeadingControls} isEmpty={isEmpty} autoFocus={autoFocus} managedScroll={managedScroll} readOnly={readOnly} dockComposer={dockComposer} emptyState={emptyState} />
    </ThreadComponentsContext.Provider>
  );
};

const ThreadRoot: FC<ThreadProps & {isEmpty: boolean; autoFocus: boolean}> = ({
  composer,
  composerAfter,
  composerStatus,
  composerControls,
  composerLeadingControls,
  isEmpty,
  autoFocus,
  managedScroll,
  readOnly,
  dockComposer,
  emptyState,
}) => {
  const { Welcome = ThreadWelcome } = useContext(ThreadComponentsContext);
  const quoteTarget=useId();
  const docked = !isEmpty || dockComposer;
  const footer = useRef<HTMLDivElement>(null)
  const previous = useRef<number | undefined>(undefined)
  useLayoutEffect(()=>{
    const node=footer.current
    if(!node)return
    const top=node.getBoundingClientRect().top
    if(!docked) previous.current=top
    else if(previous.current!==undefined){
      const dy=previous.current-top
      previous.current=undefined
      if(dy<0&&node.animate&&!window.matchMedia("(prefers-reduced-motion: reduce)").matches)node.animate([{transform:"translateY("+dy+"px)"},{transform:"translateY(0)"}],{duration:240,easing:"ease-out"})
    }
  },[docked])
  const showComposer = !readOnly && composer !== null;

  return (
    <ThreadPrimitive.Root
      className="aui-root aui-thread-root flex h-full flex-col"
      style={{
        ["--thread-max-width" as string]: "var(--conversation-content-width, 820px)",
        ["--composer-bg" as string]:
          "color-mix(in oklab, var(--color-muted) 30%, transparent)",
        ["--composer-radius" as string]: "var(--nitra-radius-lg)",
        ["--composer-padding" as string]: "8px",
      }}
    >
      {showComposer && <SelectionToolbarPrimitive.Root className="nitra-quote-toolbar">
        <SelectionToolbarPrimitive.Quote onClick={()=>requestAnimationFrame(()=>document.getElementById(quoteTarget)?.querySelector("textarea")?.focus())}>
          {uiText("引用")}
        </SelectionToolbarPrimitive.Quote>
      </SelectionToolbarPrimitive.Root>}
      <ThreadPrimitive.Viewport
        turnAnchor="bottom"
        {...(managedScroll ? {autoScroll: false, scrollToBottomOnInitialize: false, scrollToBottomOnRunStart: false, scrollToBottomOnThreadSwitch: false} : {})}
        data-slot="aui_thread-viewport"
        className={cn("relative flex flex-1 flex-col overflow-x-auto overflow-y-scroll", !managedScroll && "scroll-smooth")}
      >
        <div
          className={cn(
            "mx-auto flex w-full max-w-(--thread-max-width) flex-1 flex-col px-(--conversation-content-gutter,16px) pt-(--conversation-content-gutter,16px)",
            !docked && "justify-center",
          )}
        >
          <AuiIf condition={isNewChatView}>
            {readOnly && !emptyState ? <p className="text-center text-sm text-muted-foreground">{uiText("此对话尚无已保存的消息或命令记录。")}</p> : (
              <div className={cn("conversation-start", dockComposer && "flex flex-1 flex-col")}>{emptyState || <Welcome />}</div>
            )}
          </AuiIf>
          <AuiIf condition={isHistoryLoadingView}>
            <ThreadHistorySkeleton className={dockComposer ? "grow" : undefined} />
          </AuiIf>

          <ThreadLoadEarlier />

          <div
            data-slot="aui_message-group"
            className={cn("mb-6 flex flex-col gap-y-5 empty:hidden", !isEmpty && !readOnly && "mt-auto")}
          >
            <ThreadPrimitive.Messages>
              {() => <ThreadMessage />}
            </ThreadPrimitive.Messages>
          </div>

          <ThreadPrimitive.ViewportFooter
            ref={footer} id={quoteTarget}
            className={cn(
              "aui-thread-viewport-footer relative flex flex-col gap-2 overflow-visible pb-6",
              docked &&
                "sticky bottom-0 rounded-t-(--composer-radius)",
            )}
          >
            <ThreadScrollToBottom behavior={managedScroll ? "instant" : undefined} />
            <ComposerPrimitive.TriggerPopoverRoot>
              {composerStatus}
              {showComposer && !composer && <ThreadFollowupSuggestions />}
              {showComposer && (composer ?? <Composer autoFocus={autoFocus} controls={composerControls} leadingControls={composerLeadingControls} />)}
            </ComposerPrimitive.TriggerPopoverRoot>
            {isEmpty && composerAfter}
            {/* An empty suggestions wrapper still adds a footer gap and shifts
                the centered composer when the first character removes it. */}
            <AuiIf condition={(s) => showComposer && !composer && isNewChatView(s) && s.composer.isEmpty && s.thread.suggestions.length > 0}>
              <ThreadSuggestions />
            </AuiIf>
          </ThreadPrimitive.ViewportFooter>
        </div>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  );
};

const ThreadMessage: FC = () => {
  const { AssistantMessage: AssistantMessageComponent = AssistantMessage } =
    useContext(ThreadComponentsContext);
  const role = useAuiState((s) => s.message.role);
  const isEditing = useAuiState((s) => s.message.composer.isEditing);
  const isSpoken = useAuiState((s) => s.message.metadata.modality === "voice");

  if (isEditing) return <EditComposer />;
  if (isSpoken) return <SpokenMessage />;
  if (role === "user") return <UserMessage />;
  return <AssistantMessageComponent />;
};

type VoiceRunPosition = "single" | "start" | "middle" | "end";

const useVoiceRunPosition = (): VoiceRunPosition =>
  useAuiState((s) => {
    const before =
      s.thread.messages[s.message.index - 1]?.metadata.modality === "voice";
    const after =
      s.thread.messages[s.message.index + 1]?.metadata.modality === "voice";
    if (before) return after ? "middle" : "end";
    return after ? "start" : "single";
  });

const SpokenText: TextMessagePartComponent = ({ text }) => (
  <p className="aui-spoken-message-text m-0">{text}</p>
);

const SpokenMessage: FC = () => {
  const role = useAuiState((s) => s.message.role);
  const position = useVoiceRunPosition();
  const isSpeaking = useAuiState(
    (s) =>
      s.message.role === "assistant" && s.message.status?.type === "running",
  );
  const opensExchange = position === "start" || position === "single";

  return (
    <MessagePrimitive.Root
      data-slot="aui_spoken-message-root"
      data-role={role}
      data-voice-run={position}
      className={cn(
        "aui-spoken-message bg-muted/40 mx-2 px-3 py-1.5 [contain-intrinsic-size:auto_48px] [content-visibility:auto]",
        position === "single" && "rounded-lg py-2",
        position === "start" && "rounded-t-lg pt-2",
        position === "middle" && "-mt-6",
        position === "end" && "-mt-6 rounded-b-lg pb-2",
      )}
    >
      {opensExchange && (
        <div
          data-slot="aui_spoken-exchange-header"
          className="text-muted-foreground mb-1.5 flex items-center gap-1.5 text-xs"
        >
          <PhoneIcon className="size-3" aria-hidden />
          <span>Voice conversation</span>
        </div>
      )}
      <div
        data-slot="aui_spoken-message-content"
        className="text-foreground flex items-start gap-2 text-sm leading-relaxed"
      >
        <span className="text-muted-foreground mt-1 shrink-0" aria-hidden>
          {role === "user" ? (
            <MicIcon className="size-3.5" />
          ) : (
            <AudioLinesIcon className="size-3.5" />
          )}
        </span>
        <span className="sr-only">
          {role === "user" ? "You said" : "Assistant said"}
        </span>
        <div className="min-w-0 flex-1 wrap-break-word">
          <MessagePrimitive.Parts components={{ Text: SpokenText }} />
          {isSpeaking && (
            <span
              data-slot="aui_spoken-message-indicator"
              role="status"
              className="text-muted-foreground ms-1 animate-pulse font-sans"
              aria-label="Assistant is speaking"
            >
              ●
            </span>
          )}
        </div>
        <SpokenActionBar />
      </div>
    </MessagePrimitive.Root>
  );
};

const SpokenActionBar: FC = () => {
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="always"
      className="aui-spoken-action-bar text-muted-foreground flex shrink-0 gap-1"
    >
      <ActionBarPrimitive.Copy asChild>
        <TooltipIconButton tooltip={uiText("复制")} className="size-6">
          <AuiIf condition={(s) => s.message.isCopied}>
            <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />
          </AuiIf>
          <AuiIf condition={(s) => !s.message.isCopied}>
            <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />
          </AuiIf>
        </TooltipIconButton>
      </ActionBarPrimitive.Copy>
    </ActionBarPrimitive.Root>
  );
};

const ThreadLoadEarlier: FC = () => {
  const visible = useAuiState(
    (s) => s.thread.hasEarlier || s.thread.isLoadingEarlier,
  );
  const loading = useAuiState((s) => s.thread.isLoadingEarlier);

  return visible ? (
    <div
      role="status"
      data-slot="aui_thread-load-earlier"
      className="aui-thread-load-earlier text-muted-foreground mb-6 self-center text-xs"
    >
      <ThreadPrimitive.LoadEarlier className={cn(loading && "shimmer motion-reduce:animate-none")}>
        {loading ? uiText("正在加载更早记录…") : uiText("向上滚动自动加载更早记录")}
      </ThreadPrimitive.LoadEarlier>
    </div>
  ) : null;
};

const ThreadScrollToBottom: FC<{behavior?: ScrollBehavior}> = ({ behavior }) => {
  return (
    <ThreadPrimitive.ScrollToBottom asChild behavior={behavior}>
      <TooltipIconButton
        tooltip={uiText("滚动到底部")}
        variant="outline"
        className="aui-thread-scroll-to-bottom dark:border-border dark:bg-background dark:hover:bg-accent absolute -top-12 z-10 self-center rounded-full p-4 disabled:invisible"
      >
        <span className="chat-unread-hint absolute end-full me-1 whitespace-nowrap rounded-md bg-background px-2 py-1 text-xs text-primary shadow-sm">{uiText("有新内容")}</span>
        <ArrowDownIcon />
      </TooltipIconButton>
    </ThreadPrimitive.ScrollToBottom>
  );
};

const ThreadWelcome: FC = () => {
  return (
    <div className="aui-thread-welcome-root mb-6 flex flex-col">
      <p className="conversation-welcome-title aui-thread-welcome-message-inner fade-in slide-in-from-bottom-1 animate-in fill-mode-both duration-200">{uiText("想完成什么？")}</p>
    </div>
  );
};

const ThreadSuggestions: FC = () => {
  return (
    <div className="aui-thread-welcome-suggestions flex w-full flex-col">
      <ThreadPrimitive.Suggestions>
        {() => <ThreadSuggestionItem />}
      </ThreadPrimitive.Suggestions>
    </div>
  );
};

const ThreadSuggestionItem: FC = () => {
  return (
    <div className="aui-thread-welcome-suggestion-display fade-in slide-in-from-bottom-2 animate-in fill-mode-both duration-200">
      <SuggestionPrimitive.Trigger send asChild>
        <button
          type="button"
          className="aui-thread-welcome-suggestion group hover:bg-foreground/[0.03] focus-visible:ring-ring/50 flex w-full items-baseline gap-2.5 rounded-md px-2 py-2 text-start text-sm transition-colors outline-none focus-visible:ring-1 motion-reduce:transition-none"
        >
          <span
            aria-hidden
            className="text-muted-foreground/60 group-hover:text-foreground font-mono text-xs transition-colors motion-reduce:transition-none"
          >
            {">"}
          </span>
          <span className="min-w-0 flex-1 truncate">
            <SuggestionPrimitive.Title className="aui-thread-welcome-suggestion-text-1 text-foreground" />{" "}
            <SuggestionPrimitive.Description className="aui-thread-welcome-suggestion-text-2 text-muted-foreground empty:hidden" />
          </span>
        </button>
      </SuggestionPrimitive.Trigger>
    </div>
  );
};

export const Composer: FC<{
  running?: boolean;
  autoFocus: boolean;
  controls?: ReactNode;
  leadingControls?: ReactNode;
  input?: {placeholder?: string; "aria-label"?: string; maxLength?: number};
  prediction?: {source_turn_id: string; text: string};
  onDismissPrediction?: () => void;
}> = ({ running, autoFocus, controls, leadingControls, input, prediction, onDismissPrediction }) => {
  const aui = useAui();
  const empty = useAuiState(s => s.composer.text.length === 0 && s.composer.attachments.length === 0);
  const shortcut = useSendShortcut();
  const root = useRef<HTMLFormElement>(null);
  const voice = useVoiceInput();
  const history = useInputHistory();
  const suggestion = empty && !voice.active ? prediction?.text : undefined;
  const acceptPrediction = () => {
    if (!suggestion) return;
    onDismissPrediction?.();
    aui.composer.setText(suggestion);
    root.current?.querySelector("textarea")?.focus();
  };
  return (
    <ComposerPrimitive.Root ref={root} className="aui-composer-root relative flex w-full flex-col" onSubmitCapture={event => {if (voice.active) event.preventDefault();}}
      onKeyDownCapture={event => {
        if (!suggestion || !(event.target instanceof HTMLTextAreaElement) || event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === "Tab") { event.preventDefault(); event.stopPropagation(); acceptPrediction(); }
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onDismissPrediction?.(); }
      }}>
      <ComposerPrimitive.AttachmentDropzone asChild>
        <div
          data-slot="aui_composer-shell"
          className="border-foreground/10 focus-within:border-foreground/25 data-[dragging=true]:border-ring flex w-full cursor-text flex-col gap-2 rounded-(--composer-radius) border bg-(--composer-bg) p-(--composer-padding) transition-[border-color] data-[dragging=true]:border-dashed data-[dragging=true]:bg-[color-mix(in_oklab,var(--color-accent)_50%,var(--color-background))]"
        >
          <ComposerActivityBorder active={!!running} />
          <ComposerPrimitive.Quote className="nitra-composer-quote">
            <ComposerPrimitive.QuoteText/>
            <ComposerPrimitive.QuoteDismiss aria-label={uiText("取消引用")}><XIcon size={14}/></ComposerPrimitive.QuoteDismiss>
          </ComposerPrimitive.Quote>
          <ComposerAttachments />
          <ComposerPrimitive.Input
            {...input}
            {...history}
            placeholder={suggestion || input?.placeholder || uiText("补充说明、询问进展，或交代下一步…")}
            submitMode={shortcut}
            title={shortcut === "enter" ? uiText("Enter 发送；Shift+Enter 换行") : uiText("Ctrl+Enter 或 ⌘+Enter 发送；Enter 换行")}
            maxLength={input?.maxLength ?? 32000}
            addAttachmentOnPaste
            className="aui-composer-input caret-primary placeholder:text-muted-foreground/60 max-h-48 w-full resize-none bg-transparent px-2.5 py-1 text-base leading-6 outline-none"
            rows={1}
            autoFocus={autoFocus}
            enterKeyHint="send"
            aria-label={input?.["aria-label"] || uiText("对话消息")}
            aria-description={suggestion ? uiText("下一句建议：{0}。按 Tab 接受为草稿，按 Esc 忽略。", suggestion) : undefined}
            disabled={voice.active || undefined}
          />
          {voice.active && <p role="status" className="px-2.5 text-xs text-muted-foreground">{voice.state === "connecting" ? uiText("正在连接 Codex 语音…") : voice.state === "finishing" ? uiText("正在完成转写…") : uiText("正在听写，点击停止后可编辑并发送。")}</p>}
          {voice.error && <p role="alert" className="px-2.5 text-xs text-destructive">{voice.error}</p>}
          <ComposerAction controls={controls} leadingControls={leadingControls} voice={voice} />
        </div>
      </ComposerPrimitive.AttachmentDropzone>
    </ComposerPrimitive.Root>
  );
};

const ComposerAction: FC<{ controls?: ReactNode; leadingControls?: ReactNode; voice: ReturnType<typeof useVoiceInput> }> = ({ controls, leadingControls, voice }) => {
  const aui=useAui();
  const canSend=useAuiState(s=>s.composer.canSend);
  const DictationButton=voice.active?ComposerPrimitive.StopDictation:ComposerPrimitive.Dictate;
  const inputDisabled = useAuiState(s => s.thread.isDisabled || s.composer.submission !== undefined);
  // The stop control only cancels the send while no run it could stop is going.
  const isSending = useAuiState(
    (s) =>
      s.composer.submission !== undefined &&
      !(s.thread.isRunning && s.thread.capabilities.cancel),
  );

  return (
    <div className="aui-composer-action-wrapper relative flex items-center justify-between">
      <div className="chat-composer-leading flex min-w-0 items-center gap-1">
        <AuiIf condition={(s) => s.thread.capabilities.attachments}>
          <ComposerAddAttachment />
        </AuiIf>
        {leadingControls}
      </div>
      <div className="chat-composer-trailing flex min-w-0 items-center gap-1.5">
        {controls}
        <DictationButton asChild><TooltipIconButton
          tooltip={voice.active ? uiText("停止听写") : uiText("语音输入（Codex）")}
          aria-label={voice.active ? uiText("停止听写") : uiText("语音输入（Codex）")}
          aria-pressed={voice.active}
          type="button" side="bottom" size="icon" variant="ghost"
          className={cn("aui-composer-dictate size-7 rounded-full", voice.active ? "text-destructive" : "text-muted-foreground hover:text-foreground")}
          disabled={voice.state === "finishing" || !voice.active && inputDisabled}
        >
          {voice.state === "connecting" || voice.state === "finishing" ? <LoaderCircleIcon className="size-4 animate-spin motion-reduce:animate-none" /> : voice.active ? <SquareIcon className="size-3.5 fill-current" /> : <MicIcon className="size-4" />}
        </TooltipIconButton></DictationButton>
        <AuiIf
          condition={(s) =>
            !s.thread.isRunning && (!s.composer.canCancel || !s.composer.isEmpty ||
              (s.thread.voice !== undefined &&
                s.composer.submission === undefined)) &&
            !shouldShowComposerResume(s)
          }
        >
          <ComposerPrimitive.Send asChild>
            <TooltipIconButton
              tooltip={uiText("发送消息")}
              side="bottom"
              type="button"
              size="icon"
              className="aui-composer-send size-7 rounded-md hover:bg-muted hover:text-foreground dark:hover:bg-muted"
              aria-label={uiText("发送消息")}
              disabled={!canSend || voice.active}
            >
              <ArrowRightIcon aria-hidden="true" className="aui-composer-send-icon size-4" />
            </TooltipIconButton>
          </ComposerPrimitive.Send>
        </AuiIf>
        <AuiIf condition={s=>s.thread.isRunning && !s.composer.isEmpty}>
          <TooltipIconButton
            type="button"
            tooltip={uiText("补充到本轮")}
            aria-label={uiText("发送消息")}
            className="aui-composer-send size-7 rounded-md hover:bg-muted hover:text-foreground dark:hover:bg-muted"
            disabled={!canSend || voice.active}
            onClick={() => aui.composer.send()}
          >
            <ArrowRightIcon aria-hidden="true" className="aui-composer-send-icon size-4" />
          </TooltipIconButton>
        </AuiIf>
        <AuiIf condition={shouldShowComposerResume}>
          <ComposerPrimitive.Resume asChild>
            <TooltipIconButton
              tooltip="Resume generating"
              side="bottom"
              type="button"
              variant="default"
              size="icon"
              className="aui-composer-resume size-7 rounded-full"
              aria-label="Resume generating"
            >
              <PlayIcon className="aui-composer-resume-icon size-4" />
            </TooltipIconButton>
          </ComposerPrimitive.Resume>
        </AuiIf>
        <AuiIf
          condition={(s) =>
            s.composer.canCancel &&
            (s.thread.voice === undefined ||
              s.composer.submission !== undefined)
          }
        >
          <ComposerPrimitive.Cancel asChild>
            <Button
              type="button"
              variant="default"
              size="icon"
              className="aui-composer-cancel size-7 rounded-full"
              aria-label={isSending ? uiText("取消发送") : uiText("停止")}
            >
              <SquareIcon className="aui-composer-cancel-icon size-3.5 fill-current" />
            </Button>
          </ComposerPrimitive.Cancel>
        </AuiIf>
      </div>
    </div>
  );
};

const MessageError: FC = () => {
  return (
    <MessagePrimitive.Error>
      <ErrorPrimitive.Root className="aui-message-error-root border-destructive bg-destructive/10 text-destructive dark:bg-destructive/5 mt-2 rounded-md border p-3 text-sm dark:text-red-200">
        <ErrorPrimitive.Message className="aui-message-error-message line-clamp-2" />
      </ErrorPrimitive.Root>
    </MessagePrimitive.Error>
  );
};

export const AssistantMessage: FC = () => {
  const execution = useAuiState(s => s.message.metadata.custom?.execution as {status?:string} | undefined)
  const parts = useAuiState(s => s.message.parts)
  const lastTool = parts.map(part => part.type).lastIndexOf("tool-call")
  const history = parts.slice(0,lastTool+1)
  const fold = execution && (!execution.status || ["completed","succeeded"].includes(execution.status)) &&
    lastTool >= 0 && parts.slice(lastTool+1).some(part => part.type === "text" && part.text.trim()) &&
    history.every(part => part.type === "text" || part.type === "tool-call")
  const process = new Set<typeof parts[number]>(history)
  const groupBy = (...[part,context]: Parameters<typeof messageGroupBy>) => {
    const path = messageGroupBy(part,context)
    return process.has(part) ? ["group-process", ...path] as const : path
  }
  const turnID = useAuiState(s => s.message.metadata.custom?.turnID)
  const runID = useAuiState(s => s.message.metadata.custom?.runID)
  const messageID = useAuiState(s => s.message.id);
  const toolsOnly = useAuiState(s => s.thread.isRunning && s.message.isLast && s.message.content.some(p => p.type === "tool-call") &&
    !s.message.content.some(p => (p.type === "text" && p.text.trim()) || p.type === "image" || p.type === "file"));
  const {
    ToolFallback: ToolFallbackComponent = ToolFallback,
    ToolGroup,
    Text = MarkdownText,
    AssistantLabel,
    AssistantMessageEnd,
  } = useContext(ThreadComponentsContext);

  const ACTION_BAR_PT = "pt-1.5";
  // Keep the action bar inside the contained root's paint box, then cancel its reserved space in flow.
  const ACTION_BAR_HEIGHT = `min-h-7.5 ${ACTION_BAR_PT}`;

  return (
    <RetainedMessageRoot
      data-slot="aui_assistant-message-root"
      data-turn-id={typeof turnID === "string" ? turnID : undefined}
      data-run-id={typeof runID === "string" ? runID : undefined}
      data-chat-message-id={messageID}
      data-role="assistant"
      className="fade-in slide-in-from-bottom-1 animate-in relative -mb-7.5 pb-7.5 duration-150 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
    >
      <div
        data-slot="aui_assistant-message-content"
        className="text-foreground px-2 leading-relaxed wrap-break-word"
      >
        {AssistantLabel && <AssistantLabel />}
        <MessagePrimitive.GroupedParts<"group-process" | "group-tool"> groupBy={groupBy}>
          {({ part, children }) => {
            switch (part.type) {
              case "group-process":
                if (!fold) return <div className="chat-progress">{children}</div>
                return <details className="chat-process">
                  <summary><ChevronRightIcon aria-hidden="true" />{uiText("执行过程")}</summary>
                  <div className="chat-process-body">{children}</div>
                </details>
              case "group-tool":
                if (ToolGroup) {
                  return <ToolGroup group={part}>{children}</ToolGroup>;
                }
                return (
                  <ToolGroupRoot>
                    <ToolGroupTrigger
                      count={part.indices.length}
                      active={part.status.type === "running"}
                    />
                    <ToolGroupContent>{children}</ToolGroupContent>
                  </ToolGroupRoot>
                );
              // Private reasoning is never part of the public execution log.
              case "reasoning":
                return null;
              case "text":
                return <Text />;
              case "tool-call":
                return part.toolUI ?? <ToolFallbackComponent {...part} />;
              case "data":
                return part.dataRendererUI;
              case "file":
                return (
                  <div data-slot="aui_assistant-message-file" className="py-1">
                    <MessageFile {...part} />
                  </div>
                );
              case "image":
                return (
                  <div data-slot="aui_assistant-message-image" className="py-1">
                    <Image {...part} />
                  </div>
                );
              case "indicator":
                if (toolsOnly) return null;
                return (
                  <span
                    data-slot="aui_assistant-message-indicator"
                    role="status"
                    className="animate-pulse font-sans"
                    aria-label={uiText("助手正在工作")}
                  >
                    {"●"}
                  </span>
                );
              default:
                return null;
            }
          }}
        </MessagePrimitive.GroupedParts>
        {toolsOnly && <span role="status" className="text-xs text-muted-foreground">{uiText("正在处理，暂未输出正文…")}</span>}
        <MessageError />
      </div>

      <div
        data-slot="aui_assistant-message-footer"
        className={cn("ms-2 flex items-center", ACTION_BAR_HEIGHT)}
      >
        {AssistantMessageEnd && <AssistantMessageEnd />}
        <BranchPicker />
        <AssistantActionBar />
      </div>
    </RetainedMessageRoot>
  );
};

const AssistantActionBar: FC = () => {
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="not-last"
      className="aui-assistant-action-bar-root text-muted-foreground animate-in fade-in col-start-3 row-start-2 -ms-1 flex gap-1 duration-200"
    >
      <ActionBarPrimitive.Copy asChild>
        <TooltipIconButton tooltip={uiText("复制")}>
          <AuiIf condition={(s) => s.message.isCopied}>
            <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />
          </AuiIf>
          <AuiIf condition={(s) => !s.message.isCopied}>
            <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />
          </AuiIf>
        </TooltipIconButton>
      </ActionBarPrimitive.Copy>
      <AuiIf condition={s=>s.thread.capabilities.speech && !s.message.speech}>
        <ActionBarPrimitive.Speak asChild><TooltipIconButton tooltip={uiText("朗读回答")}><Volume2Icon/></TooltipIconButton></ActionBarPrimitive.Speak>
      </AuiIf>
      <AuiIf condition={s=>!!s.message.speech}>
        <ActionBarPrimitive.StopSpeaking asChild><TooltipIconButton tooltip={uiText("停止朗读")}><SquareIcon/></TooltipIconButton></ActionBarPrimitive.StopSpeaking>
      </AuiIf>
      <AuiIf condition={(s) => s.thread.capabilities.feedback}>
        <ActionBarPrimitive.FeedbackPositive asChild>
          <TooltipIconButton
            tooltip="Helpful"
            className="data-[submitted=true]:bg-accent data-[submitted=true]:text-accent-foreground"
          >
            <ThumbsUpIcon />
          </TooltipIconButton>
        </ActionBarPrimitive.FeedbackPositive>
        <ActionBarPrimitive.FeedbackNegative asChild>
          <TooltipIconButton
            tooltip="Not helpful"
            className="data-[submitted=true]:bg-accent data-[submitted=true]:text-accent-foreground"
          >
            <ThumbsDownIcon />
          </TooltipIconButton>
        </ActionBarPrimitive.FeedbackNegative>
      </AuiIf>
      <AuiIf condition={(s) => s.thread.capabilities.reload}><ActionBarPrimitive.Reload asChild>
        <TooltipIconButton tooltip={uiText("重新生成")}>
          <RefreshCwIcon />
        </TooltipIconButton>
      </ActionBarPrimitive.Reload></AuiIf>
      <ActionBarMorePrimitive.Root>
        <ActionBarMorePrimitive.Trigger asChild>
          <TooltipIconButton
            tooltip={uiText("更多")}
            className="data-[state=open]:bg-accent"
          >
            <MoreHorizontalIcon />
          </TooltipIconButton>
        </ActionBarMorePrimitive.Trigger>
        <ActionBarMorePrimitive.Content
          side="bottom"
          align="start"
          sideOffset={6}
          className="shadcn-scope aui-action-bar-more-content bg-popover text-popover-foreground data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:animate-out data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 min-w-[8rem] overflow-hidden rounded-lg border p-1.5"
        >
          <ActionBarPrimitive.ExportMarkdown asChild>
            <ActionBarMorePrimitive.Item className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none">
              <DownloadIcon className="size-4" />{uiText("导出为 Markdown")}</ActionBarMorePrimitive.Item>
          </ActionBarPrimitive.ExportMarkdown>
        </ActionBarMorePrimitive.Content>
      </ActionBarMorePrimitive.Root>
    </ActionBarPrimitive.Root>
  );
};

const MessageFile: FileMessagePartComponent = (part) => {
  const image = part.mimeType.toLowerCase().startsWith("image/")
    ? getFileHref(part.data, part.mimeType, part.sourceType)
    : null;
  if (!image) return <File {...part} />;
  return (
    <Image
      type="image"
      image={image}
      status={part.status}
      {...(part.filename !== undefined && { filename: part.filename })}
    />
  );
};

const UserFilePart: FileMessagePartComponent = (part) => (
  <div data-slot="aui_user-message-file" className="py-1">
    <MessageFile {...part} />
  </div>
);

const UserImagePart: ImageMessagePartComponent = (part) => {
 const {UserImage = Image}=useContext(ThreadComponentsContext);
 return (
  <div data-slot="aui_user-message-image" className="py-1">
    <UserImage {...part} />
  </div>
);
};

const UserMessage: FC = () => {
  const messageID = useAuiState(s => s.message.id);
  const {UserText} = useContext(ThreadComponentsContext);
  return (
    <RetainedMessageRoot
      data-slot="aui_user-message-root"
      data-chat-message-id={messageID}
      className="fade-in slide-in-from-bottom-1 animate-in grid auto-rows-auto grid-cols-[minmax(18%,1fr)_auto] content-start gap-y-2 px-2 duration-150 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
      data-role="user"
    >
      <UserMessageAttachments />

      <div className="aui-user-message-content-wrapper relative col-start-2 min-w-0">
        <div className="aui-user-message-content peer bg-muted text-foreground rounded-lg px-4 py-2 wrap-break-word empty:hidden">
          <MessagePrimitive.Quote>{quote=><blockquote className="nitra-message-quote">{quote.text}</blockquote>}</MessagePrimitive.Quote>
          <MessagePrimitive.Parts
            components={{ Text: UserText, File: UserFilePart, Image: UserImagePart }}
          />
        </div>
        <div className="aui-user-action-bar-wrapper absolute start-0 top-1/2 -translate-x-full -translate-y-1/2 pe-2 peer-empty:hidden rtl:translate-x-full">
          <UserActionBar />
        </div>
      </div>

      <BranchPicker
        data-slot="aui_user-branch-picker"
        className="col-span-full col-start-1 -me-1 justify-end"
      />
    </RetainedMessageRoot>
  );
};

const UserActionBar: FC = () => {
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="not-last"
      className="aui-user-action-bar-root flex flex-col items-end"
    >
      <AuiIf condition={s=>s.thread.capabilities.edit}><ActionBarPrimitive.Edit asChild>
        <TooltipIconButton tooltip={uiText("编辑")} className="aui-user-action-edit">
          <PencilIcon />
        </TooltipIconButton>
      </ActionBarPrimitive.Edit></AuiIf>
    </ActionBarPrimitive.Root>
  );
};

const EditComposer: FC = () => {
  return (
    <MessagePrimitive.Root
      data-slot="aui_edit-composer-wrapper"
      className="flex flex-col px-2 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
    >
      <ComposerPrimitive.Root className="aui-edit-composer-root border-foreground/10 focus-within:border-foreground/25 ms-auto flex w-full max-w-[85%] cursor-text flex-col rounded-(--composer-radius) border bg-(--composer-bg) transition-[border-color]">
        <ComposerPrimitive.Input
          className="aui-edit-composer-input text-foreground min-h-14 w-full resize-none bg-transparent px-4 pt-3 pb-1 text-base outline-none"
          autoFocus
        />
        <div className="aui-edit-composer-footer mx-2.5 mb-2.5 flex items-center gap-1.5 self-end">
          <ComposerPrimitive.Cancel asChild>
            <Button variant="ghost" size="sm" className="h-8 px-3">
              Cancel
            </Button>
          </ComposerPrimitive.Cancel>
          <ComposerPrimitive.Send asChild>
            <Button size="sm" className="h-8 px-3">
              Update
            </Button>
          </ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.Root>
    </MessagePrimitive.Root>
  );
};

const BranchPicker: FC<BranchPickerPrimitive.Root.Props> = ({
  className,
  ...rest
}) => {
  return (
    <BranchPickerPrimitive.Root
      hideWhenSingleBranch
      className={cn(
        "aui-branch-picker-root text-muted-foreground -ms-2 me-2 inline-flex items-center text-xs",
        className,
      )}
      {...rest}
    >
      <BranchPickerPrimitive.Previous asChild>
        <TooltipIconButton tooltip="Previous">
          <ChevronLeftIcon />
        </TooltipIconButton>
      </BranchPickerPrimitive.Previous>
      <span className="aui-branch-picker-state font-medium">
        <BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count />
      </span>
      <BranchPickerPrimitive.Next asChild>
        <TooltipIconButton tooltip="Next">
          <ChevronRightIcon />
        </TooltipIconButton>
      </BranchPickerPrimitive.Next>
    </BranchPickerPrimitive.Root>
  );
};
