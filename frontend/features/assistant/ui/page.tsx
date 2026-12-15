import {useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent} from "react"
import Markdown from "react-markdown"
import remarkGfm from "remark-gfm"
import {
  AlertCircle,
  ArrowUp,
  Bell,
  Brain,
  CheckCircle2,
  LoaderCircle,
  MessageSquarePlus,
  Sparkles,
  Square,
  Wrench,
} from "lucide-react"
import {uiText} from "@/shared/i18n"
import {Button} from "@/shared/ui/primitives/button"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {
  fetchAssistantState,
  fetchAssistantTimeline,
  fetchProviderModels,
  markAssistantRead,
  sendAssistantMessage,
  startAssistantNewTopic,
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
  TimelineItem,
} from "../model/types"
import {MemoryDrawer} from "./memory-drawer"

const PROVIDERS: {value: AssistantProvider; label: string}[] = [
  {value: "codex", label: "Codex"},
  {value: "agy", label: "Antigravity"},
  {value: "cursor", label: "Cursor"},
  {value: "opencode", label: "OpenCode"},
  {value: "pi", label: "Pi"},
]

const STARTERS = [
  "盘点一下所有已注册项目，看看哪些 worktree 有未提交改动",
  "看看现在有哪些运行中、待审批或失败的对话和任务",
  "记住我的日常开发偏好：功能分支用 feat/ 前缀，提交前先跑单测",
]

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
      id: decodeURIComponent(sessionPathMatch[1]),
      environment: params.get("environment") || "local",
    }
  }
  if (pathPart === "/sessions" && params.get("session")) {
    return {
      kind: "session" as const,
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
  const {csrfToken, active} = context
  const [profile, setProfile] = useState<AssistantProfile | null>(null)
  const [live, setLive] = useState<AssistantLiveState | null>(null)
  const [items, setItems] = useState<TimelineItem[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState("")
  const [draft, setDraft] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [models, setModels] = useState<ProviderModelOption[]>([])
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [memoryRefreshTick, setMemoryRefreshTick] = useState(0)

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const stickBottomRef = useRef(true)
  const prevBusyRef = useRef(false)

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [])

  const loadState = useCallback(async () => {
    try {
      const data = await fetchAssistantState(csrfToken)
      setProfile(data.profile)
      setLive(data.live)
      setItems(data.items || [])
      setHasMore(!!data.has_more)
      setError("")
      context.onUnreadChange?.(data.profile.unread_count || 0)
    } catch (err) {
      setError((err as Error).message || uiText("无法加载 Nitra 助手"))
    } finally {
      setLoading(false)
    }
  }, [csrfToken, context])

  useEffect(() => {
    void loadState()
  }, [loadState])

  // Subscribe to SSE live state updates while mounted.
  useEffect(() => {
    const unsubscribe = subscribeAssistantStream(csrfToken, next => {
      setLive(next)
      setProfile(prev =>
        prev
          ? {
              ...prev,
              provider: next.provider || prev.provider,
              model: next.model ?? prev.model,
              unread_count: next.unread_count,
              memory_count: next.memory_count,
            }
          : prev,
      )
      context.onUnreadChange?.(next.unread_count || 0)

      // When a run transitions from busy -> idle, reload persisted timeline items and refresh memories.
      if (prevBusyRef.current && !next.busy) {
        void loadState()
        setMemoryRefreshTick(t => t + 1)
      }
      prevBusyRef.current = next.busy
    })
    return unsubscribe
  }, [csrfToken, context, loadState])

  const unreadCount = profile?.unread_count || 0
  // Mark timeline read when assistant view becomes active.
  useEffect(() => {
    if (!active) return
    if (unreadCount > 0) {
      void markAssistantRead(csrfToken)
        .then(res => {
          setProfile(res.profile)
          context.onUnreadChange?.(res.profile.unread_count || 0)
        })
        .catch(() => {})
    }
    inputRef.current?.focus({preventScroll: true})
  }, [active, csrfToken, unreadCount, context])

  // Load model choices for the currently configured provider.
  const currentProvider = profile?.provider || "codex"
  useEffect(() => {
    let cancelled = false
    void fetchProviderModels(csrfToken, currentProvider).then(list => {
      if (!cancelled) setModels(list)
    })
    return () => {
      cancelled = true
    }
  }, [csrfToken, currentProvider])

  const scrollSignal = `${items.length}:${live?.stream_text?.length || 0}:${live?.tools?.length || 0}`
  // Keep viewport pinned to bottom when streaming or receiving new items if user hasn't scrolled up.
  useEffect(() => {
    if (scrollSignal && stickBottomRef.current) {
      scrollToBottom()
    }
  }, [scrollSignal, scrollToBottom])

  const handleScroll = () => {
    const el = scrollRef.current
    if (!el) return
    stickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 96
  }

  const handleLoadEarlier = async () => {
    const first = items[0]
    if (!first || loadingMore) return
    setLoadingMore(true)
    try {
      const data = await fetchAssistantTimeline(csrfToken, first.id, 60)
      setItems(prev => [...(data.items || []), ...prev])
      setHasMore(!!data.has_more)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoadingMore(false)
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

  const handleNewTopic = async () => {
    setError("")
    try {
      const res = await startAssistantNewTopic(csrfToken)
      setItems(prev => [...prev, res.item])
      stickBottomRef.current = true
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const handleSend = async (explicitText?: string) => {
    const text = (explicitText ?? draft).trim()
    if (!text || submitting || live?.busy) return
    setSubmitting(true)
    setError("")
    stickBottomRef.current = true
    if (explicitText === undefined) setDraft("")
    try {
      const res = await sendAssistantMessage(csrfToken, text)
      setItems(prev => [...prev, res.user_item, res.reply_item])
      setLive(res.live)
      prevBusyRef.current = true
    } catch (err) {
      if (explicitText === undefined) setDraft(text)
      setError((err as Error).message || uiText("发送失败"))
    } finally {
      setSubmitting(false)
    }
  }

  const handleStop = async () => {
    try {
      await stopAssistantRun(csrfToken)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault()
      void handleSend()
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
        context.openSession?.(parsed.id, parsed.environment)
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

  const markdownComponents = useMemo(
    () => ({
      a: ({href, children}: {href?: string; children?: React.ReactNode}) => {
        if (href && parseNitraLink(href)) {
          return (
            <button
              type="button"
              className="nitra-assistant-deep-link"
              onClick={() => {
                openDeepLink(href)
              }}
            >
              {children}
            </button>
          )
        }
        return (
          <a href={href} target="_blank" rel="noopener noreferrer" className="nitra-assistant-ext-link">
            {children}
          </a>
        )
      },
    }),
    [openDeepLink],
  )

  const busy = !!live?.busy

  return (
    <div className="nitra-assistant-shell" data-memory-open={memoryOpen ? "true" : undefined}>
      <div className="nitra-assistant-main">
        <header className="nitra-assistant-header">
          <div className="nitra-assistant-identity">
            <img src="/nitra.svg" alt="" width={18} height={18} className="nitra-assistant-logo" />
            <h1 className="nitra-assistant-title">{uiText("Nitra 助手")}</h1>
            <span className="nitra-assistant-status" data-state={busy ? "running" : live?.status === "failed" ? "failed" : "idle"}>
              {busy ? (
                <>
                  <LoaderCircle size={12} className="nitra-spin" aria-hidden="true" />
                  <span>{uiText("处理中…")}</span>
                </>
              ) : (
                <span>{uiText("常驻个人助理")}</span>
              )}
            </span>
          </div>

          <div className="nitra-assistant-controls">
            <div className="nitra-assistant-select-wrap">
              <NativeSelect
                value={currentProvider}
                disabled={busy}
                onChange={event => void handleProviderChange(event.target.value as AssistantProvider)}
                aria-label={uiText("助手引擎")}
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
                disabled={busy}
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

            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void handleNewTopic()}
              title={uiText("开启新话题分段（保留个人记忆）")}
            >
              <MessageSquarePlus size={14} aria-hidden="true" />
              <span>{uiText("新话题")}</span>
            </Button>

            <Button
              type="button"
              variant={memoryOpen ? "secondary" : "ghost"}
              size="sm"
              onClick={() => setMemoryOpen(v => !v)}
              aria-pressed={memoryOpen}
            >
              <Brain size={14} aria-hidden="true" />
              <span>{uiText("记忆")}</span>
              {(profile?.memory_count || 0) > 0 && (
                <span className="nitra-assistant-count-pill">{profile?.memory_count}</span>
              )}
            </Button>
          </div>
        </header>

        {error && (
          <div className="nitra-assistant-banner-error" role="alert">
            <AlertCircle size={14} aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <div className="nitra-assistant-timeline" ref={scrollRef} onScroll={handleScroll}>
          <div className="nitra-assistant-timeline-inner">
            {hasMore && (
              <div className="nitra-assistant-load-more">
                <Button type="button" variant="ghost" size="sm" disabled={loadingMore} onClick={() => void handleLoadEarlier()}>
                  {loadingMore ? uiText("加载中…") : uiText("加载更早记录")}
                </Button>
              </div>
            )}

            {loading ? (
              <div className="nitra-assistant-empty-muted">{uiText("正在连接 Nitra 助手…")}</div>
            ) : items.length === 0 ? (
              <section className="nitra-assistant-welcome" aria-label={uiText("开始使用 Nitra 助手")}>
                <div className="nitra-assistant-welcome-mark">
                  <img src="/nitra.svg" alt="" width={36} height={36} />
                </div>
                <h2>{uiText("你的常驻个人开发助理")}</h2>
                <p>
                  {uiText(
                    "跨越所有项目、Worktree、对话与任务。你可以随时切换底层引擎，聊到的偏好和目标会自动沉淀到个人记忆中。",
                  )}
                </p>
                <div className="nitra-assistant-starters">
                  {STARTERS.map(prompt => (
                    <button
                      key={prompt}
                      type="button"
                      className="nitra-assistant-starter-chip"
                      onClick={() => void handleSend(prompt)}
                    >
                      <Sparkles size={13} aria-hidden="true" />
                      <span>{uiText(prompt)}</span>
                    </button>
                  ))}
                </div>
              </section>
            ) : (
              items.map(item => {
                if (item.kind === "topic_divider") {
                  return (
                    <div key={item.id} className="nitra-assistant-divider">
                      <span>
                        {uiText("新话题")} · {formatTime(item.created_at)}
                      </span>
                    </div>
                  )
                }

                if (item.kind === "user_message") {
                  return (
                    <div key={item.id} className="nitra-assistant-row is-user">
                      <div className="nitra-assistant-user-bubble">
                        <p>{item.content}</p>
                        <time className="nitra-assistant-time">{formatTime(item.created_at)}</time>
                      </div>
                    </div>
                  )
                }

                if (item.kind === "proactive_alert" || item.kind === "briefing") {
                  return (
                    <article key={item.id} className="nitra-assistant-event-card">
                      <div className="nitra-assistant-event-card-head">
                        <Bell size={14} aria-hidden="true" />
                        <strong>{item.payload.alert?.title || uiText("工作台简报")}</strong>
                        <time className="nitra-assistant-time">{formatTime(item.created_at)}</time>
                      </div>
                      <div className="nitra-assistant-markdown">
                        <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                          {item.content}
                        </Markdown>
                      </div>
                    </article>
                  )
                }

                // Assistant reply (live streaming or completed)
                const isStreaming = busy && live?.active_item_id === item.id
                const displayText = isStreaming ? live?.stream_text || "" : item.content
                const tools = isStreaming ? live?.tools || [] : item.payload.tools || []
                const memoryUpdates = isStreaming
                  ? live?.memory_updates || []
                  : item.payload.memory_updates || []
                const itemError = isStreaming ? live?.error : item.payload.error

                return (
                  <article key={item.id} className="nitra-assistant-row is-assistant">
                    <div className="nitra-assistant-avatar" aria-hidden="true">
                      <img src="/nitra.svg" alt="" width={18} height={18} />
                    </div>
                    <div className="nitra-assistant-reply-body">
                      {tools.length > 0 && (
                        <div className="nitra-assistant-tools">
                          {tools.map((tool, index) => (
                            <span
                              key={tool.id || `${tool.name}-${index}`}
                              className="nitra-assistant-tool-pill"
                              data-status={tool.status}
                            >
                              {tool.status === "running" ? (
                                <LoaderCircle size={11} className="nitra-spin" aria-hidden="true" />
                              ) : tool.status === "failed" ? (
                                <AlertCircle size={11} aria-hidden="true" />
                              ) : (
                                <Wrench size={11} aria-hidden="true" />
                              )}
                              <span>{toolDisplayName(tool.name)}</span>
                            </span>
                          ))}
                        </div>
                      )}

                      {displayText ? (
                        <div className="nitra-assistant-markdown">
                          <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                            {displayText}
                          </Markdown>
                        </div>
                      ) : isStreaming ? (
                        <div className="nitra-assistant-thinking">
                          <LoaderCircle size={14} className="nitra-spin" aria-hidden="true" />
                          <span>{uiText("正在思考并检查工作台状态…")}</span>
                        </div>
                      ) : null}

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
                            onClick={() => setMemoryOpen(true)}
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
              })
            )}
          </div>
        </div>

        <footer className="nitra-assistant-composer-wrap">
          <div className="nitra-assistant-composer">
            <textarea
              ref={inputRef}
              value={draft}
              onChange={event => setDraft(event.target.value)}
              onKeyDown={handleKeyDown}
              rows={2}
              placeholder={uiText("向 Nitra 助手询问项目进度、检索历史对话，或交代你的偏好与目标…")}
              aria-label={uiText("发送给 Nitra 助手的消息")}
            />
            <div className="nitra-assistant-composer-bar">
              <span className="nitra-assistant-composer-hint">
                {uiText("Enter 发送 · Shift+Enter 换行 · 跨项目记忆自动维护")}
              </span>
              {busy ? (
                <Button type="button" variant="destructive" size="sm" onClick={() => void handleStop()}>
                  <Square size={12} aria-hidden="true" />
                  <span>{uiText("停止")}</span>
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  disabled={submitting || !draft.trim()}
                  onClick={() => void handleSend()}
                >
                  <ArrowUp size={14} aria-hidden="true" />
                  <span>{uiText("发送")}</span>
                </Button>
              )}
            </div>
          </div>
        </footer>
      </div>

      <MemoryDrawer
        open={memoryOpen}
        csrfToken={csrfToken}
        refreshTick={memoryRefreshTick}
        onClose={() => setMemoryOpen(false)}
        onChanged={count => setProfile(prev => (prev ? {...prev, memory_count: count} : prev))}
      />
    </div>
  )
}
