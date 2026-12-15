import {uiText} from "@/shared/i18n"
import {mountFileBrowser, type BrowserProps, type BrowserRequest} from "@/features/files/ui/browser"
import {setupSplitResize} from "@/shared/lib/split-resize"
import {conversationPathKey} from "@/shared/lib/workspace-identity"

interface Context { session: string; path: string; environment: string; project?: string; additionalDirectories?: string[] }
interface DirectoryContext {id: string; path: string; project?: string; git?: boolean; primary?: boolean}
interface FileReference { session: string; environment: string; path: string; line?: number }

export function createConversationFiles(document: Document, request: BrowserRequest) {
  const ownerWindow = document.defaultView
  if (!ownerWindow) throw new Error("Conversation files require an attached document")
  const window = ownerWindow
  const node = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
  const host = node("sessionBrowser")
  const toggle = node<HTMLButtonElement>("toggleConversationFiles")
  const dock = node("conversationFilesDock")
  const pane = node("conversationFilesPane")
  const mount = node("conversationFilesMount")
  const fullscreen = node<HTMLDialogElement>("conversationFilesDialog")
  const resizeHandle = node("conversationFilesResize")
  const reading = node("sessionReadingLayout")
  const expand = node<HTMLButtonElement>("expandConversationFiles")
  let current: Context | undefined
  let identity = ""
  let wanted = false
  let expanded = false
  let readingRevision = 0
  let referenceVersion = 0
  let props: BrowserProps | undefined
  const hosted = ownerWindow.parent !== ownerWindow
  const openInRightPanel = (detail: {
    environment: string
    cwd: string
    projectId?: string
    sessionId?: string
    bindingId?: string
    git?: boolean
    path?: string
    line?: number
    mode?: "all" | "working" | "index"
    title?: string
  }) => {
    window.dispatchEvent(new window.CustomEvent("workhub:open-file-pane", {detail: {
      environment: detail.environment,
      title: detail.title,
      file: {
        cwd: detail.cwd,
        projectId: detail.projectId,
        sessionId: detail.sessionId,
        bindingId: detail.bindingId,
        git: detail.git,
        ...(detail.path ? {path: detail.path} : {}),
        ...(detail.line ? {line: detail.line} : {}),
        ...(detail.mode ? {mode: detail.mode} : {}),
      },
    }}))
  }
  const openInPane: NonNullable<BrowserProps["onOpenInPane"]> = file => {
    if (!props) return
    openInRightPanel({
      environment: props.environment,
      cwd: props.path,
      projectId: props.project,
      sessionId: props.session,
      bindingId: props.binding,
      git: props.git,
      path: file.path,
      line: file.line,
      mode: file.mode === "working" || file.mode === "index" ? file.mode : "all",
    })
  }
  let bindings: DirectoryContext[] = []
  const layout = (before: boolean) => window.dispatchEvent(new window.CustomEvent("workhub:chat-layout", {detail: before ? {phase: "before"} : {visible: true}}))

  function readingPosition() {
    const revision = ++readingRevision
    const key = identity
    const positions = [...mount.querySelectorAll<HTMLElement>(".changes-text,.browser-files")].map(element => ({element,top:element.scrollTop,left:element.scrollLeft}))
    return () => {
      const apply = () => {
        if (revision !== readingRevision || key !== identity) return
        for (const {element,top,left} of positions) if (element.isConnected) {element.scrollTop=top;element.scrollLeft=left}
      }
      apply()
      window.requestAnimationFrame(() => {apply();window.requestAnimationFrame(apply)})
    }
  }
  function restore(focus = false) {
    if (!expanded) return
    layout(true)
    const restoreReading = readingPosition()
    expanded = false
    if (fullscreen.open) fullscreen.close()
    dock.append(pane)
    pane.classList.remove("is-fullscreen")
    expand.textContent = uiText("全屏")
    expand.setAttribute("aria-label", uiText("全屏查看文件"))
    expand.setAttribute("aria-pressed", "false")
    resizeHandle.hidden = !wanted || !current
    dock.hidden = !wanted || !current
    host.toggleAttribute("data-files-open", wanted && !!current)
    restoreReading()
    layout(false)
    if (focus) expand.focus({preventScroll: true})
  }
  function sync() {
    toggle.disabled = !current
    toggle.setAttribute("aria-expanded", String(wanted && !!current))
    resizeHandle.hidden = expanded || !wanted || !current
    dock.hidden = expanded || !wanted || !current
    host.toggleAttribute("data-files-open", wanted && !!current && !expanded)
  }
  function open() {
    if (!current || !props) return
    layout(true)
    wanted = true
    mountFileBrowser(mount, props)
    sync()
    layout(false)
  }
  function close() {
    layout(true)
    wanted = false
    restore()
    sync()
    layout(false)
    toggle.focus({preventScroll:true})
  }
  const widthKey = "workhub:conversation-files-width:v1"
  try { const saved = Number(window.localStorage.getItem(widthKey)); if (saved >= 320) reading.style.setProperty("--conversation-files-width", `${saved}px`) } catch { /* Optional storage. */ }
  const disposeResize = hosted ? () => {} : setupSplitResize({handle:resizeHandle,container:reading,panel:dock,axis:"x",direction:-1,
    bounds:()=>{const width=reading.getBoundingClientRect().width;return width>700?{min:320,max:width-328}:null},
    resize:width=>reading.style.setProperty("--conversation-files-width",`${width}px`),
    commit:()=>{try{window.localStorage.setItem(widthKey,reading.style.getPropertyValue("--conversation-files-width").replace("px",""))}catch{/* Optional storage. */}},
    before:()=>layout(true),after:()=>layout(false),
  })
  window.addEventListener("pagehide",disposeResize,{once:true})
  toggle.addEventListener("click", () => {
    if (hosted && current && props) {
      openInRightPanel({
        environment: props.environment,
        cwd: props.path,
        projectId: props.project,
        sessionId: props.session,
        bindingId: props.binding,
        git: props.git,
        mode: "all",
      })
      return
    }
    wanted ? close() : open()
  })
  node("closeConversationFiles").addEventListener("click", close)
  expand.addEventListener("click", () => {
    if (expanded) { restore(true); return }
    if (!current || !wanted) return
    layout(true)
    const restoreReading = readingPosition()
    expanded = true
    fullscreen.append(pane)
    pane.classList.add("is-fullscreen")
    expand.textContent = uiText("还原")
    expand.setAttribute("aria-label", uiText("还原到对话旁"))
    expand.setAttribute("aria-pressed", "true")
    sync()
    fullscreen.showModal()
    restoreReading()
    layout(false)
  })
  fullscreen.addEventListener("cancel", event => { event.preventDefault(); restore(true) })
  fullscreen.addEventListener("close", () => { if (!fullscreen.open) restore() })
  window.addEventListener("workhub:open-file", event => {
    const detail = (event as CustomEvent<FileReference>).detail
    if (!current || !props || detail.session !== current.session || detail.environment !== current.environment) return
    const normalized = detail.path.replace(/\\/g, "/")
    const absolute = /^(?:\/|[a-z]:\/)/i.test(normalized)
    const roots = [...new Set([current.path, ...bindings.map(binding => binding.path), ...(current.additionalDirectories || [])])]
    const path = absolute ? roots.sort((a, b) => b.length - a.length).find(root => {
      const key = conversationPathKey(root)
      return conversationPathKey(normalized).startsWith(key === "/" ? "/" : `${key}/`)
    }) : current.path
    const root = path ? conversationPathKey(path) : ""
    const relative = absolute && path ? normalized.slice(root === "/" ? 1 : root.length + 1) : normalized.replace(/^\.\//, "")
    if (!relative || relative.split("/").some(part => part === ".." || part.toLowerCase() === ".git")) return
    const browserPath = path || current.path
    const binding = bindings.find(binding => conversationPathKey(binding.path) === conversationPathKey(browserPath))
    const projectId = binding?.project || (browserPath === current.path ? current.project : undefined)
    if (hosted) {
      event.preventDefault()
      openInRightPanel({
        environment: props.environment,
        cwd: browserPath,
        projectId,
        sessionId: props.session,
        bindingId: binding?.id,
        git: binding?.git,
        path: relative,
        line: detail.line,
        mode: "all",
      })
      return
    }
    const changedRoot = props?.path !== browserPath
    props = { ...props, path: browserPath, project: projectId, binding:binding?.id,git:binding?.git, reference: {path: relative, line: detail.line, version: ++referenceVersion} }
    restore()
    if (changedRoot) mountFileBrowser(mount)
    event.preventDefault()
    open()
  })
  window.addEventListener("workhub:session-bindings-changed", event => {
    const detail = (event as CustomEvent<{session:string;environment:string;directories:DirectoryContext[]}>).detail
    if (!current || detail.session !== current.session || detail.environment !== current.environment) return
    bindings = detail.directories
    const preferred = bindings.find(binding => binding.primary) || bindings.at(0)
    const selected = bindings.find(binding => binding.path === props?.path) || preferred
    if (selected && props && (props.path !== selected.path || props.binding !== selected.id || props.git !== selected.git)) {
      props = {...props, path:selected.path, project:selected.project,binding:selected.id,git:selected.git,reference:undefined}
      if (wanted) { mountFileBrowser(mount); open() }
    }
  })
  window.addEventListener("workhub:binding-files", event => {
    const detail = (event as CustomEvent<DirectoryContext & {session:string;environment:string;file?:string;mode?:"all"|"working"|"index"}>).detail
    if (!current || detail.session !== current.session || detail.environment !== current.environment || !props) return
    const nextMode = detail.mode || "all"
    if (hosted) {
      openInRightPanel({
        environment: props.environment,
        cwd: detail.path,
        projectId: detail.project,
        sessionId: detail.session,
        bindingId: detail.id,
        git: detail.git,
        path: detail.file,
        mode: nextMode,
      })
      return
    }
    restore()
    const changedView = props.path !== detail.path || (!detail.file && props.initialMode !== nextMode)
    props = {...props,path:detail.path,project:detail.project,binding:detail.id,git:detail.git,initialMode:nextMode,
      reference:detail.file ? {path:detail.file,mode:detail.mode === "all" ? undefined : detail.mode,version:++referenceVersion} : undefined}
    if (changedView) mountFileBrowser(mount)
    open()
  })
  return {
    setContext(context?: Context) {
      const key = context ? JSON.stringify([context.environment, context.session, context.path, context.additionalDirectories || []]) : ""
      if (key === identity) {
        if (context && props && current?.project !== context.project) {
          current = context
          props = {...props,project:props?.path === context.path ? context.project : undefined}
          if (wanted) mountFileBrowser(mount,props)
        }
        return
      }
      restore()
      if (current?.session !== context?.session || current?.environment !== context?.environment) bindings = []
      identity = key
      current = context
      mountFileBrowser(mount)
      props = context ? {...context, request, idPrefix: "conversationFiles", initialMode: "all", onOpenInPane: ownerWindow.parent !== ownerWindow ? openInPane : undefined} : undefined
      if (wanted && current) open()
      sync()
    },
  }
}
