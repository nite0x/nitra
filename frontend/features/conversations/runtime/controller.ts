import {hostCapabilities} from "@/shared/lib/host-capabilities"
import {redactExecution} from "@/entities/conversations/execution"
import type {CreateSessionInput} from "@/api/contracts"
import type {ChatOptions, SessionTarget, Snapshot} from "./contracts"
import {uiText} from "@/shared/i18n"
import {createHistoryLoader} from "./history-loader"
import {createDraftPersistence} from "./draft-persistence"
import {defaultCapabilities, entryKey, idleChat, isCloudSession, latestEntryFingerprint, mergeEntries, newConversationSettings, normalizeProvider, pendingAsyncQuestion, questionDraftKey, readSnapshots, type AgentProvider, type Approval, type ChatState, type Entry, type HistoryPush, type ProviderCapabilities, type Session, type QuestionDraft} from "../model/messages"
import type {ConversationDefaults} from "../model/settings"
import {draftFiles, draftImages, readLocalDraft, restoreFiles, restoreImages, type DraftRecord} from "./drafts"
import type {TurnSettings, ChatContext, ChatModel} from "../model/messages"
import type {Attachment} from "@assistant-ui/react"
import {validateImages} from "./attachments"
import {reuseValue} from "./state"

export type {ChatOptions, SessionTarget, Snapshot} from "./contracts";
// Existing conversations are shared across every entry point. Only unsent
// drafts are scoped to their creation target, with an independent identity for
// explicitly created parallel drafts. Legacy target-scoped keys stay readable.
export const conversationKey = (options: ChatOptions, session: string | null = options.session?.id || null) => {
  const draftTarget = options.draftTarget || options.target;
  return JSON.stringify(session
    ? [options.environment, "session", session]
    : [options.environment, "draft", options.target?.yolu_assistant ? "yolu-assistant" : "", draftTarget?.project_id || "", draftTarget?.cwd || "", ...(options.draftId ? [options.draftId] : [])]);
};
export class ChatController {
  readonly pendingReviews = new Set<string>()
  readonly executionExpansion = new Map<string, boolean>()
  reading: DraftRecord['reading'] = {top: 0, bottom: true, anchor: "", offset: 0};
  opening = true;
  // Rendering, questions and reading markers share one merge per stream snapshot.
  private merged?: {saved: Entry[]; live: Entry[]; entries: Entry[]};
  mergedEntries(saved = this.snapshot.entries, live = this.snapshot.chat.entries) {
    if (this.merged?.saved !== saved || this.merged.live !== live)
      this.merged = {saved, live, entries: mergeEntries(saved, live)};
    return this.merged.entries;
  }
  latestMessage = () => latestEntryFingerprint(this.mergedEntries());
  queuedDrafts:string[]=[];
  draftQuote?: import("@assistant-ui/react").QuoteInfo;
  draftAttachments: readonly Attachment[] = [];
  // Pending answers stay separate from the message draft, including on reopen.
  questionDrafts = new Map<string, Record<string, QuestionDraft>>();
  private resolvedQuestions = new Set<string>();
  question = () => {
    const {chat,session} = this.snapshot;
    if (session?.archived || !["idle","running","waiting","completed"].includes(chat.status)) return;
    const blocking = chat.busy && chat.approvals.find(a => a.kind === "questions" && a.questions?.length);
    if (blocking) return blocking;
    const pending = pendingAsyncQuestion(this.mergedEntries(), this.resolvedQuestions);
    if (!chat.id && !chat.busy || chat.turn_id === pending?.turn_id) return pending;
  };
  setQuestionDraft = (key: string, draft: Record<string, QuestionDraft>) => {
    this.questionDrafts.set(key, draft); this.update({}); this.draftChanged();
  };
  private snapshot: Snapshot;
  private viewSnapshot?: Omit<Snapshot, 'draft'>;
  private activitySnapshot?: ChatState;
  private dismissedPredictionTurn?: string;
  private listeners = new Set<() => void>();
  private connected = false;
  private timer?: ReturnType<typeof setInterval>;
  private readAbort?: AbortController;
  private streamAbort?: AbortController;
  private streamRun?: string;
  private polling = false;
  private historyLoader: ReturnType<typeof createHistoryLoader>;
  private generation = 0;
  private handoffID?: string;
  private submitted?: {id?: string; text: string; attachments: readonly Attachment[]};
  private pending?: SessionTarget & {text: string; images?: string[]; provider?: AgentProvider; request_id: string; settings?: TurnSettings; turn_id?: string; run_id?:string};
  private supplement?: {id:string; text:string; attachments:readonly Attachment[]; error?:string};
  private retryCreationID?: string;
  private agyDetailsRequested = false;
  private openingApproval = false;
  private defaultsRefreshPending = false;
  private defaultAgentLoaded = false;
  private optionsReadyFor?: AgentProvider;
  private providerChosen = false;
  private draftExecution?: ChatOptions["draftExecution"];
  private lastCloudEnvironment = "";
  private inactiveDraft = "";
  private draftPersistence: ReturnType<typeof createDraftPersistence>;
 private forkRequest?: {id:string;turn:string};
 private pageHide = () => this.draftPersistence.persist(true);
  private defaultsChanged = (event: Event) => {
    const detail = (event as CustomEvent<{environment:string; provider?:AgentProvider}>).detail;
    if (!this.options.readOnly && !this.snapshot.session && detail?.environment === this.options.environment &&
      (!detail.provider || detail.provider === this.snapshot.provider)) {
      if (!detail.provider) this.defaultAgentLoaded = false;
      this.defaultsRefreshPending = true;
      void this.loadOptions();
    }
  };
  private historyRetryAt = 0;
  private historyPollAt = 0;
  private historyNeedsSync = false;
  private historyRevision = 0;
  private sessionRevision = 0;
  private echoes = new Map<string, {entry: Entry; known: Set<string>; turn?: string; steering: boolean}>();
  private visible = () => typeof document === 'undefined' || !document.hidden && !this.options.pane?.host.hidden && !document.documentElement?.hasAttribute('data-workspace-inactive');
  private retryOptions = false;
  private offline = () => this.connectionFailed(uiText("连接中断，状态待确认"));
  private visibilityChanged = () => {
    if (!this.connected) return;
    this.streamAbort?.abort(); this.streamAbort = undefined; this.streamRun = undefined; this.historyRetryAt = 0; this.historyPollAt = 0;
    if (this.snapshot.terminal) this.update({terminal: {...this.snapshot.terminal, connected: false}});
    if (this.visible()) {
      if (!this.options.readOnly && (!this.snapshot.session || this.retryOptions)) void this.loadOptions();
      if (this.options.readOnly) void this.history(false, true).then(() => this.watchHistory());
      else void Promise.all([this.history(false, true), this.poll()]);
    }
  };
  constructor(public options: ChatOptions) {
    const initialProvider = normalizeProvider(options.session?.provider);
    this.snapshot = {session: options.session, provider: initialProvider, capabilities: defaultCapabilities(initialProvider, isCloudSession(options.session)), entries: [], chat: idleChat(), project: options.target?.project_id || "", draft: "", error: "", historyError: "", loading: false, submitting: false, stopping: false, answering: null, cursor: null, draftRestore: 0, settings: {}, defaults: {}, models: [], modes: [], optionsLoading: false, draftNotice: "", search: "", searching:false, searchError:"", managing:false};
    this.historyLoader = createHistoryLoader({
      request: (path, init) => this.options.request(path, init),
      base: () => this.base(),
      snapshot: () => this.snapshot,
      lifecycle: () => ({connected:this.connected, visible:this.visible(), generation:this.generation, revision:this.historyRevision, sessionRevision:this.sessionRevision, signal:this.readAbort?.signal}),
      readOnly: () => !!this.options.readOnly,
      anchor: () => this.options.historyAnchor,
      update: patch => this.update(patch),
      loaded: session => {
        const previousProvider = this.snapshot.provider;
        this.updateSession(session);
        if (previousProvider !== this.snapshot.provider) {
          if (this.snapshot.optionsLoading) this.defaultsRefreshPending = true;
          else if (!this.options.readOnly) void this.loadOptions();
        }
        this.options.loaded?.(session);
      },
      missing: sessionId => {
        if (typeof window !== "undefined") {
          ;(this.options.pane?.host || window).dispatchEvent(new CustomEvent("workhub:conversation-missing", {detail: {sessionId, environment: this.options.environment}}));
        }
      },
      synchronized: () => { this.historyNeedsSync = false; },
    });
    this.draftPersistence = createDraftPersistence({
      request: (path, init) => this.options.request(path, init),
      key: () => conversationKey(this.options, this.snapshot.session?.id || null),
      enabled: () => !!this.options.persistDraft && !this.options.readOnly,
      connected: () => this.connected,
      submitting: () => this.snapshot.submitting,
      capture: () => ({text:this.snapshot.draft,quote:this.draftQuote,queued:this.queuedDrafts, images:draftImages(this.draftAttachments), files:draftFiles(this.draftAttachments), ...(this.snapshot.session ? {} : {provider: this.snapshot.provider, cloudEnvironment: this.snapshot.cloudEnvironment}), settings:this.snapshot.settings, project:this.snapshot.project, reading:this.reading, questions:Object.fromEntries([...this.questionDrafts].filter(([key]) => key.startsWith('["async",')))}),
      restore: record => this.restoreDraft(record),
      notice: draftNotice => this.update({draftNotice}),
    });
    if (options.persistDraft && !options.readOnly) { const saved = readLocalDraft(conversationKey(options)); if (saved) this.draftPersistence.restore(saved); }
  }
  getSnapshot = () => this.snapshot;
  getReadingSnapshot = () => {
    const state = this.getViewSnapshot();
    return {entries: state.entries, liveEntries: state.chat.entries, loading: state.loading, historyError: state.historyError, cursor: state.cursor};
  };
  readingChanged = () => this.draftChanged();
  // Composer text is mirrored and persisted separately from the rendered chat.
  getViewSnapshot = () => {
    if (!this.viewSnapshot) { const {draft, ...view} = this.snapshot; this.viewSnapshot = view; }
    return this.viewSnapshot;
  };
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(patch: Partial<Snapshot>) {
    if (patch.session?.name && patch.session.name !== this.snapshot.session?.name) this.sessionRevision++;
    const next = {...this.snapshot, ...patch};
    if (this.echoes.size && (patch.entries || patch.chat)) {
      const actual = mergeEntries(next.entries, next.chat.entries).filter(e => !e.id.startsWith("local:"));
      const claimed = new Set<string>();
      for (const [request, echo] of this.echoes) {
        if (!echo.steering && next.chat.id === request && next.chat.turn_id) echo.turn = next.chat.turn_id;
        // Native steering items need not reuse clientUserMessageId. Match a
        // newly observed item in the same turn, reserving explicit request IDs
        // for their own echoes and consuming each item only once.
        const confirmed = actual.find(e => e.kind === "user" && !claimed.has(entryKey(e)) && (e.id === request || !this.echoes.has(e.id) && !!echo.turn && e.turn_id === echo.turn && !echo.known.has(entryKey(e)) && (e.text || "").trim() === (echo.entry.text || "") && (e.images?.length || 0) === (echo.entry.images?.length || 0)));
        if (confirmed) { claimed.add(entryKey(confirmed)); next.entries = next.entries.filter(e => e.id !== echo.entry.id); this.echoes.delete(request); }
      }
      // A later snapshot of the same item cannot acknowledge another send
      // whose text happens to be identical.
      for (const echo of this.echoes.values()) for (const key of claimed) echo.known.add(key);
    }
    const snapshot = reuseValue(this.snapshot, next);
    const force = Object.keys(patch).length === 0;
    if (snapshot === this.snapshot && !force) return;
    this.snapshot = snapshot;
    const {draft, ...view} = snapshot;
    this.viewSnapshot = force ? view : reuseValue(this.getViewSnapshot(), view);
    for (const listener of this.listeners) listener();
  }
  private removeEcho(request: string) {
    const echo = this.echoes.get(request);
    this.echoes.delete(request);
    if (echo) this.update({entries: this.snapshot.entries.filter(e => e.id !== echo.entry.id)});
  }
  private base() { return `/api/sessions/${encodeURIComponent(this.snapshot.session!.id)}`; }
  canSend = () => !this.options.readOnly && !this.snapshot.session?.archived && (!!this.snapshot.session || (this.snapshot.cloudEnvironment === undefined ? this.snapshot.provider === "agy" || !this.snapshot.optionsLoading || this.optionsReadyFor === this.snapshot.provider : !!this.snapshot.cloudEnvironment));
  resume = async () => {
    if (!this.snapshot.session) return;
    const flags: {native_permissions?:boolean} = {};
    for (;;) {
      try {
        await this.options.request(`${this.base()}/resume`, {method: "POST",body:JSON.stringify(flags)});
        if (this.snapshot.provider === "agy") this.update({nativeResumeNotice:uiText("已请求在终端继续。Nitra 无法读取 Antigravity 终端的运行状态，请在终端确认本轮已结束后再从这里发送。")});
        return;
      } catch (error) {
        const {code,message} = error as {code?:string;message:string};
        const flag = code === "native_permissions_confirmation" ? "native_permissions" : undefined;
        if (!flag || flags[flag] || typeof window === "undefined") { this.update({error:message}); return; }
        if (!window.confirm(message)) return;
        flags[flag] = true;
      }
    }
  };
  dismissPrediction = () => {
    this.dismissedPredictionTurn = this.snapshot.chat.turn_id;
    if (this.snapshot.chat.prediction) this.update({chat: {...this.snapshot.chat, prediction: undefined}});
  };
  setDraft = (draft: string) => { if (draft !== this.snapshot.draft) {
    if (draft) this.dismissPrediction();
    this.update({draft}); this.draftChanged();
  } };
  setError = (error: string) => this.update({error});
  updateSession = (session: Session) => {
    if (this.snapshot.session?.id === session.id) {
      const merged = {...this.snapshot.session, ...session, provider: session.provider || this.snapshot.session.provider};
      const provider = normalizeProvider(merged.provider || this.snapshot.provider);
      this.update({session: merged, provider, ...(provider === this.snapshot.provider && isCloudSession(merged) === this.isCloud() ? {} : {capabilities: defaultCapabilities(provider, isCloudSession(merged))})});
    }
  };
  selectDraftExecution = (execution: NonNullable<ChatOptions["draftExecution"]>, persist = true) => {
    this.setCloudEnvironment(execution === "cloud" ? this.lastCloudEnvironment : undefined, persist);
  };
  setCloudEnvironment = (cloudEnvironment?: string, persist = true) => {
    if (this.snapshot.session || this.snapshot.submitting || this.options.readOnly || this.options.environment !== "local" || this.isNitraAssistant()) return;
    this.draftExecution = cloudEnvironment === undefined ? "local" : "cloud";
    if (cloudEnvironment !== undefined) this.lastCloudEnvironment = cloudEnvironment;
    if (this.snapshot.cloudEnvironment === cloudEnvironment) return;
    const switching = (cloudEnvironment === undefined) !== (this.snapshot.cloudEnvironment === undefined);
    const draft = switching ? this.inactiveDraft : this.snapshot.draft;
    if (switching) this.inactiveDraft = this.snapshot.draft;
    this.update({cloudEnvironment, draft, error: ""});
    if (persist) this.draftChanged();
  };
  isCloud = () => isCloudSession(this.snapshot.session) || this.snapshot.cloudEnvironment !== undefined;
  isNitraAssistant = () => !!(this.snapshot.session?.yolu_assistant || !this.snapshot.session && this.options.target?.yolu_assistant);
  setProvider = (provider: AgentProvider) => {
    this.providerChosen = true;
    if (this.snapshot.session || this.snapshot.submitting || this.isNitraAssistant()) return;
    const normalized = normalizeProvider(provider);
    if (normalized === this.snapshot.provider) return;
    if (this.snapshot.optionsLoading) this.defaultsRefreshPending = true;
    this.update({provider: normalized, capabilities: defaultCapabilities(normalized), settings: {}, models: [], modes: [], composer: undefined, defaults: {}, error: ""});
    this.draftChanged();
    if (!this.options.readOnly) void this.loadOptions();
  };
  setProject = (project: string) => {this.update({project}); this.draftChanged();};
  setSettings = (settings: TurnSettings) => {this.update({settings});this.draftChanged();};
  attachmentsChanged = () => this.draftChanged();
  connect() {
    this.disconnect(); this.connected = true; this.readAbort = new AbortController();
    this.activitySnapshot = undefined;
    this.opening = true;
    const generation = this.generation;
    const draft = this.options.persistDraft && !this.options.readOnly ? this.loadDraft() : Promise.resolve();
    const opened = () => {
      if (!this.connected || generation !== this.generation) return;
      const latest = this.latestMessage();
      if (latest && this.reading.latest !== undefined && latest !== this.reading.latest) this.reading.bottom = true;
      // Older saved positions have no read marker. Establish their baseline
      // without losing the user's position on the first opening after upgrade.
      if (latest && (this.reading.bottom || this.reading.latest === undefined)) this.reading.latest = latest;
      const anchor = this.options.historyAnchor;
      if (anchor) {
        if (this.snapshot.entries.some(entry => entryKey(entry) === anchor)) {
          this.reading = {...this.reading, bottom: false, anchor, offset: 0};
        } else if (!this.snapshot.historyError) {
          this.update({historyError: uiText("搜索命中的消息已变化或暂不可用")});
        }
        this.options.historyAnchor = undefined;
      }
      this.opening = false;
      this.update({});
    };
    if (this.options.persistDraft && !this.options.readOnly && typeof window !== "undefined") window.addEventListener("pagehide", this.pageHide);
    if (typeof document !== 'undefined') document.addEventListener?.("visibilitychange", this.visibilityChanged);
    if (typeof window !== "undefined") window.addEventListener("online",this.visibilityChanged);
    if (typeof window !== "undefined") window.addEventListener("offline",this.offline);
    if (typeof window !== 'undefined') (this.options.pane?.host || window).addEventListener('workhub:page-visibility', this.visibilityChanged);
    if (typeof window !== 'undefined') window.addEventListener('workhub:conversation-defaults', this.defaultsChanged);
    if (this.options.readOnly) {
      void this.history().then(() => {opened(); return this.watchHistory();});
      this.timer = setInterval(() => {
        if (!this.connected || !this.visible() || !this.snapshot.session) return;
        if ((!this.snapshot.terminal?.connected || this.historyNeedsSync) && Date.now() >= this.historyPollAt) {
          this.historyPollAt = Date.now() + 10000;
          void this.history(false, true);
        }
        void this.watchHistory();
      }, 1000);
      return;
    }
    void Promise.all([draft, this.history(), this.poll()]).then(opened);
    this.timer = setInterval(() => { if (this.connected && this.visible() && this.snapshot.session) void this.poll(); }, 2000);
  }
  disconnect() {
    if (this.connected) this.dismissPrediction();
    if (this.connected) this.persist();
    if (typeof window !== "undefined") window.removeEventListener("pagehide",this.pageHide);
    if (typeof window !== 'undefined') (this.options.pane?.host || window).removeEventListener('workhub:page-visibility', this.visibilityChanged);
    if (typeof window !== 'undefined') window.removeEventListener('workhub:conversation-defaults', this.defaultsChanged);
    if (typeof document !== "undefined") document.removeEventListener?.("visibilitychange", this.visibilityChanged);
    if (typeof window !== "undefined") window.removeEventListener("online",this.visibilityChanged);
    if (typeof window !== "undefined") window.removeEventListener("offline",this.offline);
    this.connected = false; this.generation++; clearInterval(this.timer);
    this.readAbort?.abort(); this.streamAbort?.abort(); this.streamAbort = undefined; this.streamRun = undefined;
    this.polling = false; this.historyLoader.reset(); this.update({loading: false});
    this.historyRetryAt = 0; this.historyPollAt = 0;
    if (this.snapshot.terminal) this.update({terminal: {...this.snapshot.terminal, connected: false}});
  }
  async prepareForEviction() {
    const state = this.snapshot;
    if (this.connected || state.submitting || state.answering || state.stopping || state.managing || this.openingApproval || this.pending || this.submitted || this.forkRequest) return false;
    if (this.options.readOnly) return true;
    // Blocking answers are intentionally kept in memory rather than durable drafts.
    if ([...this.questionDrafts.keys()].some(key => !key.startsWith('["async",'))) return false;
    if (!this.options.persistDraft) return !state.draft && !this.draftQuote && !this.queuedDrafts.length && !this.draftAttachments.length && !this.questionDrafts.size;
    return this.flushDraft();
  }
  dispose() {
    this.disconnect();
    this.draftPersistence.dispose();
    this.queuedDrafts=[];
    this.draftQuote=undefined;
    this.draftAttachments = [];
    this.questionDrafts.clear(); this.resolvedQuestions.clear(); this.echoes.clear();
    this.snapshot = {...this.snapshot, entries: [], chat: idleChat(), draft: ""};
    this.viewSnapshot = undefined; this.activitySnapshot = undefined;
    this.listeners.clear();
  }
  history(older = false, background = false) { return this.historyLoader.load(older, background); }
  private async watchHistory() {
    if (!this.connected || !this.options.readOnly || !this.snapshot.session || this.streamAbort || !this.visible() || Date.now() < this.historyRetryAt) return;
    const generation = this.generation;
    const abort = new AbortController(); this.streamAbort = abort;
    try {
      const response = await this.options.stream(`${this.base()}/history/events`, abort.signal);
      if (!response.headers.get("Content-Type")?.startsWith("text/event-stream")) throw new Error(uiText("服务未返回实时事件流"));
      await readSnapshots<HistoryPush>(response, terminal => {
        if (generation !== this.generation || abort.signal.aborted) return;
        const previous = this.snapshot.terminal;
        if (terminal.connected) {
          if (previous && previous.sync !== terminal.sync) { this.historyNeedsSync = true; this.historyPollAt = 0; }
          this.historyRevision++;
          this.update({terminal: {...terminal, entries: terminal.entries || []}, entries: mergeEntries(this.snapshot.entries, terminal.entries || [])});
        } else this.update({terminal: {...previous, ...terminal, entries: previous?.entries || []}});
      });
    } catch { /* Saved history continues polling while the stream reconnects. */ }
    finally {
      abort.abort();
      if (generation === this.generation && this.streamAbort === abort) {
        this.streamAbort = undefined;
        this.historyRetryAt = Date.now() + 5000;
        this.update({terminal: {...this.snapshot.terminal, connected: false, entries: this.snapshot.terminal?.entries || [], sync: this.snapshot.terminal?.sync || 0}});
      }
    }
  }
  private apply(chat: ChatState, polledFrom?: ChatState) {
    const previous = this.snapshot.chat;
    if (this.snapshot.provider === "agy" || this.snapshot.provider === "opencode" || this.snapshot.provider === "pi") for (const id of chat.accepted_inputs || []) this.removeEcho(id);
    if (chat.prediction && (chat.prediction.source_turn_id === this.dismissedPredictionTurn || this.snapshot.draft || this.draftAttachments.length)) {
      if (this.snapshot.draft || this.draftAttachments.length) this.dismissedPredictionTurn = chat.prediction.source_turn_id;
      chat = {...chat, prediction: undefined};
    }
    if (!chat.busy && chat.id === this.handoffID) this.handoffID = undefined;
    // After a completed run expires, /chat returns idle without a run ID.
    // Trust that transition only if the poll still describes the state it observed.
    if (previous.busy && !chat.id && !previous.external && !chat.external &&
      !(chat.status === "idle" && !chat.busy && polledFrom === previous)) return;
    if (chat.id === previous.id && chat.status !== "unknown" && (chat.revision || 0) < (previous.revision || 0)) return;
    const supplement = this.supplement;
    if (supplement && chat.accepted_inputs?.includes(supplement.id)) {
      this.settleAttachments(supplement.attachments);
      if (this.pending?.request_id === supplement.id) this.pending = undefined;
      this.supplement = undefined;
      this.update({...(this.snapshot.draft === supplement.text ? {draft:""} : {}),
        ...(supplement.error && this.snapshot.error === supplement.error ? {error:""} : {})});
      this.draftChanged();
    }
    if (supplement && this.supplement && !chat.busy) {
      const error = uiText("补充消息未确认，草稿已保留");
      supplement.error = error;
      this.update({error, ...(!this.snapshot.draft ? {draft:supplement.text} : {})});
      this.draftChanged();
    }
    const pendingQuestions = new Set(chat.approvals.filter(a => a.kind === "questions").map(a => JSON.stringify([chat.id, a.id])));
    for (const key of this.questionDrafts.keys()) if (!key.startsWith('["async",') && (!chat.busy || !pendingQuestions.has(key))) this.questionDrafts.delete(key);
    if (chat.session_name && chat.session_name !== previous.session_name && this.snapshot.session) {
      this.update({session: {...this.snapshot.session, name: chat.session_name}});
      this.options.managed?.(this.snapshot.session!, "title");
    }
    if ((chat.turn_id || chat.status==="completed") && this.submitted?.id === chat.id) this.submitted = undefined;
    if (!chat.busy && !chat.turn_id && this.submitted && this.submitted.id === chat.id) {
      this.removeEcho(chat.id!);
      if (!this.snapshot.draft && !this.draftAttachments.length) {
        this.draftAttachments = this.submitted.attachments;
        this.update({draft: this.submitted.text, draftRestore: this.snapshot.draftRestore + 1});this.draftChanged();
      }
      this.submitted = undefined;
    }
    if (!chat.busy) {
      const status = chat.status === "unknown" || chat.status === "completed" ? chat.status : "interrupted";
      chat = {...chat, entries: chat.entries.map(e => e.status === "inProgress" || e.status === "running"
        ? {...e, status, ...(e.step && {step: {...e.step, status}})} : e)};
      this.update({entries: mergeEntries(this.snapshot.entries, chat.entries), chat});
    } else this.update({chat});
    if (this.snapshot.session && this.activitySnapshot !== this.snapshot.chat) {
      this.activitySnapshot = this.snapshot.chat;
      this.options.activity?.(this.snapshot.session.id, chat);
    }
    if (chat.external || previous.busy && !chat.busy) { if (!chat.prediction_pending) this.streamAbort?.abort(); void this.history(false, true); }
    if ((chat.busy || chat.prediction_pending) && chat.id && !chat.external && this.connected) void this.watch(chat.id);
  }
  async poll() {
    if (this.options.readOnly || !this.snapshot.session || !this.connected || this.polling || !this.visible()) return;
    const generation = this.generation;
    this.polling = true;
    const observed = this.snapshot.chat;
    try {
      const chat = await this.options.request<ChatState>(`${this.base()}/chat`, {signal: this.readAbort?.signal});
      if (generation === this.generation && (this.snapshot.chat.id === observed.id || chat.id === this.snapshot.chat.id)) {
        this.connectionRecovered();
        this.apply(chat, observed);
      }
    } catch (error) { if (generation === this.generation && !this.readAbort?.signal.aborted) this.connectionFailed(uiText("连接中断，状态待确认") + " · " + redactExecution((error as Error).message)); }
    finally { if (generation === this.generation) this.polling = false; }
  }
  private connectionFailed(message: string) {
    const {error,connectionFailure} = this.snapshot;
    this.update({connectionFailure:message, error:!error || error === connectionFailure ? message : error});
  }
  private connectionRecovered() {
    const {error,connectionFailure} = this.snapshot;
    // A successful metadata read owns only transport errors. Failed sends,
    // approvals and other operation errors keep their separate recovery path.
    if (connectionFailure) this.update({connectionFailure:undefined, error:error === connectionFailure ? "" : error});
  }
  private async watch(id: string) {
    if (this.streamRun === id || !this.visible()) return;
    this.streamAbort?.abort();
    const abort = new AbortController(); this.streamAbort = abort; this.streamRun = id;
    const generation = this.generation;
    try {
      const response = await this.options.stream(`${this.base()}/chat/events?run=${encodeURIComponent(id)}`, abort.signal);
      await readSnapshots(response, chat => { if (generation === this.generation && !abort.signal.aborted) { this.connectionRecovered(); this.apply(chat); } });
    } catch {
      // Proxies can reject SSE while authenticated polling is healthy.
      // Offline events and failed polls own the connection state.
    }
    finally { if (this.streamAbort === abort) this.streamRun = undefined; }
  }
  nativeCommand(text:string) {
    const s=this.snapshot;
    if(!s.session||this.isCloud()||this.isNitraAssistant()) return;
    const token=text.trimStart().split(/\s/u,1)[0];
    return s.composer?.native?.find(item=>token===`/${item.name}`)?.name;
  }
  send = async (text: string, images: string[] = [], restoreDraftOnError = true, update: SessionTarget = {}, prepareWorktree?: () => Promise<string>) => {
    if (this.options.readOnly || this.snapshot.chat.external && (this.snapshot.chat.busy || this.snapshot.chat.status === "unknown")) return;
    text = text.trim();
    if (this.isCloud() && (images.length || this.draftAttachments.length)) throw new Error(uiText("Codex Cloud 对话目前支持文字消息"));
    const messageText = [text, ...draftFiles(this.draftAttachments).map(f=>f.text)].filter(Boolean).join("\n\n");
    this.dismissPrediction();
    const before = this.snapshot;
    const steering = before.chat.busy;
    const native=this.nativeCommand(text);
    if(native && (steering || this.draftAttachments.length || images.length)) throw new Error(uiText("请在对话空闲时单独发送原生命令，不要附带文件或图片"));
    if (!messageText && !images.length) return;
    if (this.supplement && !this.supplement.error) throw new Error(uiText("补充消息未确认，草稿已保留"));
    const acpSteer = before.provider === "agy" || before.provider === "opencode";
    if (before.submitting || (steering && (acpSteer && before.chat.status !== "running" || !before.capabilities.steer || !before.chat.turn_id || !["running","waiting"].includes(before.chat.status))) || before.chat.blocked || !this.canSend()) throw new Error(uiText("当前暂不能发送，草稿已保留，请稍后重试"));
    try { validateImages(images); }
    catch (error) { this.update({error: (error as Error).message}); throw error; }
    const target: SessionTarget = before.session ? {}
      : before.cloudEnvironment !== undefined ? {cloud_environment:before.cloudEnvironment} : {...this.options.target, ...update};
    const settings: TurnSettings = this.isCloud() ? {} : hostCapabilities.managedPermissions
      ? {...before.settings, permission:before.settings.permission === "auto" ? "auto" : "ask", useDefaultPermission:undefined}
      : before.settings;
    const createProvider: AgentProvider | undefined = !before.session && !this.isCloud() && before.provider !== "codex" ? before.provider : undefined;
    const samePending = !prepareWorktree && this.pending?.text === messageText && this.pending.project_id === target.project_id && this.pending.cwd === target.cwd && this.pending.cloud_environment === target.cloud_environment && this.pending.yolu_assistant === target.yolu_assistant
      && this.pending.provider === createProvider && this.pending.access === target.access
      && JSON.stringify(this.pending.bindings) === JSON.stringify(target.bindings)
      && (this.pending.images || []).length === images.length
      && images.every((image, i) => image === this.pending?.images?.[i])
      && this.pending?.turn_id === (steering ? before.chat.turn_id : undefined) && (this.pending?.run_id === (steering && acpSteer ? before.chat.id : undefined)) && (steering || JSON.stringify(this.pending?.settings || {}) === JSON.stringify(settings));
    let reuse = samePending;
    if (reuse && this.retryCreationID && this.retryCreationID === this.pending?.request_id) {
      if (!window.confirm(uiText("首条消息尚未发送，但可能已创建空对话。已核对列表，要用当前草稿重新创建吗？"))) throw new Error(uiText("已保留草稿，请先核对对话列表。"));
      reuse = false;
    }
    const pending = reuse ? this.pending! : {text: messageText, ...(images.length ? {images} : {}), ...(createProvider ? {provider: createProvider} : {}), ...target, request_id: crypto.randomUUID(), settings, ...(steering ? {turn_id:before.chat.turn_id,...(acpSteer ? {run_id:before.chat.id} : {})} : {})};
    this.pending = pending;
    this.retryCreationID = undefined;
    const attachments = this.draftAttachments;
    if (steering) this.supplement = {id:pending.request_id,text,attachments};
    const entry: Entry = {id: `local:${pending.request_id}`, turn_id: `local:${pending.request_id}`, kind: "user", text: messageText, ...(images.length ? {images} : {})};
    if(!native) this.echoes.set(pending.request_id, {entry, known: new Set(mergeEntries(before.entries, before.chat.entries).map(entryKey)), turn: steering ? before.chat.turn_id : undefined, steering});
    // Preserve the current live turn before appending a steering message.
    this.update({submitting: true, error: "", entries:native ? before.entries : [...mergeEntries(before.entries, before.chat.entries), entry]});
    this.update({draft: ""}); this.draftChanged();
    try {
      let chat: ChatState;
      if (steering) {
        const result = await this.options.request<{chat:ChatState;accepted:string;pending?:boolean}>(`${this.base()}/chat/steer`, {method:"POST",body:JSON.stringify({text: messageText,images,request_id:pending.request_id,turn_id:pending.turn_id,run_id:pending.run_id})});
        if (result.pending) { if (!this.snapshot.draft && this.supplement) this.update({draft:text}); this.apply(result.chat); this.draftChanged(); return; }
        if (result.accepted !== pending.request_id) throw new Error(uiText("补充消息未确认，草稿已保留"));
        chat = result.chat;
      } else if (!before.session) {
        // Show the local message before Git runs. Only send once the isolated directory is ready.
        if (prepareWorktree) {
          try { pending.cwd = await prepareWorktree(); }
          catch (error) { this.pending = undefined; throw error; }
        }
        const result = await this.options.request<{session: Session; chat: ChatState}>("/api/sessions/new", {method: "POST", body: JSON.stringify(pending satisfies CreateSessionInput)}).catch(async error => {
          // Fetch can reject in the parent frame before agy finishes starting.
          if (createProvider !== "agy" || !["TypeError", "TimeoutError", "NetworkError"].includes(error?.name)) throw error;
          try {
            return await this.options.request<{session: Session; chat: ChatState}>(`/api/session-creations/${encodeURIComponent(pending.request_id)}`);
          } catch (receiptError) {
            if ((receiptError as {code?: string})?.code === "agy_creation_timeout") throw receiptError;
            throw new Error(uiText("与 Nitra 的连接中断，无法确认首条消息是否已发送。请先刷新对话列表，避免重复发送。"));
          }
        });
        const createdProvider = normalizeProvider(result.session.provider || createProvider);
        const session = {...result.session, provider: result.session.provider || createdProvider};
        this.update({session, provider: createdProvider, capabilities: createdProvider === this.snapshot.provider && !isCloudSession(session) ? this.snapshot.capabilities : defaultCapabilities(createdProvider, isCloudSession(session))}); this.options.created(session); chat = result.chat;
      } else {
        chat = await this.options.request<ChatState>(`${this.base()}/chat`, {method: "POST", body: JSON.stringify({text: messageText, native_command:native, ...(images.length ? {images} : {}), request_id: pending.request_id, ...(Object.keys(settings).length ? {settings} : {})})});
      }
      if (steering && this.supplement?.id === pending.request_id) this.supplement = undefined;
      this.update({nativeResumeNotice:undefined});
      this.settleAttachments(attachments);
      this.pending = undefined; if (!steering) this.submitted = {id: chat.id, text, attachments}; this.apply(chat); this.draftChanged();
      if (steering && !chat.busy) void this.history();
      if (!before.session) this.clearCreationDraft();
    } catch (error) {
      // Recover an acknowledged turn after a lost POST response. Never resend it.
      if (before.session) {
        try {
          const chat = await this.options.request<ChatState>(`${this.base()}/chat`);
          if ((!steering && chat.id === pending.request_id) || (steering && chat.accepted_inputs?.includes(pending.request_id))) { this.settleAttachments(attachments); this.pending = undefined; if (!steering) this.submitted = {id: chat.id, text, attachments}; this.apply(chat); this.draftChanged();
      if (steering && !chat.busy) void this.history();
      if (!before.session) this.clearCreationDraft(); return; }
        } catch { /* Keep the same idempotency key for an explicit retry. */ }
      }
      if (!before.session && createProvider === "agy" && (error as {code?:string})?.code === "agy_creation_timeout") this.retryCreationID = pending.request_id;
      // An event may have confirmed delivery while the POST was failing.
      if (steering && this.supplement?.id !== pending.request_id) return;
      if (steering && this.supplement) this.supplement.error = (error as Error).message;
      this.removeEcho(pending.request_id);
      if (restoreDraftOnError && !this.snapshot.draft) {
        this.update({draft: text}); this.draftChanged();
      }
      this.update({error: (error as Error).message});
      throw error;
    } finally { this.update({submitting: false}); }
  };
  private settleAttachments(attachments:readonly Attachment[]) {
    const sent=new Set(attachments.map(a=>a.id));
    this.draftAttachments=this.draftAttachments.filter(a=>!sent.has(a.id));
  }
  private restoreDraft(record: DraftRecord) {
    this.reading = {...record.reading};
    this.queuedDrafts=record.queued||[];
    this.draftQuote=record.quote;
    this.draftAttachments = [...restoreImages(record.images), ...restoreFiles(record.files)];
    for (const [key, draft] of Object.entries(record.questions || {})) {
      if (key.startsWith('["async",') && draft && typeof draft === "object") this.questionDrafts.set(key, draft);
    }
    if (record.provider) this.providerChosen = true;
    const restoredProvider = !this.snapshot.session && !this.isNitraAssistant() && record.provider ? normalizeProvider(record.provider) : this.snapshot.provider;
    const cloudAllowed = !this.snapshot.session && !this.isNitraAssistant() && this.options.environment === "local";
    const savedCloud = typeof record.cloudEnvironment === "string" ? record.cloudEnvironment : undefined;
    if (cloudAllowed && savedCloud !== undefined) this.lastCloudEnvironment = savedCloud;
    const cloudEnvironment = cloudAllowed && (this.draftExecution === "cloud" || this.draftExecution === undefined && savedCloud !== undefined) ? this.lastCloudEnvironment : undefined;
    this.update({draft:record.text,cloudEnvironment,provider:restoredProvider,composer:restoredProvider===this.snapshot.provider?this.snapshot.composer:undefined,capabilities:defaultCapabilities(restoredProvider, isCloudSession(this.snapshot.session)),settings:this.snapshot.session ? record.settings : newConversationSettings(record.settings),project:record.project || this.snapshot.project,draftRestore:this.snapshot.draftRestore+1});
  }
  private loadDraft() { return this.draftPersistence.load(); }
  private draftChanged() { this.draftPersistence.changed(); }
  persist = () => this.draftPersistence.persist();
  flushDraft = () => this.draftPersistence.flush();
  private clearCreationDraft() {
    if (!this.options.persistDraft) return;
    const key=conversationKey(this.options,null);
    const empty:DraftRecord={text:"",images:[],settings:{},project:"",reading:{top:0,bottom:true,anchor:"",offset:0},updated:Date.now()+1};
    this.draftPersistence.write(key,empty);
  }
  loadDetailedOptions = () => {
    if (!this.agyDetailsRequested && this.snapshot.optionsLoading) this.defaultsRefreshPending = true;
    this.agyDetailsRequested = true;
    return this.loadOptions();
  };
  private optionsFailed(error: unknown) {
    if (error instanceof TypeError) {
      this.retryOptions = true;
      this.connectionFailed(uiText("连接中断，状态待确认"));
    } else this.update({error:redactExecution((error as Error).message)});
  }
  loadOptions = async () => {
    if(this.snapshot.optionsLoading) return;
    this.defaultsRefreshPending = false;
    this.retryOptions = false;
    this.update({optionsLoading:true});
    if (!this.snapshot.session && !this.defaultAgentLoaded && !this.providerChosen && !this.options.readOnly && !this.isNitraAssistant()) {
      this.defaultAgentLoaded = true;
      try {
        const preferred = await this.options.request<{provider?:AgentProvider}>("/api/settings/default-agent");
        if (!this.providerChosen && !this.snapshot.session) {
          const provider = normalizeProvider(preferred.provider);
          this.update({provider, capabilities:defaultCapabilities(provider)});
        }
      } catch { /* Older backends retain the built-in Codex default. */ }
    }
    const provider = normalizeProvider(this.snapshot.session?.provider || this.snapshot.provider);
    if (isCloudSession(this.snapshot.session)) {
      try { this.update({context:await this.options.request<ChatContext>(this.base()+"/context")}); }
      catch (error) { this.optionsFailed(error); }
      finally { this.update({optionsLoading:false}); }
      return;
    }
    try {
      const optionsPath = provider !== "codex" ? `/api/agents/chat-options?provider=${provider}${provider === "agy" && !this.agyDetailsRequested ? "&basic=1" : ""}` : "/api/codex/chat-options";
      const [catalog,context] = await Promise.all([this.options.readOnly ? Promise.resolve({models:[],modes:[]}) : this.options.request<{models:ChatModel[];modes:string[];composer?:Snapshot["composer"];defaults?:ConversationDefaults;capabilities?:ProviderCapabilities}>(optionsPath),this.snapshot.session ? this.options.request<ChatContext>(`${this.base()}/context`) : Promise.resolve(undefined)]);
      if (normalizeProvider(this.snapshot.session?.provider || this.snapshot.provider) !== provider) return;
      // A retained draft can keep using its acknowledged provider options while
      // they refresh. A different provider still waits for its first catalog.
      if (!this.snapshot.session) this.connectionRecovered();
      this.optionsReadyFor = provider;
      this.update({composer:"composer" in catalog ? catalog.composer : undefined,models:catalog.models||[],modes:catalog.modes||[],defaults:("defaults" in catalog ? catalog.defaults : undefined)||{},capabilities:("capabilities" in catalog && catalog.capabilities) ? catalog.capabilities : defaultCapabilities(provider),context});
    } catch(error){if (normalizeProvider(this.snapshot.session?.provider || this.snapshot.provider) === provider) this.optionsFailed(error);}
    finally{
      const refresh = this.defaultsRefreshPending;
      this.defaultsRefreshPending = false;
      this.update({optionsLoading:false});
      if (refresh && this.connected) void this.loadOptions();
    }
  };
  setSearch = (search:string) => this.update({search,searchError:""});
  searchAll = async () => {
    if(this.snapshot.searching || !this.snapshot.session) return;
    this.update({searching:true,searchError:""});
    try {while(this.snapshot.cursor && this.connected){const cursor=this.snapshot.cursor;await this.history(true);if(this.snapshot.historyError)throw new Error(this.snapshot.historyError);if(cursor===this.snapshot.cursor)throw new Error(uiText("历史正在加载，请稍后重试"));}}
    catch(error){this.update({searchError:(error as Error).message});}
    finally{this.update({searching:false});}
  };
  manage = async (action:string,name?:string,turn="") => {
    if(!this.snapshot.session || this.snapshot.managing || this.options.readOnly) return;
    this.update({managing:true,error:""});
    if(action==="fork" && this.forkRequest?.turn!==turn)this.forkRequest={id:crypto.randomUUID(),turn};
    try {
      const result=await this.options.request<{session:Session}>(`${this.base()}/manage`,{method:"POST",body:JSON.stringify({action,name,turn_id:turn,request_id:action==="fork"?this.forkRequest?.id:undefined})});
      if(action!=="fork")this.update({session:{...this.snapshot.session,...result.session}});
      else this.forkRequest=undefined;
      this.options.managed?.(result.session,action);
    } catch(error){this.update({error:(error as Error).message});}
    finally{this.update({managing:false});}
  };
  handoff = async () => {
    if (this.options.readOnly) return;
    if (!this.snapshot.chat.can_handoff || this.snapshot.chat.busy || this.snapshot.submitting) return;
    this.handoffID ||= crypto.randomUUID();
    this.update({submitting: true, error: ""});
    try { this.apply(await this.options.request<ChatState>(`${this.base()}/chat/handoff`, {method: "POST", body: JSON.stringify({request_id: this.handoffID})})); }
    catch (error) { this.update({error: (error as Error).message}); }
    finally { this.update({submitting: false}); }
  };
  private async reconcileAction(error: unknown, runID?: string) {
    if (this.snapshot.chat.id !== runID) return
    const status = (error as {status?: number}).status
    if (status === 409 || !status || status >= 500) await this.poll()
    if (this.snapshot.chat.id !== runID) return
    this.update({error: status === 409 ? uiText("该请求已处理或已过期，已刷新状态。") : redactExecution((error as Error).message)})
  }
  stop = async () => {
    if (this.snapshot.chat.external || this.snapshot.connectionFailure) return;
    if (this.options.readOnly) return;
    const {chat, stopping} = this.snapshot;
    if (!chat.busy || !chat.id || stopping || chat.status === "stopping") return;
    this.update({stopping: true, error: ""});
    try { this.apply(await this.options.request<ChatState>(`${this.base()}/chat/stop`, {method: "POST", body: JSON.stringify({run_id: chat.id})})); }
    catch (error) { await this.reconcileAction(error, chat.id); }
    finally { this.update({stopping: false}); }
  };
  openApprovalURL = async (approval: Approval) => {
    if (this.options.readOnly) return;
    const {chat, stopping} = this.snapshot;
    if (this.snapshot.connectionFailure || approval.redacted || this.openingApproval || stopping || !chat.busy || chat.status === "stopping") return;
    this.openingApproval = true;
    this.update({error: ""});
    try { await this.options.request(`${this.base()}/chat/approval/open`, {method: "POST", body: JSON.stringify({run_id: chat.id, approval_id: approval.id})}); }
    catch (error) { await this.reconcileAction(error, chat.id); }
    finally { this.openingApproval = false; }
  };
  answer = async (approval: Approval, decision: string, answers: Record<string, string[]>, content?: Record<string, unknown>) => {
    if (this.options.readOnly || this.snapshot.stopping || this.snapshot.chat.status === "stopping" || approval.redacted && (decision.startsWith("amendment-") || approval.choices?.some(c => c.id === decision && c.accepts) || decision === "accept")) return;
    const asyncQuestion = approval.delivery === "async";
    if (this.snapshot.connectionFailure || this.snapshot.session?.archived) return;
    if (asyncQuestion) {
      const current = this.question();
      if (current?.delivery !== "async" || current.id !== approval.id || current.turn_id !== approval.turn_id ||
          current.question_status === "pending" || this.snapshot.chat.blocked || this.snapshot.chat.external && this.snapshot.chat.busy) return;
    }
    if (this.snapshot.answering || this.snapshot.submitting || !asyncQuestion && !this.snapshot.chat.busy) return;
    this.update({answering: approval.id, error: ""});
    const runID = this.snapshot.chat.id;
    try {
      const chat = await this.options.request<ChatState>(this.base() + (asyncQuestion ? "/chat/question" : "/chat/approval"), {method: "POST", body: JSON.stringify(asyncQuestion
        ? {run_id: this.snapshot.chat.turn_id === approval.turn_id ? runID : undefined, item_id: approval.id, turn_id: approval.turn_id, decision, answers}
        : {run_id: runID, approval_id: approval.id, decision, answers, ...(content === undefined ? {} : {content})})});
      if (asyncQuestion) this.resolvedQuestions.add(JSON.stringify([approval.turn_id, approval.id]));
      this.questionDrafts.delete(questionDraftKey(approval, runID));
      if (this.snapshot.chat.id === runID || this.snapshot.chat.id === chat.id) this.apply(chat);
      this.draftChanged();
      if (asyncQuestion) { this.persist(); void this.history(); }
    }
    catch (error) { await this.reconcileAction(error, runID); }
    finally { this.update({answering: null}); }
  };
}
