import {hostCapabilities} from "@/shared/lib/host-capabilities"
import {preferredTree} from "./project-choice"
import {Activity} from "react"
import {createRoot} from "react-dom/client"
import {createAPIClient} from "@/core/api-client"
import type {ReadRequest} from "@/core/request-cache"
import type {PageSnapshot, RunFocus} from "@/core/page-protocol"
import {uiText} from "@/shared/i18n"
import {conversationEnvironmentKey, conversationPathKey} from "@/shared/lib/workspace-identity"
import {recordCreationDirectory} from "@/shared/lib/creation-directories"
import {RenderBoundary} from "@/shared/ui/feedback/render-boundary"
import type {ConversationOverview} from "@/entities/conversations/context"
import type {Session} from "../model/messages"
import {ChatController} from "../runtime/controller"
import {ChatPanel} from "./panel"

export interface ConversationPaneProps {
  snapshot: PageSnapshot
  runFocus?: RunFocus
  read: ReadRequest
  active: boolean
  layout: Record<string, boolean>
  onState: (snapshot: PageSnapshot) => void
  onOpenPage: (message: {snapshot: PageSnapshot; placement?: "current" | "split"}) => void
  onPaneCommand: (command: string) => void
  onPaneDrag: (detail: unknown) => void
  onFocus: () => void
  onRestored: () => void
  onMissing: (detail: {sessionId: string; environment: string}) => void
  onRefresh: () => void
  onActivity: (status: string) => void
}
function unpack(value?: string | null) {
  if (!value) return ""
  try {
    const pair = JSON.parse(value)
    if (Array.isArray(pair) && pair.length === 2) return pair[1] as string
  } catch {}
  return value
}

function mount(host: HTMLElement, initial: ConversationPaneProps) {
  let props = initial
  const openPage: ConversationPaneProps["onOpenPage"] = message =>
    props.onOpenPage(message)

  const root = createRoot(host)
  const lifetime = new AbortController()
  const {signal} = lifetime
  const token = document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content || ""
  let controller: ChatController
  let version = 0
  let lastScope: string | undefined
  let lastAnchor: string | undefined
  let bindings: {id: string; path: string; project?: string; git?: boolean}[] = []
  function listen(type: string, handler: EventListener, capture = false) {
    host.addEventListener(type, handler, {signal, capture})
  }
  listen("workhub:flush-drafts", (e) =>
    (e as CustomEvent<Promise<boolean>[]>).detail.push(controller.flushDraft()),
  )
  listen("pointerdown", () => props.onFocus(), true)
  listen("focusin", () => props.onFocus())
  listen("workhub:pane-drag", (e) => props.onPaneDrag((e as CustomEvent).detail))
  listen("workhub:conversation-missing", (e) => props.onMissing((e as CustomEvent).detail))
  listen("workhub:session-bindings-changed", (e) => {
    bindings = (e as CustomEvent).detail.directories
  })
  listen("workhub:open-terminal", (e) => {
    const terminal = (e as CustomEvent).detail
    openPage({
      snapshot: {route: "/terminals", environment: "local", title: terminal.name, terminal},
      placement: "current",
    })
  })
  function files(path = "", line?: number, cwd?: string, mode?: "all" | "working" | "index") {
    const session = controller.getSnapshot().session
    const target = controller.options.target
    let directory = cwd || session?.cwd || target?.cwd
    if (!directory) return false
    host.querySelector<HTMLDetailsElement>(".chat-workspace-context[open]")?.removeAttribute("open")
    path = path.replace(/\\/g, "/")
    if (/^(?:\/|[a-z]:\/)/i.test(path)) {
      const match = [directory, ...bindings.map((b) => b.path), ...(session?.additional_directories || [])]
        .sort((a, b) => b.length - a.length)
        .find((base) =>
          conversationPathKey(path).startsWith(conversationPathKey(base).replace(/\/$/, "") + "/"),
        )
      // External references use the session's single-file preview.
      if (match) {
        directory = match
        path = path.slice(match.replace(/[\\/]$/, "").length + 1)
      } else if (!session) return false
    }
    if (path.split("/").some((part) => part === ".." || part.toLowerCase() === ".git")) return false
    const binding = bindings.find((b) => b.path === directory)
    const projectId =
      binding?.project || (directory === session?.cwd ? session?.primary_project_id : target?.project_id)
    if (!session && !projectId) return false
    openPage({
      snapshot: {
        route: "/files",
        environment: controller.options.environment,
        title: path.split("/").pop() || uiText("文件"),
        file: {
          cwd: directory,
          sessionId: session?.id,
          projectId,
          bindingId: binding?.id,
          git: binding?.git,
          path,
          line,
          mode,
        },
      },
    })
    return true
  }
  listen("workhub:open-file", (e) => {
    const {path, line, binding_id} = (e as CustomEvent).detail
    const directory = binding_id && bindings.find(binding => binding.id === binding_id)?.path
    if (binding_id && !directory) return
    if (files(path, line, directory)) e.preventDefault()
  })
  listen("workhub:binding-files", (e) => {
    const {path, file, mode} = (e as CustomEvent).detail
    files(file, undefined, path, mode)
  })
  const openChild = (id: string) => {
    const {environment} = controller.options
    if (id && id !== controller.getSnapshot().session?.id)
      openPage({snapshot: {route:"/sessions", environment, conversation:{selected:conversationEnvironmentKey(environment,id)}}})
  }
  const draw = () => {
    const content = <div className="chat-retained-view">
      <ChatPanel controller={controller} runFocus={props.runFocus} openChild={openChild} />
    </div>
    root.render(
      <RenderBoundary key={version}>
        <Activity mode={props.active ? "visible" : "hidden"}>
          {content}
        </Activity>
      </RenderBoundary>,
    )
  }
  function open() {
    version++
    const current = version
    const valid = () => !signal.aborted && version === current
    bindings = []
    const {conversation: view, environment = "local", terminal} = props.snapshot
    const scope = view?.scope as {kind?: string; id?: string; cwd?: string} | undefined
    const project = terminal?.projectID || (scope?.kind === "project" ? scope.id : undefined)
    const cwd = terminal?.cwd || unpack(view?.creationDirectory) || scope?.cwd
    const id = unpack(view?.selected)
    const session = id
      ? {name: props.snapshot.title || uiText("对话"), cwd: "", ...(view?.session as Session | undefined), id}
      : null
    const request = createAPIClient({
      token,
      context: () => ({environment, revision: 0}),
      read: props.read,
      text: uiText,
    })
    const publish = (session: Session) => {
      if (!valid()) return
      if (
        props.snapshot.title === session.name &&
        JSON.stringify(props.snapshot.conversation?.session) === JSON.stringify(session)
      )
        return
      props.onState({
        ...props.snapshot,
        title: session.name,
        conversation: {
          ...props.snapshot.conversation,
          creating: false,
          selected: conversationEnvironmentKey(environment, session.id),
          session,
        },
      })
    }
    const refresh = () => {
      if (valid()) props.onRefresh()
    }
    let lastStatus = props.snapshot.status
    const target = view?.creatingNitraAssistant ? {yolu_assistant: true} : {cwd, project_id: project}
    const pane = {
      host,
      command: (name: string) => props.onPaneCommand(name),
      files: () => files(),
      choose: (cwd: string, project_id?: string) => {
        if (!valid()) return
        controller.options.target = {cwd: cwd || undefined, project_id}
        controller.setProject(project_id || "")
        const scope = project_id ? {kind:"project" as const,id:project_id,environment} : {kind:"all" as const}
        lastScope = JSON.stringify(scope)
        props.onState({
          ...props.snapshot,
          terminal: {cwd, projectID: project_id},
          conversation: {...props.snapshot.conversation, scope, creationDirectory: cwd},
        })
        draw()
      },
    }
    lastScope = JSON.stringify(view?.scope)
    lastAnchor = view?.historyAnchor
    controller = new ChatController({
      pane,
      environment,
      target,
      draftTarget: {...target},
      draftId: view?.draftId,
      session,
      request,
      historyAnchor: lastAnchor,
      draftExecution: view?.draftExecution,
      focusComposer: props.layout.focused,
      persistDraft: true,
      readOnly: document.querySelector<HTMLMetaElement>('meta[name="session-mode"]')?.content === "read-only",
      stream: (path, signal) =>
        fetch(path, {signal, headers: {"X-CSRF-Token": token, "X-Environment-ID": environment}}),
      updateDraftBindings: !hostCapabilities.projectTools ? undefined : (bindings) => {
        if (valid()) controller.options.target = {...controller.options.target, bindings}
      },
      created: (session) => {
        if (valid()) {
          recordCreationDirectory(conversationEnvironmentKey(environment, session.cwd), session.id)
          publish(session)
          refresh()
        }
      },
      loaded: publish,
      managed: (session, action) => {
        if (valid()) {
          if (action === "fork")
            openPage({
              snapshot: {
                route: "/sessions",
                environment,
                conversation: {selected: conversationEnvironmentKey(environment, session.id), session},
              },
            })
          else publish(session)
          refresh()
        }
      },
      activity: (_, chat) => {
        if (valid() && lastStatus !== chat.status) {
          lastStatus = chat.status
          props.onActivity(chat.status)
          scheduleRefresh()
        }
      },
      close: () => {
        if (valid()) props.onPaneCommand("close")
      },
      openTask: !hostCapabilities.projectTools ? undefined : (id) =>
        openPage({
          snapshot: {
            route: id
              ? "/tasks/" + id
              : "/tasks/new?" +
                new URLSearchParams({conversation: controller.getSnapshot().session?.id || ""}),
            environment,
          },
        }),
      openCheckout: !hostCapabilities.projectTools ? undefined : (project, directory, section, ref) => {
        if (!valid()) return
        host.querySelector<HTMLDetailsElement>(".chat-workspace-context[open]")?.removeAttribute("open")
        const params = new URLSearchParams({directory})
        if (section) params.set("section", section)
        if (ref) params.set("ref", ref)
        openPage({snapshot: {route: `/projects/${encodeURIComponent(project)}?${params}`, environment}})
      },
      openProject: !hostCapabilities.projectTools ? undefined : (id, path, env) =>
        openPage({
          snapshot: {
            route: id ? "/projects/" + id + (path ? "?" + new URLSearchParams({directory: path}) : "") : "/projects",
            environment: env || environment,
          },
        }),
      attachTerminal: !hostCapabilities.terminal ? undefined : (id) => openPage({placement: props.layout.canSplitRight ? "split" : "current", snapshot: {route: "/terminals", environment, terminal: {id}}}),
      openTerminal: !hostCapabilities.terminal ? undefined : (b) =>
        openPage({
          placement: props.layout.canSplitRight ? "split" : "current",
          snapshot: {
            route: "/terminals",
            environment,
            terminal: {
              sessionID: controller.getSnapshot().session?.id,
              bindingID: b.id,
              projectID: b.project_id,
              cwd: b.directory,
            },
          },
        }),
    })
    if (view?.draftExecution) controller.selectDraftExecution(view.draftExecution, false)
    draw()
    void request<ConversationOverview>("/api/state")
      .then((data) => {
        if (!valid()) return
        const loadedProjects = (data.projects || []).map((p) => ({...p, worktrees: p.worktrees || []}))
        controller.options.overview = {projects: loadedProjects}
        if (!controller.getSnapshot().session && controller.options.target) {
          const currentTarget = controller.options.target
          const matched =
            (currentTarget.project_id ? loadedProjects.find((p) => p.id === currentTarget.project_id) : undefined) ||
            (currentTarget.cwd
              ? loadedProjects.find((p) => conversationPathKey(p.path) === conversationPathKey(currentTarget.cwd || ""))
              : undefined)
          if (matched && !currentTarget.cwd && currentTarget.project_id) {
            currentTarget.cwd = preferredTree(environment,matched)
          }

        }
        draw()
      })
      .catch(() => {})
  }
  let timer: number | undefined
  function scheduleRefresh() {
    timer ??= window.setTimeout(() => {
      timer = undefined
      props.onRefresh()
    }, 350)
  }
  let previousLayout = ""
  function update(next: ConversationPaneProps) {
    const changed = props.active !== next.active || next.runFocus !== props.runFocus
    props = next
    const layout = JSON.stringify(props.layout)
    if (previousLayout !== layout) {
      previousLayout = layout
      host.toggleAttribute("data-workspace-conversation", true)
      for (const [name, value] of Object.entries(props.layout))
        host.toggleAttribute(
          "data-workspace-" +
            (name === "split" ? "pane" : name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())),
          value,
        )
      host.dispatchEvent(new Event("workhub:parallel-layout"))
    }
    const view = props.snapshot.conversation
    const selected = unpack(view?.selected)
    if (host.dataset.sessionId !== selected) host.dataset.sessionId = selected
    if (
      !controller ||
      controller.options.environment !== props.snapshot.environment ||
      (!selected && lastScope !== JSON.stringify(view?.scope)) ||
      selected !== (controller.getSnapshot().session?.id || "") ||
      view?.draftId !== controller.options.draftId ||
      view?.historyAnchor !== lastAnchor
    ) {
      controller?.dispose()
      open()
    } else if (changed) {
      // Activity preserves the composer and message DOM while suspending
      // subscriptions. Reconnecting already refreshes history and status.
      draw()
    }
  }
  update(initial)
  queueMicrotask(() => {
    if (!signal.aborted) props.onRestored()
  })
  return {
    update,
    dispose: () => {
      lifetime.abort()
      clearTimeout(timer)
      root.unmount()
      controller.dispose()
    },
  }
}
const panes = new Map<HTMLElement, ReturnType<typeof mount>>()
export function renderConversationPane(host: HTMLElement, props: ConversationPaneProps) {
  const pane = panes.get(host)
  if (pane) pane.update(props)
  else panes.set(host, mount(host, props))
}
export function unmountConversationPane(host: HTMLElement) {
  panes.get(host)?.dispose()
  panes.delete(host)
}
