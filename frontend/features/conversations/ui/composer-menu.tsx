import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type RefObject,
} from "react"
import {
  unstable_useMentionAdapter as useMentions,
  unstable_useSlashCommandAdapter as useCommands,
  unstable_useLiveCompletionAdapter as useLiveCompletion,
  ComposerPrimitive,
  type DirectiveFormatter,
  type TriggerAdapter,
  type TriggerItem,
  unstable_useTriggerPopoverScopeContext as useTriggerScope,
} from "@assistant-ui/react"
import {ProjectIcon} from "@/shared/ui/resource-icons"
import {ChevronRight, ChevronLeft, FileDiff, FolderOpen, Search, type LucideIcon} from "lucide-react"
import {Button} from "@/shared/ui/primitives/button"
import {uiText} from "@/shared/i18n"
import {conversationPathKey} from "@/shared/lib/workspace-identity"
import type {ChatController} from "../runtime/controller"
import {useChatState} from "../runtime/use-chat-state"
import {MCPPreview, type Reference} from "./mcp-preview"
import {modeLabel, providerLabel, type SessionEditor} from "./controls"
import type {useSessionDirectories} from "./session-directories"

interface Props {
  editorRef: RefObject<SessionEditor | null>
  controller: ChatController
  directories: ReturnType<typeof useSessionDirectories>
  panel: RefObject<HTMLElement | null>
  path: string
}
type Item = {
  icon?: LucideIcon | typeof ProjectIcon
  group: string
  label: string
  detail?: string
  insert?: string
  resource?: Reference
  action?: () => void
}
type Skill = {name: string; description: string}
type FileEntry = {path: string; directory?: boolean; symlink?: boolean}
type Resource = {kind: string; directory: string; path: string}
type Match = {session: {name: string; id: string}; snippet: string}

function fileReference(name: string) {
  return `\`${name.replaceAll("`", "\\`")}\` `
}

// Slash commands only apply at the start of a draft. Mentions use the
// standard assistant-ui matcher, including its whitespace boundary.
const slashMatcher: ComposerPrimitive.TriggerMatcher = (text, _char, endOffset) => {
  const match = /^\s*\/([^\s/]*)$/u.exec(text.slice(0, endOffset))
  return match ? {query: match[1], offset: endOffset - match[1].length - 1, endOffset} : null
}

// Key every result by its full scope so a late response cannot appear even
// during the render before React cleans up the previous request.
function useLookup<T>(
  controller: ChatController,
  scope: string,
  url: string,
  delay: number,
): {data?: T; pending?: boolean; failed?: boolean} {
  const key = JSON.stringify([scope, url])
  const request = useMemo(() => ({key, abort: new AbortController()}), [key])
  const abort = request.abort
  useEffect(() => () => abort.abort(), [abort])
  const {adapter} = useLiveCompletion({
    cacheKey: scope,
    enabled: !!url,
    debounceMs: delay,
    async fetcher(requestKey) {
      if (requestKey !== request.key || abort.signal.aborted) return []
      try {
        const data = await controller.options.request<T>(url, {signal: abort.signal})
        return [{id: key, type: "response", label: url, data}]
      } catch {
        return [{id: key, type: "error", label: url}]
      }
    },
  })
  const result = adapter.search?.(key)[0] as (TriggerItem & {data?: T}) | undefined
  if (!url || result?.id !== key) return {pending: !!url}
  return {data: result.data, failed: result.type === "error"}
}

export function ComposerMenu(props: Props) {
  return (
    <>
      <ComposerTrigger {...props} char="@" />
      <ComposerTrigger {...props} char="/" />
    </>
  )
}

// The textarea stores plain text. TriggerPopover adds the trailing separator.
const plainText: DirectiveFormatter = {
  serialize: (item) => String(item.metadata?.insert ?? item.label).replace(/ $/, ""),
  parse: (text) => [{kind: "text", text}],
}

type TriggerProps = Props & {char: "@" | "/"}
type ResultProps = TriggerProps & {
  actions: RefObject<readonly Item[]>
  setResults: Dispatch<SetStateAction<readonly TriggerItem[]>>
}
function ComposerTrigger(props: TriggerProps) {
  const [results, setResults] = useState<readonly TriggerItem[]>([])
  const catalog = useChatState(props.controller, (s) => s.composer)
  const {roots, projects, add} = props.directories.suggestions
  const primary = roots.find((r) => r.role === "primary")
  const hasRecent = !!(projects.length || primary?.git?.files?.length)
  const hasProjects = !!(projects.length || add)
  const hasFiles = !!(primary || props.directories.target.project_id)
  const assistant = props.controller.isNitraAssistant()
  const groups = useMemo(
    () =>
      [
        ...(hasRecent ? [{id: "recent", label: uiText("最近使用")}] : []),
        ...(hasFiles && !assistant ? [{id: "files", label: uiText("文件与改动")}] : []),
        ...(hasProjects ? [{id: "projects", label: uiText("项目与目录")}] : []),
        ...(!assistant && catalog?.skills ? [{id: "skills", label: uiText("技能")}] : []),
        ...(!assistant && catalog?.plugins ? [{id: "plugins", label: uiText("插件")}] : []),
        ...(!assistant && catalog?.mcp ? [{id: "mcp", label: "MCP"}] : []),
      ].map((group) => ({...group, items: results.filter((item) => item.metadata?.category === group.id)})),
    [hasRecent, hasFiles, hasProjects, assistant, catalog, results],
  )
  const mentions = useMentions({categories: groups})
  const actions = useRef<readonly Item[]>([])
  const commands = useCommands({
    removeOnExecute: true,
    commands: results.map((item) => ({
      id: item.id,
      label: item.label,
      description: item.description,
      execute: () => actions.current[Number(item.id)]?.action?.(),
    })),
  })
  const adapter = useMemo<TriggerAdapter>(
    () =>
      props.char === "/"
        ? commands.adapter
        : {
            ...mentions.adapter,
            // Global search also includes server-ranked snippets outside the categories.
            search: () => results,
          },
    [props.char, commands.adapter, mentions.adapter, results],
  )
  return (
    <ComposerPrimitive.TriggerPopover
      char={props.char}
      adapter={adapter}
      matcher={props.char === "/" ? slashMatcher : undefined}
      className="session-context-suggestion"
      data-mention={props.char === "@" || undefined}
      aria-label={props.char === "@" ? uiText("引用") : uiText("命令")}
    >
      {props.char === "/" ? (
        <ComposerPrimitive.TriggerPopover.Action {...commands.action} />
      ) : (
        <ComposerPrimitive.TriggerPopover.Directive formatter={plainText} />
      )}
      <TriggerContent {...props} actions={actions} setResults={setResults} />
    </ComposerPrimitive.TriggerPopover>
  )
}

function TriggerContent(props: ResultProps) {
  const {open, query} = useTriggerScope()
  return open ? <Suggestions {...props} query={query} /> : null
}

function Suggestions({
  editorRef,
  controller,
  directories,
  panel,
  path,
  char,
  query,
  actions,
  setResults,
}: ResultProps & {query: string}) {
  const {activeCategoryId: category, close, registerSelectItemOverride, highlightedIndex} = useTriggerScope()
  const {draft, provider, session, commands, modes, catalog, busy, submitting, fork, managing} = useChatState(
    controller,
    (s) => ({
      draft: s.draft,
      fork: s.capabilities.fork,
      managing: s.managing,
      provider: s.provider,
      session: s.session,
      commands: s.chat.commands ?? s.composer?.commands,
      modes: s.composer?.modes || [],
      catalog: s.composer,
      busy: s.chat.busy,
      submitting: s.submitting,
    }),
  )
  const {environment, newConversation, openTerminal} = controller.options
  const [preview, setPreview] = useState<{item: Reference; key: string; start: number; end: number}>()
  const menu = useRef<HTMLDivElement>(null)
  const project = directories.target.project_id
  const scope = JSON.stringify([environment, provider, session?.id, project, path])
  const key = JSON.stringify([scope, draft])
  const slash = char === "/"
  const needle = query.toLowerCase()
  const mention = slash === false
  const assistant = controller.isNitraAssistant()
  const {projects, add, worktree, roots} = directories.suggestions
  const primary = roots.find((root) => root.role === "primary")
  const params = new URLSearchParams({path})
  if (session) params.set("session", session.id)
  else if (project) params.set("project", project)
  const searching = mention && !!query && !assistant && !category
  const source = (id: string) => searching || category === id
  const skills = useLookup<Skill[]>(
    controller,
    scope,
    source("skills") && catalog?.skills ? `/api/codex/composer-skills?${params}` : "",
    100,
  )
  const plugins = useLookup<Reference[]>(
    controller,
    scope,
    source("plugins") && catalog?.plugins ? `/api/codex/composer-resources?kind=plugins&${params}` : "",
    140,
  )
  const mcp = useLookup<Reference[]>(
    controller,
    scope,
    source("mcp") && catalog?.mcp ? `/api/codex/composer-resources?kind=mcp&${params}` : "",
    180,
  )
  const base = session
    ? `/api/sessions/${encodeURIComponent(session.id)}`
    : project
      ? `/api/projects/${encodeURIComponent(project)}`
      : ""
  const dir = query.slice(0, query.lastIndexOf("/") + 1)
  const files = useLookup<{entries: FileEntry[]}>(
    controller,
    scope,
    source("files") && base && !dir.includes("..") ? `${base}/files?${new URLSearchParams({path, dir})}` : "",
    90,
  )
  const search = searching && query.length >= 2 && query.length <= 200
  const resources = useLookup<{results: Resource[]}>(
    controller,
    scope,
    search ? `/api/sessions/search/resources?q=${encodeURIComponent(query)}` : "",
    240,
  )
  const messages = useLookup<{matches: Match[]}>(
    controller,
    scope,
    search ? `/api/sessions/search/messages?q=${encodeURIComponent(query)}` : "",
    300,
  )
  useEffect(() => {
    if (
      slash &&
      !assistant &&
      controller.getSnapshot().provider === provider &&
      !controller.getSnapshot().composer?.modes?.length
    )
      void controller.loadDetailedOptions()
  }, [controller, slash, assistant, provider])
  const items: Item[] = []
  const agent = providerLabel(provider)
  function option(item: Item, matched = false) {
    if (slash || matched || [item.label, item.detail].some((value) => value?.toLowerCase().includes(needle)))
      items.push(item)
  }
  if (slash) {
    const names = new Set<string>()
    function command(group: string, name: string, detail: string, action?: () => void) {
      if (!name || names.has(name) || /[\s/]/.test(name)) return
      names.add(name)
      option({group, label: `/${name}`, detail, action, insert: action ? "" : `/${name} `})
    }
    if (!assistant) {
      for (const mode of modes)
        command(agent, mode, modeLabel(mode), () =>
          controller.setSettings({...controller.getSnapshot().settings, mode}),
        )
      if (session && !busy && !managing)
        for (const cmd of catalog?.native || []) command(agent, cmd.name, uiText(cmd.description || ""))
      if (!busy)
        for (const cmd of commands || []) command(agent, cmd.name.replace(/^\//, ""), cmd.description || "")
    }
    command("Nitra", "settings", uiText("上下文与设置"), () =>
      panel.current?.querySelector<HTMLButtonElement>(".chat-settings-trigger")?.click(),
    )
    if (add) command("Nitra", "add-dir", uiText("添加附加目录"), add)
    if (session && !managing) {
      command("Nitra", "rename", uiText("重命名"), () => editorRef.current?.("rename"))
      if (fork && !busy) command("Nitra", "fork", uiText("从历史分叉"), () => editorRef.current?.("fork"))
    }
    if (worktree) command("Nitra", "worktree", uiText("创建新 Worktree"), worktree)
    if (primary) {
      command("Nitra", "files", uiText("文件与改动"), primary.open)
      if (primary.git) command("Nitra", "diff", uiText("文件与改动"), primary.diff)
      if (openTerminal) command("Nitra", "terminal", uiText("终端"), () => openTerminal(primary))
    }
    if (newConversation) command("Nitra", "new", uiText("新建对话"), newConversation)
  } else if (
    mention &&
    (searching || category === "recent" || category === "projects" || (assistant && query && !category))
  ) {
    const recent = directories.suggestions.recent()
    const rank = (id: string) => recent.indexOf(id) + 1 || Infinity
    if (category === "recent") {
      for (const f of primary?.git?.files?.slice(0, 3) || []) {
        option({group: uiText("改动文件"), icon: FileDiff, label: f.path, insert: fileReference(f.path)})
      }
    }
    const ordered = [...projects].sort((a, b) => rank(a.id) - rank(b.id))
    for (const p of category === "recent" ? ordered.slice(0, 3) : ordered) {
      option({group: uiText("项目"), icon: ProjectIcon, label: `@${p.name}`, insert: `@${p.name} `})
    }
    if (add && category !== "recent")
      option({group: "Nitra", icon: FolderOpen, label: uiText("选择本地目录…"), action: add})
  }
  if (mention && (query || category)) {
    if (add && source("projects"))
      for (const p of controller.options.overview?.projects || []) {
        for (const tree of p.worktrees) {
          if (
            tree.missing ||
            tree.path === path ||
            tree.path === p.path ||
            roots.some((root) => root.directory === tree.path)
          )
            continue
          option({
            group: uiText("其他 Worktree"),
            label: tree.branch || p.name,
            detail: tree.path,
            action: () => add({access: "read", project_id: p.id, directory: tree.path}),
          })
        }
      }
    const paths = new Set<string>()
    function file(name: string, folder = false) {
      if (paths.has(name) || !name.toLowerCase().includes(needle)) return
      paths.add(name)
      const browse = folder && !/\s/.test(name)
      option({
        group: uiText("文件与改动"),
        label: name + (folder ? "/" : ""),
        insert: browse ? `@${name}/` : fileReference(name),
      })
    }
    if (source("files")) for (const f of primary?.git?.files || []) file(f.path)
    for (const f of files.data?.entries || []) if (!f.symlink) file(f.path, f.directory)
    const root = path || controller.options.overview?.projects.find((p) => p.id === project)?.path
    for (const r of resources.data?.results || [])
      if (root && r.kind === "file" && conversationPathKey(root) === conversationPathKey(r.directory))
        file(r.path)
    for (const ref of plugins.data || [])
      option({group: uiText("插件"), label: ref.name, detail: ref.detail, insert: `${ref.text} `})
    for (const ref of mcp.data || [])
      option({
        group: "MCP",
        resource: ref.resource ? ref : undefined,
        label: ref.name,
        detail: ref.detail,
        insert: `${ref.text} `,
      })
    const seenSkills = new Set<string>()
    if (Array.isArray(skills.data))
      for (const skill of skills.data) {
        if (seenSkills.has(skill.name)) continue
        seenSkills.add(skill.name)
        if (/^[\w.:-]+$/.test(skill.name))
          option({
            group: agent,
            label: `$${skill.name}`,
            detail: skill.description,
            insert: `$${skill.name} `,
          })
      }
    for (const m of (messages.data?.matches || []).slice(0, 6)) {
      if (m.session.id !== session?.id && m.snippet)
        option(
          {
            group: uiText("对话"),
            label: m.session.name,
            detail: m.snippet,
            insert: `\n> ${(`${m.session.name} — ${m.snippet}`).replaceAll("\n", "\n> ")}\n`,
          },
          true,
        )
    }
    function score(item: Item) {
      const label = item.label.toLowerCase().replace(/^[@$]/, "")
      if (label === needle) return 0
      if (label.startsWith(needle)) return 1
      if (label.includes(needle)) return 2
      return 3
    }
    items.sort((a, b) => score(a) - score(b))
    if (!category) items.splice(10)
  }
  // Keep the adapter stable across unrelated chat updates so keyboard
  // highlighting survives streaming, polling and progress notifications.
  useLayoutEffect(() => {
    actions.current = items
    setResults((previous) => {
      if (
        previous.length === items.length &&
        items.every(
          (item, i) =>
            item.label === previous[i].label &&
            item.group === previous[i].type &&
            item.detail === previous[i].description &&
            previous[i].metadata?.category === category &&
            (item.insert ?? "") === previous[i].metadata?.insert,
        )
      )
        return previous
      return items.map(({label, group, insert, detail}, i) => ({
        id: String(i),
        label,
        type: group,
        description: detail,
        metadata: {insert: insert ?? "", category},
      }))
    })
  })
  const lookups = [files, skills, plugins, mcp, messages, resources]
  const loading = lookups.some((r) => r.pending)
  const failed = lookups.some((r) => r.failed)
  // Release Enter to the composer when a literal @ or / has no completions.
  const hasMatch = slash
    ? items.some((item) => [item.label, item.detail].some((value) => value?.toLowerCase().includes(needle)))
    : !!items.length
  useEffect(() => {
    if (!category && query && !loading && !failed && !hasMatch) close()
  }, [category, query, loading, failed, close, hasMatch])
  // Only actions, previews and whitespace-sensitive inserts (directory
  // traversal and quoted messages) need a custom replacement range.
  function choose(item: Item) {
    const input = panel.current?.querySelector<HTMLTextAreaElement>("textarea.aui-composer-input")
    if (!input) return
    const end = preview?.end ?? input.selectionStart
    const start = preview?.start ?? end - query.length - 1
    if (start < 0 || draft.slice(start, end) !== char + query) return
    if (item.resource) {
      setPreview({key, item: item.resource, start, end})
      return
    }
    const insert = item.insert || ""
    const next = draft.slice(0, start) + insert + draft.slice(end)
    controller.setDraft(next)
    if (!item.action)
      requestAnimationFrame(() => {
        if (input.value === next && input.selectionStart === input.selectionEnd) {
          input.focus()
          input.setSelectionRange(start + insert.length, start + insert.length)
        }
      })
    item.action?.()
  }
  useLayoutEffect(() =>
    registerSelectItemOverride((entry) => {
      const item = items[Number(entry.id)]
      if (!item || preview || submitting) return true
      if (slash ? !!item.action : !item.action && !item.resource && item.insert?.endsWith(" ")) return false
      choose(item)
      return true
    }),
  )
  useEffect(() => {
    if (preview) return
    const dismiss = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !menu.current?.closest('[role="listbox"]')?.contains(event.target) &&
        event.target !== panel.current?.querySelector(".aui-composer-input")
      )
        close()
    }
    const blur = () => close()
    document.addEventListener("pointerdown", dismiss)
    window.addEventListener("blur", blur)
    return () => {
      document.removeEventListener("pointerdown", dismiss)
      window.removeEventListener("blur", blur)
    }
  }, [panel, preview, close])
  useLayoutEffect(() => {
    const list = menu.current?.closest<HTMLElement>('[role="listbox"]')
    if (!list) return
    if (!highlightedIndex) list.scrollTop = 0
    else list.querySelector<HTMLElement>("[aria-selected=true]")?.scrollIntoView({block: "nearest"})
  }, [highlightedIndex])
  if (preview && preview.key === key && catalog?.mcp && !assistant && !submitting)
    return (
      <MCPPreview
        item={preview.item}
        controller={controller}
        query={params.toString()}
        available={32000 - draft.length + preview.end - preview.start}
        cancel={close}
        insert={(insert) => choose({group: "MCP", label: preview.item.name, insert})}
      />
    )
  return (
    <div ref={menu}>
      <ComposerPrimitive.TriggerPopoverCategories>
        {(groups) => (
          <>
            <div className="composer-menu-group mention-hint">
              <Search aria-hidden size={13} />
              {uiText("输入关键词搜索更多引用")}
            </div>
            {groups.map((group) => (
              <ComposerPrimitive.TriggerPopoverCategoryItem key={group.id} categoryId={group.id} asChild>
                <Button
                  tabIndex={-1}
                  size="sm"
                  variant="ghost"
                  className="justify-start"
                  onMouseDown={(e) => e.preventDefault()}
                >
                  <span>{group.label}</span>
                  <ChevronRight className="ml-auto" size={14} />
                </Button>
              </ComposerPrimitive.TriggerPopoverCategoryItem>
            ))}
          </>
        )}
      </ComposerPrimitive.TriggerPopoverCategories>
      <ComposerPrimitive.TriggerPopoverBack
        className="mention-hint flex"
        onMouseDown={(e) => e.preventDefault()}
      >
        <ChevronLeft size={14} />
        {uiText("返回")}
      </ComposerPrimitive.TriggerPopoverBack>
      <ComposerPrimitive.TriggerPopoverItems>
        {(entries) => (
          <>
            {entries.map((entry, i) => {
              const item = items[Number(entry.id)]
              if (!item) return null
              return (
                <div key={entry.id}>
                  {!mention && item.group !== items[i - 1]?.group && (
                    <div className="composer-menu-group">{item.group}</div>
                  )}
                  <ComposerPrimitive.TriggerPopoverItem item={entry} index={i} asChild>
                    <Button
                      tabIndex={-1}
                      size="sm"
                      variant="ghost"
                      className="justify-start text-left"
                      onMouseDown={(e) => e.preventDefault()}
                      title={item.detail || item.label}
                    >
                      {item.icon && <item.icon aria-hidden size={14} />}
                      <span>{item.label}</span>
                      {item.detail && <small>{item.detail}</small>}
                      {mention && <small className="mention-source">{item.group}</small>}
                    </Button>
                  </ComposerPrimitive.TriggerPopoverItem>
                </div>
              )
            })}
            {category && !entries.length && !loading && !failed && (
              <div className="composer-menu-group">{uiText("没有匹配的结果")}</div>
            )}
            {failed && (
              <div className="composer-menu-group" role="status">
                {uiText("部分引用来源不可用")}
              </div>
            )}
            {loading && (
              <div className="composer-menu-group" role="status">
                {uiText("正在搜索…")}
              </div>
            )}
          </>
        )}
      </ComposerPrimitive.TriggerPopoverItems>
    </div>
  )
}
