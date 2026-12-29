import {useTopicReader} from "../runtime/reader"
import {useReferences} from "./references"
import {currentBotTopic,freshID} from "@/entities/conversations/bot-topic"
import {listTopics,useTopicHeader,type Topic} from "./topics"
import type {BotRequest} from "../runtime/api"
import {AgentIcon} from "@/entities/conversations/agent-icon"
import {useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, createContext, useContext, useId} from "react"
import {ExportedMessageRepository, MessageNotSentError, useAuiState, useExternalStoreRuntime, type ThreadMessage} from "@assistant-ui/react"
import {ConversationHeader} from "@/shared/ui/conversation-surface"
import {ApprovalForm, AssistantMessage, ConversationPanel, MarkdownText, VoiceContext, useCodexDictation} from "@/features/conversations/ui/conversation-panel"
import {
  AlertCircle,
  Bell,
  SendHorizontal,
  CheckCircle2,
  LoaderCircle,

} from "lucide-react"
import {uiText} from "@/shared/i18n"
import {Button} from "@/shared/ui/primitives/button"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {
  requestJSON,
  assistantRequestID,
  fetchAssistantState,
  fetchAssistantTimeline,
  fetchProviderModels,
  markAssistantRead,
  sendAssistantMessage,

  stopAssistantRun,
  subscribeAssistantStream,
  updateAssistantProfile,
} from "../runtime/api"
import type {
  AssistantLiveState,
  AssistantPageContext,
  AssistantProfile,
  AssistantProvider,
  ProviderModelOption,
  TimelineItem, ToolActivity,
  DispatchState, ActionProposal,
} from "../model/types"
import {ConversationPreview, DelegationComposer, DelegationCard, DispatchChoice} from "./delegation"
import {AccessDialog} from "./access"
import {GroupCard, stageLabel} from "./group"
import {MemoryDrawer} from "./memory-drawer"

import {PROVIDERS} from "../model/types"

function parseNitraLink(href: string) {
  if (!href.startsWith("#/")) return null
  const [pathPart, queryPart] = href.slice(1).split("?")
  const params = new URLSearchParams(queryPart || "")
  const projectMatch = pathPart.match(/^\/projects\/([^/]+)$/)
  if (projectMatch) {
    return {
      kind: "project" as const,
      id: decodeURIComponent(projectMatch[1]),
      directory: params.get("directory") || undefined,
      environment: params.get("environment") || "local",
    }
  }
  const sessionPathMatch = pathPart.match(/^\/sessions\/([^/]+)$/)
  if (sessionPathMatch) {
    return {
      kind: "session" as const,
      run: params.get("run") || undefined,
      id: decodeURIComponent(sessionPathMatch[1]),
      environment: params.get("environment") || "local",
    }
  }
  if (pathPart === "/sessions" && params.get("session")) {
    return {
      kind: "session" as const,
      run: params.get("run") || undefined,
      id: params.get("session") || "",
      environment: params.get("environment") || "local",
    }
  }
  const taskMatch = pathPart.match(/^\/tasks\/([^/]+)$/)
  if (taskMatch) {
    return {kind: "task" as const, id: decodeURIComponent(taskMatch[1])}
  }
  return null
}

function formatTime(ms: number): string {
  if (!ms) return ""
  const d = new Date(ms)
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  if (sameDay) {
    return d.toLocaleTimeString(undefined, {hour: "2-digit", minute: "2-digit", hour12: false})
  }
  return d.toLocaleString(undefined, {month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false})
}

function toolDisplayName(name: string): string {
  const labels: Record<string, string> = {
    project_list: "读取项目列表",
    agent_list: "选择 Agent",
    dispatch_task: "正在识别项目和执行环境…",
    agent_delegate: "交给 Agent",
    agent_plan: "多步委派",
    agent_control: "调整委派",
    agent_status: "查看对话状态",
    agent_result: "查看结果",
    agent_continue: "继续对话",
    list_projects: "读取项目列表",
    get_project: "检查项目与 Worktree",
    list_sessions: "查看对话状态",
    get_session_summary: "读取对话详情",
    search_conversations: "搜索历史对话",
    list_tasks: "查看任务列表",
    get_task: "读取任务上下文",
    list_issues: "查看关联 Issues",
    personal_memory_search: "检索个人记忆",
    personal_memory_list: "浏览个人记忆",
    personal_memory_upsert: "更新个人记忆",
    personal_memory_delete: "删除个人记忆",
  }
  return uiText(labels[name] || name)
}

export function AssistantPage({context}: {context: AssistantPageContext}) {
  const key=context.runQuery?"nitra.bot.query":"nitra.bot.last"
  const [id,setId]=useState<number>()
  const [epoch,reset]=useState(0)
  const writes=useRef(Promise.resolve())
  const select=useCallback((next:number,remount=false)=>{
    localStorage.setItem(key,String(next))
    if(key==="nitra.bot.last")writes.current=writes.current.then(()=>requestJSON<void>({token:context.csrfToken,topic:next},"/api/assistant/topics",{method:"POST",body:JSON.stringify({action:"open"})})).catch(()=>{})
    setId(next)
    if(remount)reset(n=>n+1)
  },[key,context.csrfToken])
  useEffect(()=>{
    const saved=localStorage.getItem(key)
    if(saved!==null&&Number.isSafeInteger(Number(saved))){select(Number(saved));return}
    if(context.runQuery){select(freshID());return}
    let valid=true
    currentBotTopic(()=>listTopics(context.csrfToken)).then(id=>{if(valid)select(id)}).catch(()=>{if(valid)select(freshID())})
    return ()=>{valid=false}
  },[key,context.csrfToken,select,context.runQuery])
  return id===undefined?null:<TopicPage key={id+"."+epoch} id={id} context={context} select={select}/>
}

function TopicPage({context,id,select}:{context:AssistantPageContext;id:number;select:(id:number,reset?:boolean)=>void}){
  const {active,runQuery,onUnreadChange,onDispatch}=context
  const csrfToken=useMemo(()=>({token:context.csrfToken,topic:id}),[context.csrfToken,id])
  const [topic,setTopic]=useState<Topic>()
  const topicGeneration=useRef(0)
  const refreshTopic=useCallback(()=>{
    const ticket=++topicGeneration.current
    void listTopics(csrfToken.token,"",0,id).then(({items})=>{if(ticket===topicGeneration.current)setTopic(items[0])}).catch(e=>setError(e.message))
  },[csrfToken,id])
  const paused = !!runQuery && !active
  const [profile, setProfile] = useState<AssistantProfile | null>(null)
  const [live, setLive] = useState<AssistantLiveState | null>(null)
  const [items, setItems] = useState<TimelineItem[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const refs=useReferences(csrfToken,setError)
  const [submitting, setSubmitting] = useState(false)
  const [models, setModels] = useState<ProviderModelOption[]>([])
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [memoryRefreshTick, setMemoryRefreshTick] = useState(0)

  const panel = useRef<HTMLElement>(null)
  const voice = useCodexDictation(panel)
  const titleID = useId()
  const prevBusyRef = useRef(false)

  const dispatchRevision = useRef(0)
  const generation = useRef(0)
  const [preview, setPreview] = useState<DispatchState>()
  const [accessOpen,setAccessOpen]=useState(false)
  const [delegation, setDelegation] = useState<{source?:DispatchState; draft:string; proposal?:ActionProposal; reference?:DispatchState}>()
  const closePreview = useCallback(()=>setPreview(undefined), [])
  useEffect(()=>{
    if (!active) closePreview()
  },[active,closePreview])
  const loadState = useCallback(async () => {
    const ticket = ++generation.current
    try {
      const data = await fetchAssistantState(csrfToken)
      if(ticket !== generation.current) return
      dispatchRevision.current = data.live.dispatch_revision || 0
      setProfile(data.profile)
      refreshTopic()
      prevBusyRef.current = !!data.live?.busy
      setLive(prev=>prev&&prev.revision>data.live.revision?prev:data.live)
      const recent = data.items || []
      setItems(previous => recent.length ? [...previous.filter(item => item.id < recent[0].id), ...recent] : [])
      setHasMore(!!data.has_more)
      setError("")
      onUnreadChange?.(data.profile.unread_count || 0)
    } catch (err) {
      if (ticket === generation.current) setError((err as Error).message || uiText("无法加载 Bot"))
    } finally {
      if (ticket === generation.current) setLoading(false)
    }
  }, [csrfToken, onUnreadChange,refreshTopic])

  useEffect(() => {
    if (!paused) void loadState()
    return () => { generation.current++ }
  }, [loadState, paused])

  // Subscribe to SSE live state updates while mounted.
  useEffect(() => {
    if (paused) return
    const unsubscribe = subscribeAssistantStream(csrfToken, next => {
      if(next.topic_id!==undefined&&next.topic_id!==csrfToken.topic)return
      setLive(next)
      setProfile(prev =>
        prev
          ? {
              ...prev,
              provider: next.busy ? prev.provider : next.provider || prev.provider,
              model: next.busy ? prev.model : next.model ?? prev.model,
              unread_count: next.unread_count,
              memory_count: next.memory_count,
            }
          : prev,
      )
      onUnreadChange?.(next.unread_count || 0)

      // When a run transitions from busy -> idle, reload persisted timeline items and refresh memories.
      const changed = dispatchRevision.current !== (next.dispatch_revision || 0)
      const started=!prevBusyRef.current&&next.busy
      dispatchRevision.current = next.dispatch_revision || 0
      const finished = prevBusyRef.current && !next.busy
      if (changed || finished || started) void loadState()
      if (finished) setMemoryRefreshTick(t => t + 1)
      if (changed) onDispatch?.()
      prevBusyRef.current = next.busy
    })
    return unsubscribe
  }, [csrfToken, onUnreadChange, onDispatch, loadState, paused])

  const unreadCount = topic?.unread && !live?.busy ? items.at(-1)?.id || 0 : 0
  // Mark timeline read when assistant view becomes active.
  useEffect(() => {
    if (!active) return
    if (unreadCount > 0) {
      void markAssistantRead(csrfToken)
        .then(res => {
          setProfile(res.profile)
          setTopic(prev=>prev&&({...prev,unread:false}))
          onUnreadChange?.(res.profile.unread_count || 0)
        })
        .catch(() => {})
    }
  }, [active, csrfToken, unreadCount, onUnreadChange])
  useEffect(()=>{
    if(active) panel.current?.querySelector("textarea")?.focus({preventScroll:true})
  },[active])

  // Load model choices for the currently configured provider.
  const currentProvider = profile?.provider || "codex"
  useEffect(() => {
    let cancelled = false
    setModels([])
    void fetchProviderModels(csrfToken, currentProvider).then(list => {
      if (!cancelled) setModels(list)
    })
    return () => {
      cancelled = true
    }
  }, [csrfToken, currentProvider])

  const handleLoadEarlier = async () => {
    const first = items[0]
    if (!first) return
    try {
      const data = await fetchAssistantTimeline(csrfToken, first.id, 60)
      setItems(prev => [...(data.items || []), ...prev])
      setHasMore(!!data.has_more)
    } catch (err) {
      setError((err as Error).message)

    }
  }

  const handleProviderChange = async (nextProvider: AssistantProvider) => {
    setError("")
    try {
      const res = await updateAssistantProfile(csrfToken, {provider: nextProvider, model: ""})
      setProfile(res.profile)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const handleModelChange = async (nextModel: string) => {
    setError("")
    try {
      const res = await updateAssistantProfile(csrfToken, {model: nextModel})
      setProfile(res.profile)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const visibleItems=useMemo(()=>items.filter(item=>!item.manual_dispatch),[items])
  const focusEditor=useCallback(()=>panel.current?.querySelector("textarea")?.focus({preventScroll:true}),[])
  const updateMemoryCount = useCallback((count:number)=>{
    setProfile(prev=>prev && prev.memory_count!==count ? {...prev,memory_count:count}:prev)
  },[])
  const closeMemory=useCallback(()=>{setMemoryOpen(false);focusEditor()},[focusEditor])
  useEffect(()=>{
    if(!memoryOpen || !active)return
    const handleEscape=(event:KeyboardEvent)=>{if(event.key==="Escape"&&!event.defaultPrevented)closeMemory()}
    window.addEventListener("keydown",handleEscape)
    return ()=>window.removeEventListener("keydown",handleEscape)
  },[memoryOpen,closeMemory,active])

  const pendingSend = useRef<{text:string; id:string} | null>(null)
  const handleSend = async (text: string) => {
    if (!text.trim() || submitting || live?.busy) throw new MessageNotSentError()
    setSubmitting(true)
    setError("")
    try {
      if (pendingSend.current?.text !== text) {
        pendingSend.current = {text, id:assistantRequestID()}
      }
      const res = await sendAssistantMessage(csrfToken, text, false, pendingSend.current.id, runQuery ? true : undefined)
      pendingSend.current = null
      refreshTopic()
      setItems(prev => [...prev, ...[res.user_item,res.reply_item].filter(next=>!prev.some(i=>i.id===next.id))])
      setLive(prev=>prev&&prev.revision>res.live.revision?prev:res.live)
      prevBusyRef.current = res.live.busy
      if (!res.live.busy) void loadState()
    } catch (err) {
      const reason = (err as Error).message || uiText("发送失败")
      setError(reason)
      throw new MessageNotSentError(reason)
    } finally {
      setSubmitting(false)
    }
  }

  const summarize = useEffectEvent((text:string) => {
    // handleSend reports failures inline. Do not overwrite the user's draft.
    void handleSend(text).catch(reason => {
      if (!(reason instanceof MessageNotSentError)) setError(String(reason))
    })
  })
  const summary = runQuery?.summary
  useEffect(() => {
    if (!summary || !active || loading) return
    summary.consume()
    if (live?.busy || submitting) setError(uiText("Bot 正在处理上一条消息，请稍候"))
    else summarize(summary.text)
  }, [summary,active,loading,live?.busy,submitting])

  const handleStop = async () => {
    try {
      await stopAssistantRun(csrfToken)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const openDeepLink = useCallback(
    (href: string) => {
      const parsed = parseNitraLink(href)
      if (!parsed) return false
      if (parsed.kind === "project") {
        context.openProject?.(parsed.id, parsed.directory, parsed.environment)
        return true
      }
      if (parsed.kind === "session") {
        context.openSession?.(parsed.id, parsed.environment, parsed.run)
        return true
      }
      if (parsed.kind === "task") {
        context.openTask?.(parsed.id)
        return true
      }
      return false
    },
    [context],
  )

  const busy = !!live?.busy
  const messageRepository = useMemo(() => ExportedMessageRepository.fromArray(visibleItems.map(item => {
    const streaming = live?.busy && live.active_item_id === item.id
    return {
      id: String(item.id),
      role: item.kind === "user_message" ? "user" as const : "assistant" as const,
      content: streaming ? live.stream_text || "" : item.content,
      createdAt: new Date(item.created_at),
      metadata: {custom: {item}},
      ...(streaming ? {status: {type: "running" as const}} : {}),
    }
  })), [visibleItems, live])
  const runtime = useExternalStoreRuntime<ThreadMessage>({
    adapters: {dictation: voice.adapter},
    messageRepository,
    isRunning: busy,
    isLoading: loading,
    isSendDisabled: busy || submitting || loading,
    hasEarlier: hasMore,
    onLoadEarlier: handleLoadEarlier,
    onCancel: handleStop,
    onNew: async message => {
      const body = message.content.filter(part => part.type === "text").map(part => part.text).join("\n")
      const quote = message.metadata?.custom?.quote as {text: string} | undefined
      const text = quote ? `${quote.text.replace(/^/gm, "> ")}\n\n${body}` : body
      await handleSend([text,refs.text,runQuery?.references()].filter(Boolean).join("\n\n"))
      refs.clear()
    },
  })
  const reader=useTopicReader(csrfToken,runtime,refs.refs,refs.restore,setError)
  const watchScroll=useEffectEvent((view:HTMLElement)=>reader.scroll(view))
  useEffect(()=>{
    if(loading||!active)return
    const view=panel.current?.querySelector<HTMLElement>('[data-slot="aui_thread-viewport"]')
    if(!view)return
    let stop:(()=>void)|undefined
    const frame=requestAnimationFrame(()=>{stop=watchScroll(view)})
    return ()=>{cancelAnimationFrame(frame);stop?.()}
  },[loading,active])
  useEffect(()=>{
    if(loading||runQuery)return
    if(!items.length&&!topic&&!submitting)localStorage.setItem("nitra.bot.blank",String(id))
    else if(localStorage.getItem("nitra.bot.blank")===String(id))localStorage.removeItem("nitra.bot.blank")
  },[loading,runQuery,id,topic,items.length,submitting])
  const header=useTopicHeader({beforeClear:reader.beforeClear,token:context.csrfToken,id,row:topic,revision:live?.dispatch_revision||0,select,
    create:()=>{if(items.length||submitting||live?.busy)select(Number(localStorage.getItem("nitra.bot.blank"))||freshID());else focusEditor()},
    memory:()=>setMemoryOpen(true),settings:()=>setAccessOpen(true),refresh:refreshTopic})
  const openDispatch = (d:DispatchState)=>context.previewSession && !runQuery ? setPreview(d) : context.openSession?.(d.session_id,d.environment_id,d.run_id)
  const [answering, setAnswering] = useState("")
  const draft = ()=>[runtime.thread.composer.getState().text,refs.text].filter(Boolean).join("\n\n")
  return (
    <section className="nitra-assistant-shell" aria-label="Nitra Bot"
      onDragOver={e=>{if(!runQuery&&!delegation&&e.dataTransfer.types.includes("Files"))e.preventDefault()}}
      onDropCapture={e=>{if(!runQuery&&!delegation&&e.dataTransfer.files.length){e.preventDefault();e.stopPropagation();void refs.attach(Array.from(e.dataTransfer.files))}}}
      onPasteCapture={e=>{if(!runQuery&&!delegation&&e.clipboardData.files.length){e.preventDefault();e.stopPropagation();void refs.attach(Array.from(e.clipboardData.files))}}}
      data-memory-open={memoryOpen ? "true" : undefined}>
      <BotContext.Provider value={{live, currentProvider, openDeepLink, query:!!runQuery,
        openDispatch, csrfToken, refresh:loadState,
        pick: proposal=>setDelegation({proposal,draft:String(proposal.arguments?.instruction||proposal.summary||"")}),
        resume: source=>setDelegation({source,draft:runtime.thread.composer.getState().text}),
        openMemory: () => setMemoryOpen(true)}}>
        <VoiceContext.Provider value={voice}>
          <ConversationPanel
            panelRef={panel}
            runtime={runtime}
            header={runQuery ? <ConversationHeader titleID={titleID} title={uiText("向 Bot 查询（只读）")}/> : <ConversationHeader titleID={titleID} title={header.title} actions={header.actions} />}
            beforeThread={error && (
              <div className="nitra-assistant-banner-error" role="alert">
                <AlertCircle size={14} aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}
            afterThread={live?.approval && <div className="max-h-[40%] shrink-0 space-y-2 overflow-y-auto border-t p-4" aria-live="polite">
              <ApprovalForm key={live.approval.id} approval={live.approval} disabled={!busy || !!answering} sending={answering === live.approval.id}
                answer={async (approval, decision, _answers, content) => {
                  setAnswering(approval.id)
                  setError("")
                  try {
                    await requestJSON(csrfToken, "/api/assistant/approval", {
                      method: "POST", body: JSON.stringify({approval_id: approval.id, decision, content}),
                    })
                  } catch (err) {
                    setError((err as Error).message)
                  } finally {
                    setAnswering("")
                  }
                }} />
            </div>}
            composerRunning={busy || submitting}
            composerInput={{
              placeholder: runQuery ? uiText("询问运行进展或请求汇总…") : uiText("询问任何问题，或交给 Agent 处理…"),
              "aria-label": uiText("发送给 Bot 的消息"),
            }}
            thread={{
              composer: delegation && <DelegationComposer key={delegation.proposal?.id || delegation.source?.delegation_id || delegation.reference?.delegation_id || "new"}
                csrfToken={csrfToken} {...delegation} refresh={loadState} close={()=>setDelegation(undefined)}/>,
              autoFocus: active,
              dockComposer: loading || !!visibleItems.length,
              composerControls:!runQuery&&<Button variant="ghost" size="sm" className="bot-delegate" title={uiText("交给 Agent")} aria-label={uiText("交给 Agent")}
                disabled={!!delegation||loading} onClick={()=>setDelegation({draft:draft()})}>
                <SendHorizontal size={14}/><span>{uiText("交给 Agent")}</span>
              </Button>,
              components: {AssistantMessage: BotMessage, Text: BotText},
              composerLeadingControls: <>
                {!runQuery&&refs.controls}
                <div className="nitra-assistant-select-wrap">
                  <span hidden>{PROVIDERS.map(p=><span key={p.value} data-icon-for={p.value}><AgentIcon agent={p.value} decorative/></span>)}</span><AgentIcon agent={currentProvider} decorative/><NativeSelect
                    data-agent-picker="" value={currentProvider}
                    disabled={busy || submitting || loading}
                    onChange={event => void handleProviderChange(event.target.value as AssistantProvider)}
                    aria-label={uiText("Bot 引擎")}
                  >
                    {PROVIDERS.map(p => (
                      <Option key={p.value} value={p.value}>
                        {p.label}
                      </Option>
                    ))}
                  </NativeSelect>
                </div>

                <div className="nitra-assistant-select-wrap">
                  <NativeSelect
                    value={profile?.model || ""}
                    disabled={busy || submitting || loading}
                    onChange={event => void handleModelChange(event.target.value)}
                    aria-label={uiText("模型")}
                  >
                    <Option value="">{uiText("默认模型")}</Option>
                    {models.map(m => (
                      <Option key={m.model} value={m.model}>
                        {m.displayName || m.model}
                      </Option>
                    ))}
                  </NativeSelect>
                </div>
              </>,
              emptyState: (
                loading ? <span aria-busy="true" /> : runQuery ? <span>{uiText("询问运行进展或请求汇总…")}</span> : <section className="nitra-assistant-welcome" aria-label={uiText("开始使用 Bot")}>
                  <div className="nitra-assistant-welcome-mark"><img src="/nitra.svg" alt="" width={36} height={36}/></div>
                  <h2>{uiText("有什么可以帮你？")}</h2>
                </section>
              ),
            }}
          />
        </VoiceContext.Provider>
      </BotContext.Provider>

      {active && preview && context.previewSession &&
        <ConversationPreview dispatch={preview} mount={context.previewSession} close={closePreview}/>}
      {active && accessOpen && <AccessDialog csrfToken={csrfToken} dispatch={profile?.dispatch} setProfile={setProfile} close={()=>setAccessOpen(false)} refresh={loadState}
        open={link=>{setAccessOpen(false);openDispatch(link)}}
        resume={source=>{setAccessOpen(false);setDelegation({source,draft:draft()})}}
        reference={reference=>{setAccessOpen(false);setDelegation({reference,draft:draft()})}}/>}
      {active&&header.dialog}
      <MemoryDrawer
        open={memoryOpen}
        csrfToken={csrfToken.token}
        refreshTick={memoryRefreshTick}
        onClose={closeMemory}
        onChanged={updateMemoryCount}
      />
    </section>
  )
}

const BotContext = createContext<{
  query: boolean
  live: AssistantLiveState | null
  currentProvider: AssistantProvider
  openDeepLink: (href: string) => boolean
  openDispatch: (d:DispatchState)=>void
  csrfToken: BotRequest
  refresh: ()=>void
  pick: (proposal:ActionProposal)=>void
  resume: (d:DispatchState)=>void
  openMemory: () => void
} | null>(null)

function BotLink({href, children}: {href?: string; children?: React.ReactNode}) {
  const bot = useContext(BotContext)
  if (href && parseNitraLink(href)) {
    return <button type="button" className="nitra-assistant-deep-link" onClick={() => bot?.openDeepLink(href)}>
      {children}
    </button>
  }
  return <a href={href} target="_blank" rel="noopener noreferrer" className="nitra-assistant-ext-link">{children}</a>
}

function BotText() {
  return <MarkdownText components={{a: BotLink}} />
}

function BotMessage() {
  const bot = useContext(BotContext)
  const item = useAuiState(state => state.message.metadata.custom.item as TimelineItem)
  if (!bot) return null
  if (!item) return <AssistantMessage />
  const {live, currentProvider, openMemory} = bot
  const busy = !!live?.busy
  // The board already owns the live cards, approvals and feed. Keep its
  // embedded Bot history navigable without mounting a second set of readers.
  if (bot.query && (item.payload.group || item.payload.dispatch)) {
    const {group,dispatch} = item.payload
    const link = (d:DispatchState) => <button type="button" className="nitra-assistant-deep-link"
      disabled={!d.session_id} onClick={() => bot.openDispatch(d)}>
      {d.title || d.session_id || d.provider} · {stageLabel(d.status)}
    </button>
    if (group) return <details className="bot-group">
      <summary>{group.title} · {stageLabel(group.status)}</summary>
      {group.steps.map(step => <div key={step.id}>
        {step.dispatch ? link(step.dispatch) : [step.title,stageLabel(step.status)].join(" · ")}
      </div>)}
    </details>
    if (dispatch) return link(dispatch)
  }

  const proposal=item.payload.proposal
  if (proposal?.action==="dispatch_choice") {
    return <DispatchChoice key={proposal.id} proposal={proposal} csrfToken={bot.csrfToken} refresh={bot.refresh} readOnly={!!bot.query}/>
  }
  if (proposal?.action==="select_project") {
    return <article className="nitra-assistant-event-card">
      <strong>{proposal.title}</strong>
      <details><summary>{uiText("执行指令")}</summary>{String(proposal.arguments?.instruction||proposal.summary||"")}</details>
      {!bot.query && proposal.status==="pending" && <Button variant="outline" size="sm" onClick={()=>bot.pick(proposal)}>{proposal.arguments?.delegation_id?uiText("继续对话"):uiText("请选择项目")}</Button>}
    </article>
  }
  if(item.payload.group) return <GroupCard csrfToken={bot.csrfToken} refresh={bot.refresh} item={item}
    group={item.payload.group} open={bot.openDispatch} resume={bot.resume}/>
  if (item.kind === "dispatch_card" && item.payload.dispatch) {
    return <DelegationCard csrfToken={bot.csrfToken} item={item} dispatch={item.payload.dispatch} open={bot.openDispatch} resume={bot.resume}/>
  }

  if (item.kind === "proactive_alert" || item.kind === "briefing") {
    return (
      <article className="nitra-assistant-event-card">
        <div className="nitra-assistant-event-card-head">
          <Bell size={14} aria-hidden="true" />
          <strong>{item.payload.alert?.title || uiText("工作台简报")}</strong>
          <time className="nitra-assistant-time">{formatTime(item.created_at)}</time>
        </div>
        <AssistantMessage />
      </article>
    )
  }

  // Assistant reply (live streaming or completed)
  const isStreaming = busy && live?.active_item_id === item.id
  const displayText = isStreaming ? live?.stream_text : item.content
  const tools = isStreaming ? live?.tools || [] : item.payload.tools || []
  const memoryUpdates = isStreaming
    ? live?.memory_updates || []
    : item.payload.memory_updates || []
  const itemError = isStreaming ? live?.error : item.payload.error

  return (
    <article>
      <div className="nitra-assistant-reply-body">
        {tools.length>0&&<ToolGroup tools={tools} streaming={isStreaming}/>}
        {(displayText||!isStreaming)&&<AssistantMessage />}
        {!displayText && isStreaming && !tools.length && !live?.approval &&
          <div className="nitra-assistant-thinking"><LoaderCircle size={14} className="nitra-spin"/>{uiText("思考中…")}</div>}
        {itemError && (
          <div className="nitra-assistant-inline-error" role="alert">
            <AlertCircle size={13} aria-hidden="true" />
            <span>{itemError}</span>
          </div>
        )}

        <div className="nitra-assistant-reply-foot">
          {memoryUpdates.length > 0 && (
            <button
              type="button"
              className="nitra-assistant-memory-pill"
              onClick={() => openMemory()}
            >
              <CheckCircle2 size={12} aria-hidden="true" />
              <span>
                {uiText("已自动更新 {0} 条个人记忆", memoryUpdates.length)}：
                {memoryUpdates.map(u => u.title).join("、")}
              </span>
            </button>
          )}
          <span className="nitra-assistant-meta-stamp">
            {item.payload.provider || currentProvider}
            {item.payload.model ? ` · ${item.payload.model}` : ""}
            {" · "}
            {formatTime(item.created_at)}
          </span>
        </div>
      </div>
    </article>
  )
}

function ToolGroup({tools,streaming}:{tools:ToolActivity[];streaming:boolean}){
 const running=streaming&&tools.slice().reverse().find(tool=>tool.status==="running")
 const failed=tools.filter(tool=>tool.status==="failed")
 return <details className="bot-tools" open={failed.length>0||undefined}>
  <summary>
   {running?<><LoaderCircle size={13} className="nitra-spin"/> {toolDisplayName(running.name)}…</>:
    failed.length?<span role="alert">{uiText("{0} 项操作失败",failed.length)}</span>:
    tools.every(tool=>tool.status==="completed")?uiText("已完成 {0} 项操作",tools.length):uiText("{0} 项操作",tools.length)}
  </summary>
  {tools.map((tool,index)=><details key={tool.id||`${tool.name}-${index}`} open={tool.status==="failed"||undefined}>
   <summary>{tool.status==="failed"?<AlertCircle size={12}/>:tool.status==="completed"?<CheckCircle2 size={12}/>:null} {toolDisplayName(tool.name)}</summary>
   {tool.input&&<pre>{uiText("输入")} · {tool.input}</pre>}
   {tool.summary&&<pre>{tool.status==="failed"?uiText("错误"):uiText("输出")} · {tool.summary}</pre>}
   {!tool.summary&&!tool.input&&<small>{tool.status}</small>}
  </details>)}
 </details>
}
