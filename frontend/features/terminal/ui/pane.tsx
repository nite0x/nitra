import {FitAddon} from "@xterm/addon-fit"
import {SearchAddon} from "@xterm/addon-search"
import {WebglAddon} from "@xterm/addon-webgl"
import {type ITheme, Terminal} from "@xterm/xterm"
import {
  ALargeSmall,
  ArrowRight,
  Bot,
  Minus,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  Terminal as TerminalIcon,
  X,
} from "lucide-react"
import {useCallback, useEffect, useId, useMemo, useRef, useState} from "react"
import {flushSync} from "react-dom"
import {createAPIClient} from "@/core/api-client"
import type {PageSnapshot} from "@/core/page-protocol"
import {mainCreationProjects} from "@/entities/projects/creation"
import type {Project} from "@/entities/projects/model"
import {uiText} from "@/shared/i18n"
import {conversationDefaults} from "@/shared/lib/preferences"
import {
  ConversationCreationIntro,
  ConversationHeader,
  ConversationIconButton,
  ConversationPaneButtons,
  ConversationStatusBadge,
  ConversationWorkingContext,
} from "@/shared/ui/conversation-surface"
import {renderCreationChoices, resetCreationChoices} from "@/shared/ui/creation-choices"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"
import "./pane.css"

interface TerminalInfo {
  id: string
  name: string
  project_id?: string
  session_id?: string
  binding_id?: string
  cwd: string
  state: string
  attached: boolean
  exit_code?: number
}

interface TerminalProfile {
  id: string
  name: string
  executable: string
  args: string[] | null
  available: boolean
}

export interface TerminalPaneLayout {
  split: boolean
  focused: boolean
  zoomed: boolean
  compact: boolean
  canZoom: boolean
  canSplitRight: boolean
  canSplitDown: boolean
  canSplitLeft: boolean
  canSplitUp: boolean
  canClose: boolean
}

export interface TerminalPaneProps {
  paneId: string
  snapshot: PageSnapshot
  active: boolean
  layout: TerminalPaneLayout
  onState: (snapshot: PageSnapshot) => void
  onRestored: () => void
  onOpenPage: (message: {snapshot: PageSnapshot; placement?: "current" | "split"}) => void
  onSwitchKind: (kind: "ui" | "cloud", snapshot: PageSnapshot) => void
  onPaneCommand: (command: string) => void
  onPaneDrag: (detail: {
    phase: "start" | "move" | "end" | "cancel"
    clientX?: number
    clientY?: number
  }) => void
  onFocus: () => void
  onTerminalsChanged: () => void
  onCanCloseChange?: (canClose: boolean) => void
}

// Ref-counted proxy so multiple direct terminal panes share one CSP style nonce hook.
let nonceProxyCount = 0
let originalCreateElement: typeof document.createElement | null = null
let noncedCreateElement: typeof document.createElement | null = null

function acquireStyleNonce() {
  const nonce = document.querySelector<HTMLMetaElement>('meta[name="style-nonce"]')?.content || ""
  if (!nonce || nonce === "__STYLE_NONCE__") return () => {}
  if (nonceProxyCount === 0) {
    originalCreateElement = document.createElement
    noncedCreateElement = new Proxy(originalCreateElement, {
      apply(target, owner, args) {
        const node = Reflect.apply(target, owner, args) as HTMLElement
        if (node.tagName === "STYLE") node.setAttribute("nonce", nonce)
        return node
      },
    })
    document.createElement = noncedCreateElement
  }
  nonceProxyCount++
  return () => {
    nonceProxyCount = Math.max(0, nonceProxyCount - 1)
    if (nonceProxyCount === 0 && originalCreateElement && document.createElement === noncedCreateElement) {
      document.createElement = originalCreateElement
      originalCreateElement = null
      noncedCreateElement = null
    }
  }
}

function readTerminalTheme(): ITheme {
  const style = getComputedStyle(document.documentElement)
  const color = (name: string, fallback: string) =>
    style.getPropertyValue(`--nitra-terminal-${name}`).trim() || fallback
  return {
    background: color("background", "#1c2130"),
    foreground: color("foreground", "#d8deed"),
    cursor: color("cursor", "#b6a4fa"),
    cursorAccent: color("background", "#1c2130"),
    selectionBackground: color("selection", "#a99aef40"),
    selectionInactiveBackground: color("selection", "#a99aef25"),
    scrollbarSliderBackground: "#8992ae30",
    scrollbarSliderHoverBackground: "#8992ae55",
    scrollbarSliderActiveBackground: "#8992ae70",
    black: color("black", "#343c50"),
    red: "#ec9b9e",
    green: "#a3d6ac",
    yellow: "#e6c791",
    blue: color("blue", "#a4b8f5"),
    magenta: "#c5a8ed",
    cyan: "#91cdd9",
    white: color("foreground", "#d8deed"),
    brightBlack: color("bright-black", "#8c96b0"),
    brightRed: "#f4b2b4",
    brightGreen: "#b7e4bd",
    brightYellow: "#f2d7ab",
    brightBlue: color("bright-blue", "#bacbff"),
    brightMagenta: "#d7bff7",
    brightCyan: "#b0e1e9",
    brightWhite: "#f0f3fc",
  }
}

function TerminalPane(props: TerminalPaneProps) {
  const {snapshot, active, layout} = props
  const latest = useRef(props)
  latest.current = props
  const uid = useId()
  const hostRef = useRef<HTMLDivElement>(null)
  const screenRef = useRef<HTMLDivElement>(null)
  const selectRef = useRef<HTMLSelectElement>(null)
  const choicesRef = useRef<HTMLDivElement>(null)
  const stopDialogRef = useRef<HTMLDialogElement>(null)
  const actionMenuRef = useRef<HTMLDetailsElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)

  const [restoring, setRestoring] = useState(true)
  const [projects, setProjects] = useState<Project[]>([])
  const [profiles, setProfiles] = useState<TerminalProfile[]>([])
  const [customProfiles, setCustomProfiles] = useState<TerminalProfile[]>([])
  const [rows, setRows] = useState<TerminalInfo[]>([])
  const [current, setCurrent] = useState<TerminalInfo | null>(null)
  const [feedback, setFeedback] = useState("")
  const [statusText, setStatusText] = useState(() => uiText("正在连接…"))
  const [finished, setFinished] = useState(false)
  const [startingProfile, setStartingProfile] = useState<string | undefined>()
  const [savingProfile, setSavingProfile] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState("")
  const [fontSize, setFontSize] = useState(() => {
    const saved = Number(conversationDefaults.get("terminal-font-size"))
    return Number.isInteger(saved) && saved >= 12 && saved <= 20 ? saved : 14
  })
  const [selectedDir, setSelectedDir] = useState("")
  const [selectedCwd, setSelectedCwd] = useState(snapshot.terminal?.cwd || "")
  const [selectedProjectId, setSelectedProjectId] = useState(snapshot.terminal?.projectID || "")
  const [localDirs, setLocalDirs] = useState<
    {value: string; cwd: string; name: string; branch: string; projectID?: string}[]
  >([])
  const [customOpen, setCustomOpen] = useState(false)
  const [customProfileId, setCustomProfileId] = useState("custom")
  const [customName, setCustomName] = useState("")
  const [customExecutable, setCustomExecutable] = useState("")
  const [customArgs, setCustomArgs] = useState("[]")
  const [customEnv, setCustomEnv] = useState("{}")

  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const searchRef = useRef<SearchAddon | null>(null)
  const socketRef = useRef<WebSocket | null>(null)
  const seqRef = useRef(0)
  const genRef = useRef(0)
  const retryRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const lastSizeRef = useRef("")
  const finishedRef = useRef(false)
  const busyRef = useRef(false)
  const activeRef = useRef(active)
  activeRef.current = active
  const currentRef = useRef<TerminalInfo | null>(null)
  currentRef.current = current
  const disposedRef = useRef(false)

  const env = snapshot.environment || "local"
  const token = useMemo(
    () => document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content || "",
    [],
  )
  const request = useMemo(
    () =>
      createAPIClient({
        token,
        context: () => ({environment: env, revision: 0}),
        read: (path, options) => fetch(path, options),
        text: uiText,
      }),
    [env, token],
  )
  const api = useCallback(
    <T,>(path: string, method = "GET", body?: unknown) =>
      request<T>(path, {method, ...(body === undefined ? {} : {body: JSON.stringify(body)})}),
    [request],
  )

  useEffect(() => {
    latest.current.onCanCloseChange?.(!startingProfile && !savingProfile)
  }, [savingProfile, startingProfile])

  useEffect(() => acquireStyleNonce(), [])

  const disconnect = useCallback(() => {
    genRef.current++
    clearTimeout(retryRef.current)
    retryRef.current = undefined
    const ws = socketRef.current
    if (ws) {
      ws.onopen = null
      ws.onmessage = null
      ws.onerror = null
      ws.onclose = null
      ws.close()
      socketRef.current = null
    }
  }, [])

  const measure = useCallback(() => {
    const term = termRef.current
    const fit = fitRef.current
    const screen = screenRef.current
    if (disposedRef.current || !activeRef.current || !term || !fit || !screen || !screen.clientWidth || !screen.clientHeight) {
      return
    }
    const dimensions = fit.proposeDimensions()
    if (!dimensions) return
    term.resize(Math.max(2, Math.min(500, dimensions.cols)), Math.max(1, Math.min(300, dimensions.rows)))
    const size = `${term.cols}:${term.rows}`
    const ws = socketRef.current
    if (size !== lastSizeRef.current && ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({type: "resize", cols: term.cols, rows: term.rows}))
      lastSizeRef.current = size
    }
  }, [])

  const connect = useCallback(async () => {
    const info = currentRef.current
    const term = termRef.current
    if (!info || !term || disposedRef.current || finishedRef.current) return
    disconnect()
    busyRef.current = false
    lastSizeRef.current = ""
    const revision = genRef.current
    try {
      await new Promise<void>((resolve) => term.write("", resolve))
      const auth = await api<{ticket: string}>(
        `/api/terminals/${encodeURIComponent(info.id)}/ticket`,
        "POST",
        {},
      )
      if (disposedRef.current || revision !== genRef.current) return
      const url = new URL(`/terminal-stream/${encodeURIComponent(info.id)}`, location.href)
      url.protocol = location.protocol === "https:" ? "wss:" : "ws:"
      const ws = new WebSocket(url)
      socketRef.current = ws
      setStatusText(uiText("正在连接…"))
      ws.onopen = () => {
        if (disposedRef.current || revision !== genRef.current || socketRef.current !== ws) return
        ws.send(JSON.stringify({ticket: auth.ticket, since: seqRef.current}))
        measure()
      }
      ws.onmessage = (event) => {
        if (revision !== genRef.current || disposedRef.current || termRef.current !== term) return
        const message = JSON.parse(String(event.data)) as {
          type: string
          data?: string
          seq?: number
          message?: string
          exit_code?: number
        }
        if (message.type === "output" && message.data) {
          setStatusText(uiText("已连接"))
          const bytes = Uint8Array.from(atob(message.data), (c) => c.charCodeAt(0))
          term.write(bytes, () => {
            if (disposedRef.current || termRef.current !== term) return
            if (typeof message.seq === "number") seqRef.current = message.seq
            if (socketRef.current === ws && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({type: "ack", seq: seqRef.current}))
            }
          })
        } else if (message.type === "gap") {
          term.reset()
          if (typeof message.seq === "number") seqRef.current = message.seq
          if (message.message) setFeedback(message.message)
        } else if (message.type === "exit") {
          finishedRef.current = true
          setFinished(true)
          setStatusText(uiText("已退出 · {0}", message.exit_code ?? "?"))
          latest.current.onTerminalsChanged()
        } else if (message.type === "busy" || message.type === "error") {
          busyRef.current = true
          setStatusText(uiText("未连接"))
          if (message.message) setFeedback(message.message)
        }
      }
      ws.onclose = () => {
        if (disposedRef.current || revision !== genRef.current || finishedRef.current || busyRef.current) return
        setStatusText(uiText("连接中断，正在重连…"))
        retryRef.current = setTimeout(() => void connect(), 1500)
      }
      ws.onerror = () => {
        if (!disposedRef.current && revision === genRef.current && socketRef.current === ws) {
          setStatusText(uiText("连接失败"))
        }
      }
      setStatusText(uiText("已连接"))
      if (activeRef.current) term.focus()
    } catch (cause) {
      if (!disposedRef.current && revision === genRef.current) {
        setStatusText(uiText("未连接"))
        setFeedback(cause instanceof Error ? cause.message : String(cause))
      }
    }
  }, [api, disconnect, measure])

  const attachTerminal = useCallback(
    async (info: TerminalInfo, projectList: Project[]) => {
      if (currentRef.current?.id === info.id && termRef.current) return
      disconnect()
      termRef.current?.dispose()
      termRef.current = null
      fitRef.current = null
      searchRef.current = null
      if (screenRef.current) screenRef.current.replaceChildren()
      currentRef.current = info
      seqRef.current = 0
      finishedRef.current = info.state !== "running"
      setFinished(info.state !== "running")
      setCurrent(info)
      const project = projectList.find((p) => p.id === info.project_id)
      const nextSnap: PageSnapshot = {
        ...latest.current.snapshot,
        route: "/terminals",
        environment: "local",
        kind: "terminals",
        title: [project?.name, info.name].filter(Boolean).join(" · "),
        context: project?.name || info.cwd,
        terminal: {
          id: info.id,
          projectID: info.project_id,
          sessionID: info.session_id,
          bindingID: info.binding_id,
          cwd: info.cwd,
        },
      }
      latest.current.onState(nextSnap)
      await (document.fonts?.load('14px "JetBrains Mono Variable"').catch(() => []) ?? Promise.resolve([]))
      if (disposedRef.current || currentRef.current !== info || !screenRef.current) return
      const term = new Terminal({
        cursorBlink: true,
        cursorStyle: "bar",
        cursorInactiveStyle: "bar",
        cursorWidth: 2,
        fontSize,
        fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() || "monospace",
        fontWeight: 400,
        fontWeightBold: 600,
        lineHeight: 1.35,
        letterSpacing: 0,
        customGlyphs: true,
        drawBoldTextInBrightColors: false,
        minimumContrastRatio: 4.5,
        scrollback: 5000,
        theme: readTerminalTheme(),
        allowProposedApi: false,
      })
      const fit = new FitAddon()
      const search = new SearchAddon()
      term.loadAddon(fit)
      term.loadAddon(search)
      term.open(screenRef.current)
      let renderer: WebglAddon | undefined
      const fallback = () => {
        renderer?.dispose()
        if (disposedRef.current || termRef.current !== term) return
        term.options.lineHeight = 1
        requestAnimationFrame(measure)
      }
      try {
        renderer = new WebglAddon()
        renderer.onContextLoss(fallback)
        term.loadAddon(renderer)
      } catch {
        fallback()
      }
      term.onData((data) => {
        if (finishedRef.current || busyRef.current) return
        const ws = socketRef.current
        if (ws?.readyState !== WebSocket.OPEN) {
          setFeedback(uiText("连接已断开，请等待重连后输入。"))
          return
        }
        if (ws.bufferedAmount > 1 << 20) {
          setFeedback(uiText("输入发送中，请稍后再试。"))
          return
        }
        for (const chunk of data.match(/[\s\S]{1,4096}/gu) || []) {
          ws.send(JSON.stringify({type: "input", data: chunk}))
        }
      })
      termRef.current = term
      fitRef.current = fit
      searchRef.current = search
      requestAnimationFrame(measure)
      await connect()
    },
    [connect, disconnect, fontSize, measure],
  )

  const requestedTerminalId = snapshot.terminal?.id
  useEffect(() => {
    disposedRef.current = false
    let cancelled = false
    setRestoring(true)
    setFeedback("")
    const snap = latest.current.snapshot
    void (async () => {
      try {
        if (env !== "local") throw new Error(uiText("内置终端目前仅支持本机执行环境。"))
        const [overview, available, list] = await Promise.all([
          api<{projects: Project[]}>("/api/state"),
          api<TerminalProfile[]>("/api/terminal-profiles"),
          api<TerminalInfo[]>("/api/terminals"),
        ])
        if (cancelled || disposedRef.current) return
        const proj = overview.projects || []
        setProjects(proj)
        setProfiles(available.filter((p) => !p.id.startsWith("custom-")))
        setCustomProfiles(available.filter((p) => p.id.startsWith("custom-")))
        setRows(list)
        if (requestedTerminalId) {
          const info = list.find((row) => row.id === requestedTerminalId)
          if (!info) throw new Error(uiText("这个终端已结束或后台已重启，请新建终端。"))
          await attachTerminal(info, proj)
        } else {
          const roots = mainCreationProjects(proj)
          const cwd = snap.terminal?.cwd || snap.conversation?.creationDirectory || ""
          const requested = snap.terminal?.projectID || ""
          const preferred = cwd || conversationDefaults.get("terminal-directory")
          const matched = roots.find((p) =>
            requested ? p.id === requested : p.path === preferred || p.worktrees.some((t) => t.path === preferred),
          )
          const explicitDefault = snap.conversation !== undefined && !requested && !cwd
          const initialId = matched?.id || (!explicitDefault && !requested && !cwd ? roots[0]?.id : "") || ""
          setSelectedDir(initialId)
          const p = proj.find((item) => item.id === initialId)
          setSelectedProjectId(snap.terminal?.bindingID ? snap.terminal.projectID || "" : p?.id || "")
          setSelectedCwd(snap.terminal?.bindingID ? snap.terminal.cwd || "" : p?.path || "")
        }
      } catch (cause) {
        if (!cancelled && !disposedRef.current) {
          setFeedback(cause instanceof Error ? cause.message : String(cause))
        }
      } finally {
        if (!cancelled && !disposedRef.current) {
          setRestoring(false)
          latest.current.onRestored()
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [api, attachTerminal, env, requestedTerminalId])

  useEffect(() => {
    if (active) requestAnimationFrame(measure)
  }, [active, measure])

  useEffect(() => {
    const screen = screenRef.current
    if (!screen || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => requestAnimationFrame(measure))
    observer.observe(screen)
    return () => observer.disconnect()
  }, [measure])

  useEffect(() => {
    const onAppearance = () => {
      if (termRef.current) termRef.current.options.theme = readTerminalTheme()
    }
    window.addEventListener("nitra:appearance", onAppearance)
    return () => window.removeEventListener("nitra:appearance", onAppearance)
  }, [])

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.fontSize = fontSize
      requestAnimationFrame(measure)
    }
    conversationDefaults.set("terminal-font-size", String(fontSize))
  }, [fontSize, measure])

  useEffect(
    () => () => {
      disposedRef.current = true
      disconnect()
      termRef.current?.dispose()
      termRef.current = null
    },
    [disconnect],
  )

  // Listen to pane-drag, focus, and creation-kind switch events inside this pane.
  const selectedRef = useRef({projectId: selectedProjectId, cwd: selectedCwd})
  selectedRef.current = {projectId: selectedProjectId, cwd: selectedCwd}
  useEffect(() => {
    const node = hostRef.current
    if (!node) return
    const onDrag = (event: Event) => {
      const detail = (event as CustomEvent).detail as {
        phase: "start" | "move" | "end" | "cancel"
        clientX?: number
        clientY?: number
      }
      if (detail && ["start", "move", "end", "cancel"].includes(detail.phase)) {
        latest.current.onPaneDrag(detail)
      }
    }
    const onFocusHost = () => latest.current.onFocus()
    const onClickHost = (event: MouseEvent) => {
      const target =
        event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-conversation-kind]") : null
      const kind = target?.dataset.conversationKind
      if (kind !== "ui" && kind !== "cloud") return
      const snap = latest.current.snapshot
      const {projectId, cwd} = selectedRef.current
      latest.current.onSwitchKind(kind, {
        ...snap,
        terminal: {projectID: projectId || undefined, cwd: cwd || undefined},
        conversation: {
          ...snap.conversation,
          scope: projectId ? {kind: "project", id: projectId, environment: env} : {kind: "all"},
          creationDirectory: cwd || "",
          selected: null,
          creating: true,
          pane: "detail",
        },
      })
    }
    node.addEventListener("workhub:pane-drag", onDrag)
    node.addEventListener("pointerdown", onFocusHost, true)
    node.addEventListener("focusin", onFocusHost)
    node.addEventListener("click", onClickHost)
    return () => {
      node.removeEventListener("workhub:pane-drag", onDrag)
      node.removeEventListener("pointerdown", onFocusHost, true)
      node.removeEventListener("focusin", onFocusHost)
      node.removeEventListener("click", onClickHost)
    }
  }, [env])

  const chooseFolder = useCallback(async () => {
    const result = await api<{path?: string}>("/api/dialogs/directory", "POST", {})
    if (!result.path || disposedRef.current) return
    const inspected = await api<{directory: string; branch?: string; project_id?: string}>(
      "/api/session-bindings/inspect",
      "POST",
      {directory: result.path, access: "write"},
    )
    if (disposedRef.current) return
    const dirPath = inspected.directory || result.path
    const registered = projects.find((p) => p.id === inspected.project_id || p.path === dirPath)
    if (registered) {
      setSelectedDir(registered.id)
      setSelectedProjectId(registered.id)
      setSelectedCwd(registered.path)
    } else {
      const value = `local:${dirPath}`
      const name = dirPath.split(/[\\/]/).filter(Boolean).at(-1) || dirPath
      const branch = inspected.branch || ""
      setLocalDirs((prev) => [...prev.filter((d) => d.value !== value), {value, cwd: dirPath, name, branch}])
      setSelectedDir(value)
      setSelectedProjectId("")
      setSelectedCwd(dirPath)
    }
    setFeedback("")
  }, [api, projects])

  const dirChoicesSignature = `${projects.length}:${localDirs.length}:${restoring ? 1 : 0}:${selectedDir}`
  useEffect(() => {
    if (current || !selectRef.current || !choicesRef.current || env !== "local" || !dirChoicesSignature) return
    resetCreationChoices(choicesRef.current)
    selectRef.current.value = selectedDir
    renderCreationChoices(selectRef.current, choicesRef.current, undefined, {chooseFolder})
  }, [chooseFolder, current, dirChoicesSignature, env, selectedDir])

  const launchTerminal = useCallback(
    async (profileId: string) => {
      if (startingProfile || savingProfile || current || restoring || env !== "local") return
      setStartingProfile(profileId)
      setFeedback("")
      try {
        const preset = customProfiles.find((p) => p.id === profileId)
        let command: {name: string; executable: string; args: string[]; env?: Record<string, string>} | undefined
        if (profileId === "custom") {
          const argsVal: unknown = JSON.parse(customArgs || "[]")
          if (!Array.isArray(argsVal) || argsVal.some((v) => typeof v !== "string")) {
            throw new Error(uiText('参数需要填写 JSON 字符串数组，例如 ["--model", "my-model"]'))
          }
          const envVal: unknown = JSON.parse(customEnv || "{}")
          if (
            !envVal ||
            typeof envVal !== "object" ||
            Array.isArray(envVal) ||
            Object.values(envVal).some((v) => typeof v !== "string")
          ) {
            throw new Error(uiText('环境变量需要填写 JSON 对象，例如 {"NAME":"value"}'))
          }
          command = {
            name: customName.trim(),
            executable: customExecutable.trim(),
            args: argsVal as string[],
            env: envVal as Record<string, string>,
          }
        } else if (preset) {
          command = {name: preset.name, executable: preset.executable, args: preset.args || []}
        }
        if (command && !command.executable) throw new Error(uiText("请填写可执行文件"))
        const directory = snapshot.terminal?.bindingID
          ? {session_id: snapshot.terminal.sessionID, binding_id: snapshot.terminal.bindingID}
          : {project_id: selectedProjectId || undefined, cwd: selectedCwd || undefined}
        const info = await api<TerminalInfo>("/api/terminals", "POST", {
          ...directory,
          profile_id: command ? "custom" : profileId,
          ...command,
          cols: 100,
          rows: 30,
        })
        conversationDefaults.set("terminal-directory", info.cwd)
        if (!disposedRef.current) await attachTerminal(info, projects)
      } catch (cause) {
        if (!disposedRef.current) setFeedback(cause instanceof Error ? cause.message : String(cause))
      } finally {
        if (!disposedRef.current) setStartingProfile(undefined)
      }
    },
    [
      api,
      attachTerminal,
      current,
      customArgs,
      customEnv,
      customExecutable,
      customName,
      customProfiles,
      env,
      projects,
      restoring,
      savingProfile,
      selectedCwd,
      selectedProjectId,
      snapshot.terminal?.bindingID,
      snapshot.terminal?.sessionID,
      startingProfile,
    ],
  )

  const saveCustomProfile = useCallback(async () => {
    if (startingProfile || savingProfile) return
    setSavingProfile(true)
    setFeedback("")
    try {
      if (!customExecutable.trim()) throw new Error(uiText("请填写可执行文件"))
      const argsVal: unknown = JSON.parse(customArgs || "[]")
      if (!Array.isArray(argsVal) || argsVal.some((v) => typeof v !== "string")) {
        throw new Error(uiText('参数需要填写 JSON 字符串数组，例如 ["--model", "my-model"]'))
      }
      const id = customProfileId.startsWith("custom-") ? customProfileId : `custom-${crypto.randomUUID()}`
      const savedProfile = await api<TerminalProfile>("/api/terminal-profiles", "POST", {
        id,
        name: customName.trim() || customExecutable.trim(),
        executable: customExecutable.trim(),
        args: argsVal as string[],
        available: true,
      })
      if (!disposedRef.current) {
        setCustomProfiles((prev) => [...prev.filter((p) => p.id !== id), savedProfile])
        setCustomProfileId(id)
        setFeedback(uiText("启动配置已保存；环境变量不会保存。"))
      }
    } catch (cause) {
      if (!disposedRef.current) setFeedback(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (!disposedRef.current) setSavingProfile(false)
    }
  }, [api, customArgs, customExecutable, customName, customProfileId, savingProfile, startingProfile])

  const activeProject = projects.find((p) => p.id === (current?.project_id || selectedProjectId))
  const displayPath = current?.cwd || selectedCwd || ""
  const activeTree = activeProject?.worktrees.find((t) => t.path === displayPath)
  const branch = activeTree?.detached ? "detached HEAD" : activeTree?.branch || ""
  const statusState =
    statusText.includes(uiText("失败")) || statusText === uiText("未连接")
      ? "failed"
      : statusText.startsWith(uiText("已退出"))
        ? "completed"
        : statusText === uiText("已连接")
          ? "running"
          : "starting"

  const allProfiles = [...profiles, ...customProfiles]
  const availableProfiles = allProfiles.filter((p) => p.available)
  const unavailableProfiles = allProfiles.filter((p) => !p.available)
  const roots = mainCreationProjects(projects)
  const filteredRows = rows.filter((r) => !selectedProjectId || r.project_id === selectedProjectId)

  const handleStopClose = () => {
    const dialog = stopDialogRef.current
    if (dialog?.returnValue !== "stop" || !current) return
    const id = current.id
    setStatusText(uiText("正在结束…"))
    void api<TerminalInfo>(`/api/terminals/${encodeURIComponent(id)}/stop`, "POST", {})
      .then((info) => {
        if (disposedRef.current || currentRef.current?.id !== id || finishedRef.current) return
        if (info.state === "exited") {
          finishedRef.current = true
          setFinished(true)
          setStatusText(uiText("已退出 · {0}", info.exit_code ?? "?"))
          latest.current.onTerminalsChanged()
        }
      })
      .catch((cause) => {
        if (disposedRef.current || currentRef.current?.id !== id || finishedRef.current) return
        setStatusText(uiText("结束失败"))
        setFeedback(cause instanceof Error ? cause.message : String(cause))
      })
  }

  return (
    <div ref={hostRef} className="terminal-pane-host" data-terminal-pane={props.paneId}>
      <div className="terminal-pane-surface">
        <ConversationHeader
          title={current ? current.name : uiText("新建对话")}
          titleID={`${uid}-title`}
          actions={
            <>
              {current && (
                <ConversationStatusBadge data-state={statusState}>
                  <span className="chat-status-dot" aria-hidden="true" />
                  <span>{statusText}</span>
                </ConversationStatusBadge>
              )}
              {current && (
                <span className="terminal-runtime-actions">
                  <details className="terminal-appearance-menu">
                    <summary
                      className="conversation-icon-button"
                      aria-label={uiText("终端文字大小")}
                      title={uiText("终端文字大小")}
                    >
                      <ALargeSmall aria-hidden="true" />
                    </summary>
                    <div className="terminal-appearance-panel">
                      <span>{uiText("文字大小")}</span>
                      <fieldset
                        className="terminal-font-controls m-0 min-w-0 border-0 p-0"
                        aria-label={uiText("调整终端文字大小")}
                      >
                        <ConversationIconButton
                          label={uiText("缩小终端文字")}
                          disabled={fontSize <= 12}
                          onClick={() => setFontSize((n) => Math.max(12, n - 1))}
                        >
                          <Minus aria-hidden="true" />
                        </ConversationIconButton>
                        <output aria-live="polite">{fontSize} px</output>
                        <ConversationIconButton
                          label={uiText("放大终端文字")}
                          disabled={fontSize >= 20}
                          onClick={() => setFontSize((n) => Math.min(20, n + 1))}
                        >
                          <Plus aria-hidden="true" />
                        </ConversationIconButton>
                      </fieldset>
                      <button type="button" onClick={() => setFontSize(14)}>
                        {uiText("恢复默认")}
                      </button>
                    </div>
                  </details>
                  <ConversationIconButton
                    label={uiText("查找终端输出")}
                    aria-expanded={searchOpen}
                    onClick={() => {
                      setSearchOpen((prev) => {
                        const next = !prev
                        if (next) requestAnimationFrame(() => searchInputRef.current?.focus())
                        return next
                      })
                    }}
                  >
                    <Search aria-hidden="true" />
                  </ConversationIconButton>
                  <ConversationIconButton
                    label={uiText("重连终端")}
                    onClick={() => {
                      if (finished) {
                        setFeedback(uiText("终端已退出，请新建终端。"))
                        return
                      }
                      setFeedback("")
                      void connect()
                    }}
                  >
                    <RefreshCw aria-hidden="true" />
                  </ConversationIconButton>
                  <details ref={actionMenuRef} className="terminal-action-menu">
                    <summary
                      className="conversation-icon-button"
                      aria-label={uiText("更多终端操作")}
                      title={uiText("更多终端操作")}
                    >
                      <MoreHorizontal aria-hidden="true" />
                    </summary>
                    <div>
                      <button
                        type="button"
                        className="danger"
                        disabled={finished}
                        onClick={() => {
                          if (actionMenuRef.current) actionMenuRef.current.open = false
                          stopDialogRef.current?.showModal()
                        }}
                      >
                        {uiText("结束进程")}
                      </button>
                    </div>
                  </details>
                </span>
              )}
              <ConversationPaneButtons
                split={layout.split}
                canZoom={layout.canZoom}
                zoomed={layout.zoomed}
                canSplitRight={layout.canSplitRight}
                canSplitDown={layout.canSplitDown}
                canSplitLeft={layout.canSplitLeft}
                canSplitUp={layout.canSplitUp}
                canClose={layout.canClose}
                showSplitControls
                command={(cmd) => latest.current.onPaneCommand(cmd)}
              />
            </>
          }
          context={
            current ? (
              <ConversationWorkingContext
                trigger={
                  <>
                    <span className="chat-workspace-project">
                      <span title={displayPath}>{activeProject?.name || uiText("工作目录")}</span>
                    </span>
                    {branch && (
                      <span className="chat-workspace-branch" title={branch}>
                        <span>{branch}</span>
                      </span>
                    )}
                  </>
                }
              >
                <button
                  type="button"
                  className="chat-workspace-link"
                  disabled={!activeProject}
                  onClick={() => {
                    if (!activeProject) return
                    latest.current.onOpenPage({
                      snapshot: {
                        route: `/projects/${encodeURIComponent(activeProject.id)}?${new URLSearchParams({directory: displayPath})}`,
                        environment: env,
                      },
                    })
                  }}
                >
                  {activeProject?.name || uiText("本地目录")}
                </button>
                <code className="chat-workspace-path" title={displayPath}>
                  {displayPath}
                </code>
              </ConversationWorkingContext>
            ) : undefined
          }
        >
          {searchOpen && (
            <search className="terminal-search-bar">
              <input
                ref={searchInputRef}
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey) {
                    e.preventDefault()
                    searchRef.current?.findNext(searchQuery)
                  } else if (e.key === "Escape") {
                    e.stopPropagation()
                    setSearchOpen(false)
                  }
                }}
                placeholder={uiText("搜索终端输出")}
                aria-label={uiText("搜索终端输出")}
              />
              <button type="button" onClick={() => searchRef.current?.findNext(searchQuery)}>
                {uiText("查找")}
              </button>
              <ConversationIconButton
                label={uiText("关闭终端搜索")}
                onClick={() => setSearchOpen(false)}
              >
                <X aria-hidden="true" />
              </ConversationIconButton>
            </search>
          )}
        </ConversationHeader>
      </div>

      {feedback && (current || restoring) && (
        <p className="terminal-pane-feedback" role="status">
          {feedback}
        </p>
      )}

      {!current && (
        <div className="terminal-pane-launcher">
          <section className="terminal-launch-content conversation-start conversation-creation-setup">
            <ConversationCreationIntro kind="terminal" cloudHidden={env !== "local"} />
            <form
              className="terminal-launch-form"
              aria-busy={restoring || !!startingProfile || savingProfile}
              onSubmit={(e) => {
                e.preventDefault()
                if (customOpen) void launchTerminal("custom")
              }}
            >
              <section className="terminal-directory-field session-browser-new-directory" aria-labelledby={`${uid}-dir`}>
                <span id={`${uid}-dir`} className="terminal-field-label">
                  {uiText("工作目录")}
                </span>
                <div ref={choicesRef} className="creation-choices" />
                <select
                  ref={selectRef}
                  value={selectedDir}
                  hidden
                  disabled={restoring || !!startingProfile || savingProfile || !!snapshot.terminal?.bindingID || env !== "local"}
                  onChange={(e) => {
                    const val = e.target.value
                    setSelectedDir(val)
                    const local = localDirs.find((d) => d.value === val)
                    const proj = projects.find((p) => p.id === (local?.projectID || val))
                    setSelectedProjectId(proj?.id || "")
                    setSelectedCwd(local?.cwd || proj?.path || "")
                    setFeedback("")
                  }}
                >
                  <option value="" data-name={uiText("默认目录（无需项目）")} data-branch="">
                    {uiText("默认目录（无需项目）")}
                  </option>
                  {roots.map((project) => {
                    const br = project.worktrees.find((t) => t.path === project.path)?.branch || ""
                    return (
                      <option
                        key={project.id}
                        value={project.id}
                        title={project.path}
                        data-name={project.name}
                        data-branch={br}
                      >
                        {[project.name, br].filter(Boolean).join(" · ")}
                      </option>
                    )
                  })}
                  {localDirs.map((entry) => (
                    <option
                      key={entry.value}
                      value={entry.value}
                      title={entry.cwd}
                      data-name={entry.name}
                      data-branch={entry.branch}
                    >
                      {[entry.name, entry.branch].filter(Boolean).join(" · ")}
                    </option>
                  ))}
                </select>
              </section>
              <section className="terminal-tools-section" aria-label={uiText("终端工具")}>
                <span className="terminal-field-label">{uiText("终端工具")}</span>
                <div className="terminal-tool-list">
                  {availableProfiles.map((profile) => {
                    const Icon = profile.id === "shell" ? TerminalIcon : Bot
                    const label =
                      startingProfile === profile.id
                        ? uiText("正在启动 {0}…", profile.name)
                        : uiText("启动 {0}", profile.name)
                    return (
                      <button
                        key={profile.id}
                        type="button"
                        className="terminal-tool"
                        data-terminal-profile={profile.id}
                        disabled={restoring || !!startingProfile || savingProfile || env !== "local"}
                        aria-label={label}
                        onClick={() => void launchTerminal(profile.id)}
                      >
                        <span className="terminal-tool-icon">
                          <Icon aria-hidden="true" />
                        </span>
                        <span>{startingProfile === profile.id ? label : profile.name}</span>
                        <ArrowRight className="terminal-tool-arrow" aria-hidden="true" />
                      </button>
                    )
                  })}
                </div>
                {!!unavailableProfiles.length && (
                  <details className="terminal-disclosure terminal-unavailable">
                    <summary>{uiText("未找到命令 · {0}", unavailableProfiles.length)}</summary>
                    <ul>
                      {unavailableProfiles.map((profile) => (
                        <li key={profile.id}>
                          <span>{profile.name}</span>
                          <code>{profile.executable}</code>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </section>
              {!restoring && env === "local" && (
                <details
                  className="terminal-disclosure"
                  open={customOpen}
                  onToggle={(e) => setCustomOpen((e.currentTarget as HTMLDetailsElement).open)}
                >
                  <summary>{uiText("自定义 Agent")}</summary>
                  <fieldset className="terminal-custom-fields" disabled={!!startingProfile || savingProfile}>
                    {!!customProfiles.length && (
                      <label>
                        <span>{uiText("启动配置")}</span>
                        <select
                          value={customProfileId}
                          onChange={(e) => {
                            const val = e.target.value
                            setCustomProfileId(val)
                            const p = customProfiles.find((item) => item.id === val)
                            setCustomName(p?.name || "")
                            setCustomExecutable(p?.executable || "")
                            setCustomArgs(JSON.stringify(p?.args || []))
                            setCustomEnv("{}")
                          }}
                        >
                          <option value="custom">{uiText("新建配置")}</option>
                          {customProfiles.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label>
                      <span>{uiText("名称")}</span>
                      <input
                        value={customName}
                        onChange={(e) => setCustomName(e.target.value)}
                        placeholder={uiText("例如：我的 Agent")}
                        maxLength={80}
                      />
                    </label>
                    <label>
                      <span>{uiText("可执行文件")}</span>
                      <input
                        value={customExecutable}
                        onChange={(e) => setCustomExecutable(e.target.value)}
                        placeholder={uiText("命令名称或绝对路径")}
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </label>
                    <label>
                      <span>{uiText("参数（JSON 数组）")}</span>
                      <textarea
                        rows={2}
                        value={customArgs}
                        onChange={(e) => setCustomArgs(e.target.value)}
                        spellCheck={false}
                      />
                    </label>
                    <label>
                      <span>{uiText("环境变量（JSON 对象，仅用于本次启动）")}</span>
                      <textarea
                        rows={2}
                        value={customEnv}
                        onChange={(e) => setCustomEnv(e.target.value)}
                        spellCheck={false}
                      />
                    </label>
                    <div className="terminal-form-footer">
                      <button type="button" onClick={() => void saveCustomProfile()}>
                        {savingProfile ? uiText("保存中…") : uiText("保存启动配置")}
                      </button>
                      <button
                        type="submit"
                        className="primary"
                        disabled={restoring || !!startingProfile || savingProfile}
                      >
                        {startingProfile === "custom" ? uiText("正在启动…") : uiText("启动自定义 Agent")}
                      </button>
                    </div>
                  </fieldset>
                </details>
              )}
              {feedback && !restoring && (
                <p className="terminal-launch-feedback" role="status">
                  {feedback}
                </p>
              )}
            </form>
          </section>
          {!!filteredRows.length && (
            <details className="terminal-existing">
              <summary>{uiText("已有终端 · {0}", filteredRows.length)}</summary>
              <div className="terminal-existing-body">
                <button
                  type="button"
                  className="terminal-existing-refresh"
                  onClick={() => void api<TerminalInfo[]>("/api/terminals").then(setRows).catch(() => {})}
                >
                  {uiText("刷新")}
                </button>
                <div>
                  {filteredRows.map((row) => (
                    <div key={row.id} className="terminal-row">
                      <div>
                        <strong>
                          {row.name} ·{" "}
                          {row.state === "running"
                            ? row.attached
                              ? uiText("已打开")
                              : uiText("运行中")
                            : uiText("已退出 ({0})", row.exit_code ?? "?")}
                        </strong>
                        <small title={row.cwd}>{row.cwd}</small>
                      </div>
                      <div className="terminal-row-actions">
                        <button
                          type="button"
                          onClick={() =>
                            latest.current.onOpenPage({
                              placement: "current",
                              snapshot: {
                                route: "/terminals",
                                environment: env,
                                title: row.name,
                                terminal: {
                                  id: row.id,
                                  projectID: row.project_id,
                                  sessionID: row.session_id,
                                  bindingID: row.binding_id,
                                  cwd: row.cwd,
                                },
                              },
                            })
                          }
                        >
                          {row.attached ? uiText("查看") : uiText("连接")}
                        </button>
                        {row.state !== "running" && (
                          <button
                            type="button"
                            onClick={() =>
                              void api(`/api/terminals/${encodeURIComponent(row.id)}`, "DELETE")
                                .then(() => api<TerminalInfo[]>("/api/terminals").then(setRows))
                                .catch((cause) =>
                                  setFeedback(cause instanceof Error ? cause.message : String(cause)),
                                )
                            }
                          >
                            {uiText("移除")}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </details>
          )}
        </div>
      )}

      <section
        className="terminal-pane-console"
        hidden={!current}
        aria-label={uiText("交互式终端")}
      >
        <div ref={screenRef} className="terminal-pane-screen" />
      </section>

      <dialog ref={stopDialogRef} className="terminal-stop-dialog" onClose={handleStopClose}>
        <form method="dialog">
          <h2>{uiText("结束这个终端？")}</h2>
          <p>{uiText("终端中的 Agent 和子进程将结束。仅需收起页面时，请使用“关闭视图”。")}</p>
          <div>
            <button type="submit" value="cancel">
              {uiText("取消")}
            </button>
            <button type="submit" className="danger" value="stop">
              {uiText("结束进程")}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  )
}

const roots = new Map<HTMLElement, ReturnType<typeof createRecoverableRoot>>()

export function renderTerminalPane(container: HTMLElement, props: TerminalPaneProps) {
  let root = roots.get(container)
  if (!root) {
    root = createRecoverableRoot(container)
    roots.set(container, root)
  }
  flushSync(() => root.render(<TerminalPane {...props} />))
}

export function unmountTerminalPane(container: HTMLElement) {
  const root = roots.get(container)
  if (!root) return
  roots.delete(container)
  root.unmount()
}
