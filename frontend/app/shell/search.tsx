import {ProjectIcon} from "@/shared/ui/resource-icons"
import {Command} from "cmdk"
import {File, Folder, FolderGit2, GitBranch, MessageSquare, Search, X} from "lucide-react"
import {useEffect, useRef, useState, useSyncExternalStore} from "react"
import {flushSync} from "react-dom"
import {createRecoverableRoot as createRoot} from "@/shared/ui/feedback/root"
import {Button} from "@/shared/ui/primitives/button"
import {uiText} from "@/shared/i18n"
import {isGeneralConversationDirectory} from "@/entities/conversations/context"
import {conversationEnvironmentKey} from "@/shared/lib/workspace-identity"
import type {PageSnapshot} from "@/core/page-protocol"
import {kinds, identity, readRecent, rememberSearchResource, type Kind, type Identity, type Snapshot} from "./search-resources"

type NamedResource = { id: string; name: string }
type Project = NamedResource & { path: string }
type Session = NamedResource & { cwd: string; archived: boolean; provider?: string; additional_directories?: string[] }
type SearchKind = Kind | "directory" | "branch" | "file"
type Result = Omit<Identity, "kind"> & { kind: SearchKind; name: string; detail?: string; session?: Session; message?: {anchor: string; snippet: string}; target?: Target; directory?: string; branch?: string }
type ResourceSearch = {query: string; items: Result[]; error: boolean; truncated: boolean}
type Resource = {kind: "directory" | "branch" | "file"; name: string; directory: string; path?: string; project_id?: string; project_name?: string; session_id?: string; branch?: string; checked_out?: boolean}
type MessageSearch = {query: string; items: Result[]; indexed: number; total: number; failed: number; indexing: boolean; error: boolean}
type Inventory = {
  environments: { id: string; name: string; connected: boolean; error?: string }[]
}
type Target = Snapshot & { title: string; terminal?: {projectID: string; cwd?: string}; file?: PageSnapshot["file"]; conversation?: { scope: { kind: "all" }; selected: string; pane: "detail"; archived?: boolean; session?: Session; historyAnchor?: string } }
type Read = <T>(path: string, environment: string, options?: RequestInit) => Promise<T>

const resultIdentity = (result: Result) => JSON.stringify([identity(result), result.message?.anchor || ""])
const names: Record<SearchKind, string> = {project: "项目", conversation: "对话", directory: "工作目录", branch: "Git 分支", file: "文件"}
const icons = {project: FolderGit2, conversation: MessageSquare, directory: Folder, branch: GitBranch, file: File}
const resourceKinds = ["directory", "branch", "file"] as const

function resourceTarget(resource: Resource, environment: string): Target {
  const title = resource.name
  if (resource.project_id && resource.kind !== "file") {
    const branchList = resource.kind === "branch" && !resource.checked_out
    const params = new URLSearchParams(branchList ? {section: "branches"} : {directory: resource.directory})
    return {route: `/projects/${encodeURIComponent(resource.project_id)}${branchList ? "/git" : ""}?${params}`, environment, title}
  }
  return {route: "/files", environment, title, file: {cwd: resource.directory, path: resource.kind === "file" ? resource.path : undefined, projectId: resource.project_id, sessionId: resource.project_id ? undefined : resource.session_id, git: false, mode: "all"}}
}

const sessionSearchPath = "/api/sessions/search"
const discoveryInterval = 30_000

function createCatalog(read: Read) {
  let state = {
    results: new Map<string, Result>(), environments: new Map<string, string>(), loading: true, incomplete: false,
    discovering: false, discovered: false, discoveryIncomplete: false,
  }
  let connected = ["local"]
  let loading: Promise<void> | undefined
  let discovery: Promise<void> | undefined
  let discoveredAt = 0
  const listeners = new Set<() => void>()

  function update(change: Partial<typeof state>) {
    state = { ...state, ...change }
    for (const listener of listeners) listener()
  }

  function replace(matches: (item: Result) => boolean, items: Result[]) {
    const results = new Map(state.results)
    for (const [key, item] of results) if (matches(item)) results.delete(key)
    for (const item of items) results.set(identity(item), item)
    update({ results })
  }

  async function readConversations(environment: string, provider?: "codex" | "agy" | "cursor" | "opencode" | "pi") {
    const path = provider ? `${sessionSearchPath}?discover=${provider}` : sessionSearchPath
    const { sessions, error, discovery_pending } = await read<{ sessions: Session[]; error?: string; discovery_pending?: string }>(path, environment)
    if (!connected.includes(environment)) return
    replace(item => item.kind === "conversation" && item.environment === environment && (!provider || item.session?.provider === provider), sessions.map(session => ({
      id: session.id,
      kind: "conversation",
      environment,
      name: session.name || uiText("对话详情"),
      detail: [session.archived ? uiText("已归档") : "", (isGeneralConversationDirectory(session.cwd) ? uiText("普通对话") : session.cwd)].filter(Boolean).join(" · "),
      session,
    })))
    if (error || discovery_pending) update({ discoveryIncomplete: true })
  }

  function load() {
    if (loading) return loading
    update({ loading: true, incomplete: false })
    const readIndex = !discovery
    const failed = () => update({ incomplete: true })
    async function readEnvironment(environment: string, indexed = readIndex) {
      await Promise.all([
        read<{ projects: Project[] }>("/api/state", environment).then(({ projects }) => {
          replace(item => item.kind === "project" && item.environment === environment,
            projects.map(({ id, name, path }) => ({ id, name, kind: "project", environment, detail: path })))
        }).catch(failed),
        indexed ? readConversations(environment).catch(failed) : undefined,
      ])
    }
    loading = Promise.all([
      readEnvironment("local"),
      read<Inventory>("/api/environments", "local").then(async ({ environments }) => {
        const previous = connected
        const available = ["local", ...environments.filter(item => item.id !== "local" && item.connected).map(item => item.id)]
        if (previous.length !== available.length || previous.some(id => !available.includes(id))) {
          connected = available
          discoveredAt = 0
        }
        update({ environments: new Map(environments.map(item => [item.id, item.id === "local" ? uiText("本机") : uiText(item.name)])) })
        if (environments.some(item => !item.connected || !!item.error)) failed()
        replace(item => !connected.includes(item.environment), [])
        await Promise.all(connected.slice(1).map(environment => readEnvironment(environment, readIndex || !previous.includes(environment))))
      }).catch(failed),
    ]).then(() => {
      loading = undefined
      update({ loading: false })
    })
    return loading
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    load,
    async resources(query: string, signal: AbortSignal): Promise<ResourceSearch> {
      await loading
      const result: ResourceSearch = {query, items: [], error: false, truncated: false}
      const responses = await Promise.allSettled(connected.map(async environment => {
        const data = await read<{results: Resource[]; incomplete: boolean; truncated: boolean}>(`${sessionSearchPath}/resources?q=${encodeURIComponent(query)}`, environment, {signal})
        return {environment, data}
      }))
      for (const response of responses) {
        if (response.status === "rejected") { result.error = true; continue }
        const {environment, data} = response.value
        if (!connected.includes(environment)) continue
        result.error ||= data.incomplete
        result.truncated ||= data.truncated
        for (const resource of data.results) result.items.push({
          id: JSON.stringify([resource.project_id, resource.session_id, resource.directory, resource.path]), kind: resource.kind, environment,
          name: resource.name, directory: resource.directory, branch: resource.branch,
          detail: [resource.project_name, resource.kind === "branch" ? undefined : resource.path || resource.branch, resource.directory].filter(Boolean).join(" · "),
          target: resourceTarget(resource, environment),
        })
      }
      return result
    },
    async messages(query: string, retry = false): Promise<MessageSearch> {
      await loading
      const result: MessageSearch = {query, items: [], indexed: 0, total: 0, failed: 0, indexing: false, error: false}
      const responses = await Promise.allSettled(connected.map(async environment => {
        const data = await read<{
          matches: {session: Session; turn_id: string; message_id: string; snippet: string}[];
          progress: {indexed: number; total: number; failed: number}; indexing: boolean; incomplete: boolean;
        }>(`${sessionSearchPath}/messages?q=${encodeURIComponent(query)}${retry ? "&retry=1" : ""}`, environment)
        return {environment, data}
      }))
      for (const response of responses) {
        if (response.status === "rejected") { result.error = true; continue }
        const {environment, data} = response.value
        result.indexed += data.progress.indexed
        result.total += data.progress.total
        result.failed += data.progress.failed
        result.indexing ||= data.indexing
        result.error ||= data.incomplete
        for (const match of data.matches) result.items.push({
          kind: "conversation", id: match.session.id, environment, session: match.session,
          name: match.session.name || uiText("对话详情"), detail: match.session.cwd,
          message: {anchor: JSON.stringify([match.turn_id, match.message_id]), snippet: match.snippet},
        })
      }
      return result
    },
    async discover(force = false) {
      await loading
      if (discovery) await discovery
      if (discovery || (!force && Date.now() - discoveredAt < discoveryInterval)) return
      update({ discovering: true, discoveryIncomplete: false })
      const environments = connected
      const failed = () => update({ discoveryIncomplete: true })
      discovery = Promise.all(environments.flatMap(environment => [
        readConversations(environment, "codex").catch(failed),
        ...(environment === "local" ? [readConversations(environment, "agy").catch(failed), readConversations(environment, "cursor").catch(failed), readConversations(environment, "opencode").catch(failed), readConversations(environment, "pi").catch(failed)] : []),
      ])).then(() => {
        discovery = undefined
        discoveredAt = environments === connected ? Date.now() : 0
        update({ discovering: false, discovered: true })
      })
    },
  }
}

function MessagePreview({text, query}: {text: string; query: string}) {
  const term = query.trim().split(/\s+/)[0]
  const index = term ? text.toLocaleLowerCase().indexOf(term) : -1
  return <span className="global-search-snippet">{index < 0 ? text : <>{text.slice(0, index)}<mark>{text.slice(index, index + term.length)}</mark>{text.slice(index + term.length)}</>}</span>
}

function SearchItem({ result, query, showKind, environmentName, select }: { result: Result; query: string; showKind: boolean; environmentName?: string; select: (result: Result) => void }) {
  const Icon = icons[result.kind]
  const detail = [environmentName, result.detail].filter(Boolean).join(" · ")
  return <Command.Item className="global-search-result" value={resultIdentity(result)} onSelect={() => select(result)}>
    {result.kind==="project"?<ProjectIcon identity={"project:"+result.id} name={result.name} environment={result.environment} size={20}/>:<Icon aria-hidden="true" />}
    <span className="global-search-result-text">
      <strong title={result.name}>{result.name}</strong>
      {result.message && <MessagePreview text={result.message.snippet} query={query} />}
      {detail && <span title={detail}>{detail}</span>}
    </span>
    {showKind && <span className="global-search-result-kind">{uiText(names[result.kind])}</span>}
  </Command.Item>
}

function SearchPanel({ source, recent, close, select, conversationsOnly, projectsOnly }: { source: ReturnType<typeof createCatalog>; recent: string[]; close: () => void; select: (result: Result) => void; conversationsOnly?: boolean; projectsOnly?: boolean }) {
  const [query, setQuery] = useState("")
  const catalog = useSyncExternalStore(source.subscribe, source.getSnapshot)
  const term = query.trim().toLocaleLowerCase()
  const searching = !!term
  const [messageSearch, setMessageSearch] = useState<MessageSearch>()
  const [resourceSearch, setResourceSearch] = useState<ResourceSearch>()
  const [searchRetry, setSearchRetry] = useState(0)
  const retried = useRef(0)
  const resourcesRetried = useRef(0)
  useEffect(() => {
    if (projectsOnly || conversationsOnly) return
    let disposed = false
    let retry = searchRetry !== retried.current
    retried.current = searchRetry
    let timer: ReturnType<typeof setTimeout>
    const refresh = async () => {
      try {
        const result = await source.messages(term, retry)
        retry = false
        if (disposed) return
        setMessageSearch(result)
        if (result.indexing || result.indexed < result.total) timer = setTimeout(refresh, 2000)
      } catch {
        if (!disposed) setMessageSearch({query: term, items: [], indexed: 0, total: 0, failed: 0, indexing: false, error: true})
      }
    }
    timer = setTimeout(refresh, term ? 200 : 0)
    return () => { disposed = true; clearTimeout(timer) }
  }, [term, projectsOnly, conversationsOnly, source, searchRetry])
  const messages = messageSearch?.query === term ? messageSearch : undefined
  useEffect(() => {
    if (!term || projectsOnly || conversationsOnly) return
    const abort = new AbortController()
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const refresh = async () => {
      const discovering = !source.getSnapshot().discovered || source.getSnapshot().discovering
      try {
        const result = await source.resources(term, abort.signal)
        if (!disposed) setResourceSearch(result)
      } catch {
        if (!disposed) setResourceSearch({query: term, items: [], error: true, truncated: false})
      }
      // Native discovery can add a previously unknown conversation directory.
      if (!disposed && discovering) timer = setTimeout(refresh, 1000)
    }
    const retry = resourcesRetried.current !== searchRetry
    resourcesRetried.current = searchRetry
    timer = setTimeout(refresh, retry ? 0 : 200)
    return () => { disposed = true; clearTimeout(timer); abort.abort() }
  }, [term, projectsOnly, conversationsOnly, source, searchRetry])
  const resources = resourceSearch?.query === term ? resourceSearch : undefined
  useEffect(() => { if (searching && !projectsOnly) void source.discover() }, [searching, projectsOnly, source])

  const allowedKinds = projectsOnly ? (["project"] as const) : conversationsOnly ? (["conversation"] as const) : kinds
  const allowed = (item: Result) => allowedKinds.some(kind => item.kind === kind)
  const matches = term ? [...catalog.results.values()].flatMap(item => {
    if (!allowed(item)) return []
    const name = item.name.toLocaleLowerCase()
    const index = name.indexOf(term)
    const directories = [item.session?.cwd, ...(item.session?.additional_directories || [])].filter(Boolean)
    const branches = resources?.items.filter(resource => resource.kind === "directory" && directories.includes(resource.directory)).map(resource => resource.branch) || []
    const text = [name, item.detail, ...directories, ...branches].join(" ").toLocaleLowerCase().replaceAll("\\", "/")
    const matchesContext = term.replaceAll("\\", "/").split(/\s+/).every(value => text.includes(value))
    return !matchesContext ? [] : [{ item, rank: name === term ? 0 : index === 0 ? 1 : index > 0 ? 2 : 3 }]
  }).sort((a, b) => a.rank - b.rank || a.item.name.localeCompare(b.item.name) || identity(a.item).localeCompare(identity(b.item))) : []
  const recentItems = term ? [] : recent.flatMap(key => {
    const item = catalog.results.get(key)
    return item && allowed(item) ? [item] : []
  }).slice(0, 8)
  const fallbackConversations = !term && (conversationsOnly || projectsOnly) && recentItems.length === 0
    ? [...catalog.results.values()].filter(allowed).slice(0, 8)
    : []
  const sections = term ? allowedKinds.map(kind => ({ key: kind, label: uiText(names[kind]), items: matches.filter(match => match.item.kind === kind).map(match => match.item) }))
    : [{ key: "recent", label: uiText(recentItems.length > 0 ? "最近使用" : projectsOnly ? "项目" : "已有对话"), items: recentItems.length > 0 ? recentItems : fallbackConversations }]
  if (term && messages?.items.length) sections.push({key: "messages", label: uiText("消息内容"), items: messages.items})
  for (const kind of resourceKinds) {
    const items = resources?.items.filter(item => item.kind === kind) || []
    if (items.length) sections.push({key: kind, label: uiText(names[kind]), items})
  }
  const hasResults = sections.some(section => section.items.length > 0)
  const loading = catalog.loading || !projectsOnly && searching && (!catalog.discovered || catalog.discovering) || searching && !projectsOnly && !conversationsOnly && (!messages || !resources)
  const incomplete = catalog.incomplete || searching && (catalog.discoveryIncomplete || !!messages?.error || !!messages?.failed || !!resources?.error)
  const shortcut = navigator.platform.startsWith("Mac") ? "⌘ K" : "Ctrl K"

  return <Command label={uiText(projectsOnly ? "打开项目" : conversationsOnly ? "打开已有对话" : "全局搜索")} shouldFilter={false} loop vimBindings={false}>
    <div className="global-search-field">
      <Search aria-hidden="true" />
      <Command.Input aria-label={uiText("搜索项目、对话、目录、分支和文件")} placeholder={uiText(projectsOnly ? "搜索项目…" : conversationsOnly ? "搜索已有对话…" : "搜索名称、路径或消息…")} value={query} onValueChange={setQuery} maxLength={200} autoComplete="off" />
      {!conversationsOnly && !projectsOnly && <kbd>{shortcut}</kbd>}
      <Button type="button" variant="ghost" size="icon-sm" onClick={close} aria-label={uiText("关闭")} title={uiText("关闭")}><X aria-hidden="true" /></Button>
    </div>
    <Command.List className="global-search-list" label={uiText("搜索结果")}>
      {sections.map(section => section.items.length > 0 && <Command.Group key={section.key} heading={section.label}>
        {section.items.map(result => <SearchItem key={resultIdentity(result)} result={result} query={term} showKind={!term} environmentName={catalog.environments.get(result.environment) || (result.environment === "local" ? undefined : result.environment)} select={select} />)}
      </Command.Group>)}
    </Command.List>
    {loading && !hasResults && <p role="status" className="global-search-status">{uiText("正在加载…")}</p>}
    {term && !projectsOnly && !conversationsOnly && !resources && hasResults && <p role="status" className="global-search-status">{uiText("正在搜索目录、分支和文件…")}</p>}
    {messages && (messages.indexing || messages.indexed < messages.total) && <p role="status" className="global-search-status">{uiText("正在补齐消息搜索，已完成 {0}/{1} 个对话", messages.indexed, messages.total)}</p>}
    {resources?.truncated && <p role="status" className="global-search-status">{uiText("结果较多，请缩小搜索范围")}</p>}
    {!loading && !incomplete && !hasResults && <p role="status" className="global-search-status">{uiText(term ? "没有匹配的结果" : "输入名称开始搜索")}</p>}
    {!loading && incomplete && <div className="global-search-status global-search-error" role="status">
      <span>{uiText("部分搜索结果暂不可用")}</span>
      <Button type="button" variant="ghost" size="sm" onClick={() => { setSearchRetry(value => value + 1); void source.load(); if (searching) void source.discover(true) }}>{uiText("重试")}</Button>
    </div>}
  </Command>
}

export type SearchOptions = { read: Read; navigate: (target: Target) => void }

export function createGlobalSearch(dialog: HTMLDialogElement, { read, navigate }: SearchOptions, initialRecent = readRecent()) {
  const root = createRoot(dialog)
  const source = createCatalog(read)
  let recent = initialRecent
  let opener: HTMLElement | undefined
  let selected = false
  const close = () => dialog.close()
  dialog.addEventListener("close", () => {
    if (dialog.open) return
    root.render(null)
    if (!selected && opener?.isConnected && opener.getClientRects().length) opener.focus({ preventScroll: true })
    opener = undefined
  })
  dialog.addEventListener("click", event => {
    if (event.target === dialog) close()
  })
  return {
    open(trigger?: HTMLElement, options?: { conversationsOnly?: boolean; projectsOnly?: boolean; onSelect?: (target: Target) => void }) {
      if (dialog.open) {
        dialog.querySelector("input")?.focus()
        return
      }
      opener = trigger
      selected = false
      const select = ({ id, kind, name, environment, session, detail, message, target: resource }: Result) => {
        selected = true
        close()
        const target: Target = resource || (kind === "conversation"
          ? { route: "/sessions", environment, title: name, conversation: { scope: { kind: "all" }, selected: conversationEnvironmentKey(environment, id), pane: "detail", archived: session?.archived, session, historyAnchor: message?.anchor } }
          : { route: `/${kind}s/${encodeURIComponent(id)}`, environment, title: name, terminal: {projectID: id, cwd: detail} })
        if (options?.onSelect) options.onSelect(target)
        else navigate(target)
      }
      void source.load()
      flushSync(() => root.render(<SearchPanel source={source} recent={recent} close={close} select={select} conversationsOnly={options?.conversationsOnly} projectsOnly={options?.projectsOnly} />))
      dialog.showModal()
      dialog.querySelector("input")?.focus()
    },
    recentConversations() {
      const state = source.getSnapshot()
      const items = recent.flatMap(key => {
        const item = state.results.get(key)
        return item?.kind === "conversation" ? [item] : []
      })
      const list = items.length > 0 ? items : [...state.results.values()].filter(item => item.kind === "conversation")
      return list.slice(0, 6).map(item => ({
        id: conversationEnvironmentKey(item.environment, item.id),
        title: item.name,
        environment: item.environment,
        detail: item.detail,
      }))
    },
    preload() {
      void source.load()
    },
    remember(snapshot: Snapshot) {
      recent = rememberSearchResource(snapshot, recent)
    },
  }
}
