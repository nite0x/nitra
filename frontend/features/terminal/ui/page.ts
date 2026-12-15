import {createAPIClient} from "@/core/api-client"
import {postPageMessage, readPageMessage, type PageMessages, type PageSnapshot} from "@/core/page-protocol"
import {uiText} from "@/shared/i18n"
import {Terminal, type ITheme} from "@xterm/xterm"
import {FitAddon} from "@xterm/addon-fit"
import {SearchAddon} from "@xterm/addon-search"
import {WebglAddon} from "@xterm/addon-webgl"
import {mountTerminalSurface, mountTerminalTools, type TerminalProfile} from "./surface"
import {renderCreationChoices, resetCreationChoices} from "@/shared/ui/creation-choices"
import {conversationDefaults} from "@/shared/lib/preferences"
import {mainCreationProjects} from "@/entities/projects/creation"
import "./terminal.css"
import type {Project} from "@/entities/projects/model"

interface TerminalInfo { id: string; name: string; project_id?: string; session_id?: string; binding_id?: string; cwd: string; state: string; attached: boolean; exit_code?: number }
type Snapshot = PageSnapshot & {environment: string; title: string}

export function mountTerminalPage() {
  const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
  const paneCommands = new Set(["close", "zoom", "split-left", "split-right", "split-up", "split-down"])
  const unmountSurface = mountTerminalSurface(command => {
    if (paneCommands.has(command)) {
      postPageMessage(window.parent, location.origin, "workhub:page-pane-command", {
        command: command as "close" | "zoom" | "split-left" | "split-right" | "split-up" | "split-down",
      })
    }
  })
  const terminalTools = mountTerminalTools(id => void launchTerminal(id))
  const projectSelect = element<HTMLSelectElement>("terminalProject"), profileSelect = element<HTMLSelectElement>("terminalProfile")
  const directoryChoices = element("terminalDirectoryChoices")
  const customTerminal = element<HTMLDetailsElement>("customTerminal")
  const startCustom = element<HTMLButtonElement>("startTerminal")
  const executable = element<HTMLInputElement>("customExecutable"), argsInput = element<HTMLTextAreaElement>("customArgs"), envInput = element<HTMLTextAreaElement>("customEnv"), nameInput = element<HTMLInputElement>("customName")
  const metadata = (name: string) => {
    const node = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)
    if (!node) throw new Error(`Missing terminal metadata: ${name}`)
    return node.content
  }
  const host = window.parent, token = metadata("csrf-token")
  const post = <K extends keyof PageMessages>(type: K, extra: PageMessages[K] = {} as PageMessages[K]) => postPageMessage(host, location.origin, type, extra)
  let saved: Snapshot = {route:"/terminals", environment:"local", title:uiText("新建终端"), terminal:{}}
  const listeners = new AbortController()
  const listenerOptions = {signal:listeners.signal}
  let active = false, disposed = false, restoring = true, savingProfile = false
  let startingProfile: string | undefined
  let projects: Project[] = [], profiles: TerminalProfile[] = [], customProfiles: TerminalProfile[] = [], rows: TerminalInfo[] = []
  let localDirectories: {value: string; cwd: string; name: string; branch: string; projectID?: string}[] = []
  let term: Terminal | undefined, fit: FitAddon | undefined, search: SearchAddon | undefined, socket: WebSocket | undefined
  let current: TerminalInfo | undefined, seq = 0, generation = 0, retry: ReturnType<typeof setTimeout> | undefined
  let connectingGeneration: number | undefined
  let restoreRevision = 0, busy = false, finished = false, lastSize = ""
  const terminalFonts = document.fonts?.load('14px "JetBrains Mono Variable"').catch(() => []) ?? Promise.resolve([])
  const storedFontSize = Number(conversationDefaults.get("terminal-font-size"))
  let fontSize = Number.isInteger(storedFontSize) && storedFontSize >= 12 && storedFontSize <= 20 ? storedFontSize : 14

  function updateFontSize(value = fontSize) {
    fontSize = Math.max(12, Math.min(20, value))
    element("terminalFontSize").textContent = `${fontSize} px`
    element<HTMLButtonElement>("decreaseTerminalFont").disabled = fontSize === 12
    element<HTMLButtonElement>("increaseTerminalFont").disabled = fontSize === 20
    conversationDefaults.set("terminal-font-size", String(fontSize))
    if (term) {term.options.fontSize = fontSize; requestAnimationFrame(measure)}
  }
  element("decreaseTerminalFont").onclick = () => updateFontSize(fontSize - 1)
  element("increaseTerminalFont").onclick = () => updateFontSize(fontSize + 1)
  element("resetTerminalFont").onclick = () => updateFontSize(14)
  updateFontSize()

  // xterm generates scoped renderer styles. Give those styles this page's CSP
  // nonce instead of relaxing style-src for the entire application.
  const nonce = metadata("style-nonce")
  const createElement = document.createElement
  const createNoncedElement = new Proxy(createElement, {apply(target, owner, args) {
    const node = Reflect.apply(target, owner, args) as HTMLElement
    if (node.tagName === "STYLE") node.setAttribute("nonce", nonce)
    return node
  }})
  document.createElement = createNoncedElement

  const request = createAPIClient({token, context: () => ({environment:saved.environment, revision:restoreRevision}), read:(path, options) => fetch(path, options), text:uiText})
  function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    return request<T>(path, {method, ...(body === undefined ? {} : {body:JSON.stringify(body)})})
  }

  function feedback(message = "", nearAction = false) {
    if (disposed) return
    const node = element(!current && !restoring ? "terminalLaunchFeedback" : "terminalFeedback")
    node.textContent = message; node.hidden = !message
    if (message && nearAction) node.scrollIntoView?.({block:"nearest"})
  }
  function status(message: string) {
    if (disposed) return
    element("terminalStatus").textContent = message
    element("terminalStatusBadge").dataset.state = message.includes(uiText("失败")) || message === uiText("未连接") ? "failed" : message.startsWith(uiText("已退出")) ? "completed" : message === uiText("已连接") ? "running" : "starting"
  }
  function terminalExited(code?: number) {
    finished = true
    status(uiText("已退出 · {0}", code ?? "?"))
    element<HTMLButtonElement>("stopTerminal").disabled = true
    post("workhub:terminals-changed")
  }
  function snapshot(): Snapshot { return {...saved, kind:"terminals", terminal:{...saved.terminal}} }
  function publish() { if (!restoring && !disposed) post("workhub:page-state", {snapshot:snapshot()}) }
  function context() {
    const project = projects.find(p => p.id === saved.terminal?.projectID)
    const path = current?.cwd || saved.terminal?.cwd || ""
    const tree = project?.worktrees.find(tree => tree.path === path)
    element("terminalContext").textContent = project?.name || uiText("本地目录")
    element<HTMLButtonElement>("terminalContext").disabled = !project
    element("terminalTitle").textContent = current ? current.name : uiText("新建对话")
    element("terminalDirectoryName").textContent = project?.name || uiText("工作目录")
    element("terminalDirectoryName").title = path
    const branch = tree?.detached ? "detached HEAD" : tree?.branch || ""
    element("terminalBranch").title = branch
    element("terminalBranch").hidden = !branch
    element("terminalBranchName").textContent = branch
    element("terminalContextPath").textContent = path
    element("terminalContextPath").title = path
    element("terminalDirectoryContext").hidden = !current
  }

  function workingDirectoryChanged() {
    const selected = projectSelect.value || ""
    const localDir = localDirectories.find(entry => entry.value === selected)
    const project = projects.find(entry => entry.id === (localDir?.projectID || selected))
    const projectID = saved.terminal?.bindingID ? saved.terminal.projectID : project?.id
    const cwd = (saved.terminal?.bindingID ? saved.terminal.cwd : localDir?.cwd || project?.path) || ""
    const path = element("terminalDirectoryPath")
    path.textContent = cwd
    path.hidden = !cwd
    saved.terminal = {...saved.terminal, projectID, cwd}
    saved.conversation = {...saved.conversation, creationDirectory:cwd}
    context()
    syncLauncher()
  }
  async function chooseTerminalFolder() {
    const result = await api<{path?: string}>("/api/dialogs/directory", "POST", {})
    if (!result.path || disposed) return
    const inspected = await api<{directory: string; branch?: string; project_id?: string; main_directory?: string; worktree?: {detached?: boolean}}>("/api/session-bindings/inspect", "POST", {directory: result.path, access: "write"})
    if (disposed) return
    const dirPath = inspected.directory || result.path
    const registered = projects.find(project => project.id === inspected.project_id || project.path === dirPath)
    if (registered) {
      projectSelect.value = registered.id
    } else {
      const value = `local:${dirPath}`
      const name = dirPath.split(/[\\/]/).filter(Boolean).at(-1) || dirPath
      const branch = inspected.branch || ""
      localDirectories = [...localDirectories.filter(entry => entry.value !== value), {value, cwd: dirPath, name, branch}]
      const option = new Option([name, branch].filter(Boolean).join(" · "), value)
      option.dataset.name = name
      option.dataset.branch = branch
      option.title = dirPath
      projectSelect.append(option)
      projectSelect.value = value
    }
    workingDirectoryChanged()
    feedback()
    showRows()
    publish()
  }
  function renderCustomProfiles(selected = profileSelect.value) {
    profileSelect.replaceChildren(new Option(uiText("新建配置"), "custom"), ...customProfiles.map(profile => new Option(profile.name, profile.id)))
    profileSelect.value = customProfiles.some(profile => profile.id === selected) ? selected : "custom"
    element("terminalCustomProfileField").hidden = !customProfiles.length
  }
  function syncLauncher() {
    const waiting = !!startingProfile || savingProfile
    const local = saved.environment === "local"
    const unavailable = restoring || waiting || !!current || !local
    startCustom.disabled = unavailable
    startCustom.textContent = startingProfile === "custom" ? uiText("正在启动…") : uiText("启动自定义 Agent")
    element<HTMLFieldSetElement>("customTerminalFields").disabled = waiting
    customTerminal.hidden = restoring || !local
    projectSelect.disabled = restoring || waiting || !!saved.terminal?.bindingID || !local
    directoryChoices.hidden = !local
    if (!directoryChoices.hidden) {
      renderCreationChoices(projectSelect, directoryChoices, undefined, {chooseFolder: chooseTerminalFolder})
    }
    element<HTMLButtonElement>("terminalKindUI").disabled = restoring || waiting
    const cloudKind = element<HTMLButtonElement>("terminalKindCloud")
    cloudKind.hidden = !local
    cloudKind.disabled = restoring || waiting
    terminalTools.render([...profiles, ...customProfiles], unavailable, startingProfile)
    element("terminalForm").setAttribute("aria-busy", String(restoring || waiting))
  }
  function parsedArgs(): string[] {
    const value: unknown = JSON.parse(argsInput.value || "[]")
    if (!Array.isArray(value) || value.some(item => typeof item !== "string")) throw new Error(uiText("参数需要填写 JSON 字符串数组，例如 [\"--model\", \"my-model\"]"))
    return value as string[]
  }
  function parsedEnv(): Record<string, string> {
    const value: unknown = JSON.parse(envInput.value || "{}")
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.values(value).some(v => typeof v !== "string")) throw new Error(uiText("环境变量需要填写 JSON 对象，例如 {\"NAME\":\"value\"}"))
    return value as Record<string, string>
  }
  let terminalRowsKey = ""
  function showRows() {
    const filtered = rows.filter(row => !projectSelect.value || row.project_id === projectSelect.value)
    const key = JSON.stringify([saved.environment, filtered.map(row => [row.id, row.name, row.project_id, row.session_id, row.binding_id, row.cwd, row.state, row.attached, row.exit_code])])
    if (key === terminalRowsKey) return
    terminalRowsKey = key
    const list = element("terminalList"); list.replaceChildren()
    element("terminalExisting").hidden = !filtered.length
    element("terminalExistingSummary").textContent = uiText("已有终端 · {0}", filtered.length)
    if (!filtered.length) {const p = document.createElement("p"); p.className = "terminal-help"; p.textContent = uiText("暂无终端。"); list.append(p)}
    for (const row of filtered) {
      const item = document.createElement("div"); item.className = "terminal-row"
      const description = document.createElement("div"), title = document.createElement("strong"), path = document.createElement("small")
      title.textContent = `${row.name} · ${row.state === "running" ? row.attached ? uiText("已打开") : uiText("运行中") : uiText("已退出 ({0})", row.exit_code ?? "?")}`
      path.textContent = row.cwd; path.title = row.cwd; description.append(title, path)
      const actions = document.createElement("div"); actions.className = "terminal-row-actions"
      const attach = document.createElement("button"); attach.type = "button"; attach.textContent = row.attached ? uiText("查看") : uiText("连接")
      attach.onclick = () => post("workhub:page-open", {placement:"current", snapshot:{route:"/terminals", environment:saved.environment, title:row.name, terminal:{id:row.id, projectID:row.project_id,sessionID:row.session_id,bindingID:row.binding_id,cwd:row.cwd}}})
      actions.append(attach)
      if (row.state !== "running") {const remove = document.createElement("button"); remove.type = "button"; remove.textContent = uiText("移除"); remove.onclick = () => void api(`/api/terminals/${encodeURIComponent(row.id)}`, "DELETE").then(refreshRows).catch(error => feedback(error.message)); actions.append(remove)}
      item.append(description, actions); list.append(item)
    }
  }
  async function refreshRows() { rows = await api<TerminalInfo[]>("/api/terminals"); if (!disposed) showRows() }

  function measure() {
    if (disposed || !active || !term || !fit || element("terminalConsole").hidden || !element("terminalScreen").clientWidth) return
    const dimensions = fit.proposeDimensions()
    if (!dimensions || !element("terminalScreen").clientHeight) return
    term.resize(Math.max(2,Math.min(500,dimensions.cols)), Math.max(1,Math.min(300,dimensions.rows)))
    const size = `${term.cols}:${term.rows}`
    if (size !== lastSize && socket?.readyState === WebSocket.OPEN) {send({type:"resize", cols:term.cols, rows:term.rows}); lastSize = size}
  }
  const resize = new ResizeObserver(() => requestAnimationFrame(measure))
  resize.observe(element("terminalScreen"))
  function send(value: unknown) {if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value))}
  function disconnect() {
    ++generation; clearTimeout(retry); retry = undefined
    if (socket) {socket.onopen = null; socket.onmessage = null; socket.onerror = null; socket.onclose = null; socket.close(); socket = undefined}
  }
  function terminalTheme(): ITheme {
    const style = getComputedStyle(document.documentElement)
    const color = (name: string, fallback: string) => style.getPropertyValue(`--nitra-terminal-${name}`).trim() || fallback
    return {
      background:color("background", "#1c2130"), foreground:color("foreground", "#d8deed"),
      cursor:color("cursor", "#b6a4fa"), cursorAccent:color("background", "#1c2130"),
      selectionBackground:color("selection", "#a99aef40"), selectionInactiveBackground:color("selection", "#a99aef25"),
      scrollbarSliderBackground:"#8992ae30", scrollbarSliderHoverBackground:"#8992ae55", scrollbarSliderActiveBackground:"#8992ae70",
      black:color("black", "#343c50"), red:"#ec9b9e", green:"#a3d6ac", yellow:"#e6c791",
      blue:color("blue", "#a4b8f5"), magenta:"#c5a8ed", cyan:"#91cdd9", white:color("foreground", "#d8deed"),
      brightBlack:color("bright-black", "#8c96b0"), brightRed:"#f4b2b4", brightGreen:"#b7e4bd", brightYellow:"#f2d7ab",
      brightBlue:color("bright-blue", "#bacbff"), brightMagenta:"#d7bff7", brightCyan:"#b0e1e9", brightWhite:"#f0f3fc",
    }
  }
  window.addEventListener("nitra:appearance", () => { if (term) term.options.theme = terminalTheme() }, listenerOptions)

  function createTerminal() {
    if (term) return
    term = new Terminal({
      cursorBlink:true, cursorStyle:"bar", cursorInactiveStyle:"bar", cursorWidth:2,
      fontSize, fontFamily:getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() || "monospace", fontWeight:400, fontWeightBold:600,
      lineHeight:1.35, letterSpacing:0, customGlyphs:true, drawBoldTextInBrightColors:false, minimumContrastRatio:4.5,
      scrollback:5000,
      theme:terminalTheme(), allowProposedApi:false,
    })
    fit = new FitAddon(); search = new SearchAddon(); term.loadAddon(fit); term.loadAddon(search); term.open(element("terminalScreen"))
    // Draw block/box characters to the cell edges. Font glyphs in the DOM
    // renderer leave gaps in CLI logos and borders when line height is increased.
    const display = term
    let renderer: WebglAddon | undefined
    const fallback = () => {
      renderer?.dispose()
      if (disposed || term !== display) return
      display.options.lineHeight = 1
      requestAnimationFrame(measure)
    }
    try {
      renderer = new WebglAddon()
      renderer.onContextLoss(fallback)
      display.loadAddon(renderer)
    } catch {fallback()}
    term.onData(data => {
      if (finished || busy) return
      if (socket?.readyState !== WebSocket.OPEN) {feedback(uiText("连接已断开，请等待重连后输入。")); return}
      if (socket.bufferedAmount > (1 << 20)) {feedback(uiText("输入发送中，请稍后再试。")); return}
      // Bound each frame by UTF-8 byte size, including multi-byte pasted text.
      for (const chunk of data.match(/[\s\S]{1,4096}/gu) || []) send({type:"input", data:chunk})
    })
    requestAnimationFrame(measure)
  }
  async function connect() {
    if (!current || !term || disposed || connectingGeneration === generation || finished) return
    const display = term
    disconnect(); busy = false
    lastSize = ""
    const revision = generation, id = current.id
    connectingGeneration = revision
    try {
      // Reconnect only after queued output has been parsed, so its sequence is
      // acknowledged exactly once even if the socket closed during term.write.
      await new Promise<void>(resolve => display.write("", resolve))
      const auth = await api<{ticket: string}>(`/api/terminals/${encodeURIComponent(id)}/ticket`, "POST", {})
      if (disposed || revision !== generation) return
      const url = new URL(`/terminal-stream/${encodeURIComponent(id)}`, location.href); url.protocol = location.protocol === "https:" ? "wss:" : "ws:"
      const ws = new WebSocket(url); socket = ws; status(uiText("正在连接…"))
      ws.onopen = () => {if (disposed || revision !== generation || socket !== ws) return; ws.send(JSON.stringify({ticket:auth.ticket, since:seq})); measure()}
      ws.onmessage = event => {
        if (revision !== generation || disposed || term !== display) return
        const message = JSON.parse(event.data)
        if (message.type === "output") {
          status(uiText("已连接")); const bytes = Uint8Array.from(atob(message.data), c => c.charCodeAt(0))
          display.write(bytes, () => {if (disposed || term !== display) return; seq = message.seq; if (socket === ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({type:"ack", seq}))})
        } else if (message.type === "gap") {display.reset(); seq = message.seq; feedback(message.message)}
        else if (message.type === "exit") terminalExited(message.exit_code)
        else if (message.type === "busy" || message.type === "error") {busy = true; status(uiText("未连接")); feedback(message.message)}
      }
      ws.onclose = () => {if (disposed || revision !== generation || finished || busy) return; status(uiText("连接中断，正在重连…")); retry = setTimeout(() => void connect(), 1500)}
      ws.onerror = () => {if (!disposed && revision === generation && socket === ws) status(uiText("连接失败"))}
      status(uiText("已连接")); if (active) term?.focus()
    } catch (error) {if (!disposed && revision === generation) {status(uiText("未连接")); feedback((error as Error).message)}}
    finally {if (connectingGeneration === revision) connectingGeneration = undefined}
  }
  async function showTerminal(info: TerminalInfo) {
    if (current?.id === info.id && term) return
    disconnect(); term?.dispose(); term = undefined; fit = undefined; search = undefined; element("terminalScreen").replaceChildren()
    current = info; seq = 0; finished = false
    const project = projects.find(p => p.id === info.project_id)
    saved = {...saved, title:[project?.name, info.name].filter(Boolean).join(" · "), context:project?.name || info.cwd, terminal:{id:info.id,projectID:info.project_id,sessionID:info.session_id,bindingID:info.binding_id,cwd:info.cwd}}
    element("terminalLauncher").hidden = true; element("terminalConsole").hidden = false
    element<HTMLButtonElement>("stopTerminal").disabled = info.state !== "running"
    element("terminalStatusBadge").hidden = false; element("terminalRuntimeActions").hidden = false
    element<HTMLDetailsElement>("terminalDirectoryContext").open = false
    context(); await terminalFonts
    if (disposed || current !== info) return
    createTerminal(); publish(); await connect()
  }
  async function restore(value: PageSnapshot) {
    if (disposed) return
    const revision = ++restoreRevision; restoring = true; saved = {...value, environment:value.environment || "local", title:value.title || uiText("终端"), terminal:{...value.terminal}}
    feedback()
    syncLauncher()
    try {
      if (saved.environment !== "local") throw new Error(uiText("内置终端目前仅支持本机执行环境。"))
      const [overview, available, terminals] = await Promise.all([api<{projects: Project[]}>("/api/state"), api<TerminalProfile[]>("/api/terminal-profiles"), api<TerminalInfo[]>("/api/terminals")])
      if (disposed || revision !== restoreRevision) return
      projects = overview.projects; profiles = available.filter(p => !p.id.startsWith("custom-")); customProfiles = available.filter(p => p.id.startsWith("custom-")); rows = terminals
      if (saved.terminal?.id) {
        const info = rows.find(row => row.id === saved.terminal?.id)
        if (!info) throw new Error(uiText("这个终端已结束或后台已重启，请新建终端。"))
        await showTerminal(info)
      } else {
        const roots = mainCreationProjects(projects)
        const cwd = saved.terminal?.cwd || saved.conversation?.creationDirectory
        resetCreationChoices(directoryChoices)
        if (saved.terminal?.bindingID) {
          const project = projects.find(project => project.id === saved.terminal?.projectID)
          const option = new Option(project?.name || uiText("对话工作目录"), project?.id || "")
          option.dataset.name = project?.name || uiText("对话工作目录")
          option.title = saved.terminal.cwd || project?.path || ""
          projectSelect.replaceChildren(option)
        } else {
          const preferred = cwd || conversationDefaults.get("terminal-directory")
          const requested = saved.terminal?.projectID
          const project = roots.find(project => requested ? project.id === requested : project.path === preferred || project.worktrees.some(tree => tree.path === preferred))
          const defaultOption = new Option(uiText("默认目录（无需项目）"), "")
          defaultOption.dataset.name = uiText("默认目录（无需项目）")
          defaultOption.dataset.branch = ""
          const options = [
            defaultOption,
            ...roots.map(project => {
              const branch = project.worktrees.find(tree => tree.path === project.path)?.branch
              const option = new Option([project.name, branch].filter(Boolean).join(" · "), project.id)
              option.dataset.name = project.name
              option.dataset.branch = branch || ""
              option.title = project.path
              return option
            }),
            ...localDirectories.map(entry => {
              const option = new Option([entry.name, entry.branch].filter(Boolean).join(" · "), entry.value)
              option.dataset.name = entry.name
              option.dataset.branch = entry.branch
              option.title = entry.cwd
              return option
            }),
          ]
          projectSelect.replaceChildren(...options)
          const explicitDefault = saved.conversation !== undefined && !requested && !cwd
          projectSelect.value = project?.id || (!explicitDefault && !requested && !cwd ? roots[0]?.id : "") || ""
        }
        workingDirectoryChanged()
        renderCustomProfiles()
        showRows()
      }
    } catch (error) {if (!disposed && revision === restoreRevision) feedback((error as Error).message)}
    finally {if (!disposed && revision === restoreRevision) {restoring = false; syncLauncher(); publish(); post("workhub:page-restored")}}
  }

  projectSelect.onchange = () => {workingDirectoryChanged(); feedback(); showRows(); publish()}
  profileSelect.onchange = () => {
    const profile = customProfiles.find(profile => profile.id === profileSelect.value)
    nameInput.value = profile?.name || ""
    executable.value = profile?.executable || ""
    argsInput.value = JSON.stringify(profile?.args || [])
    envInput.value = "{}"
    feedback()
  }
  element("saveTerminalProfile").onclick = async () => {
    if (startingProfile || savingProfile) return
    savingProfile = true
    const button = element("saveTerminalProfile")
    button.textContent = uiText("保存中…")
    syncLauncher()
    feedback()
    try {
      if (!executable.value.trim()) throw new Error(uiText("请填写可执行文件"))
      const id = profileSelect.value.startsWith("custom-") ? profileSelect.value : `custom-${crypto.randomUUID()}`
      const profile: TerminalProfile = {id, name:nameInput.value.trim() || executable.value.trim(), executable:executable.value.trim(), args:parsedArgs(), available:true}
      const result = await api<TerminalProfile>("/api/terminal-profiles", "POST", profile)
      if (disposed) return
      customProfiles = [...customProfiles.filter(p => p.id !== id), result]
      renderCustomProfiles(id); feedback(uiText("启动配置已保存；环境变量不会保存。"), true)
    } catch (error) {if (!disposed) feedback((error as Error).message, true)}
    finally {savingProfile = false; if (!disposed) {button.textContent = uiText("保存启动配置"); syncLauncher()}}
  }
  async function launchTerminal(id: string) {
    const target = saved.terminal
    if (startingProfile || savingProfile || current || restoring || saved.environment !== "local") return
    startingProfile = id
    syncLauncher()
    feedback()
    try {
      const preset = customProfiles.find(profile => profile.id === id)
      const command = id === "custom"
        ? {name:nameInput.value.trim(), executable:executable.value.trim(), args:parsedArgs(), env:parsedEnv()}
        : preset ? {name:preset.name, executable:preset.executable, args:preset.args || []} : undefined
      if (command && !command.executable) throw new Error(uiText("请填写可执行文件"))
      const directory = target?.bindingID ? {session_id:target.sessionID,binding_id:target.bindingID} : {project_id:target?.projectID,cwd:target?.cwd || undefined}
      const info = await api<TerminalInfo>("/api/terminals", "POST", {...directory, profile_id:command ? "custom" : id, ...command, cols:100, rows:30})
      conversationDefaults.set("terminal-directory",info.cwd)
      if (!disposed) await showTerminal(info)
    } catch (error) {if (!disposed) feedback((error as Error).message, true)}
    finally {startingProfile = undefined; if (!disposed) syncLauncher()}
  }
  element<HTMLFormElement>("terminalForm").onsubmit = event => {
    event.preventDefault()
    if (customTerminal.open) void launchTerminal("custom")
  }
  element("terminalContext").onclick = () => {
    const project = saved.terminal?.projectID
    if (project) post("workhub:page-open", {snapshot:{route:`/projects/${encodeURIComponent(project)}?${new URLSearchParams({directory:saved.terminal?.cwd || ""})}`,environment:saved.environment}})
  }
  function openConversationForm(kind: "ui" | "cloud") {
    if (current || startingProfile || savingProfile) return
    const project = saved.terminal?.projectID
    const cwd = saved.terminal?.cwd
    post("workhub:conversation-kind", {kind, snapshot:{...saved,terminal:{projectID:project,cwd},conversation:{...saved.conversation,
      scope:project ? {kind:"project",id:project,environment:saved.environment} : {kind:"all"},
      creationDirectory:cwd || "",selected:null,creating:true,pane:"detail"}}})
  }
  element("terminalKindUI").onclick = () => openConversationForm("ui")
  element("terminalKindCloud").onclick = () => openConversationForm("cloud")
  element("refreshTerminals").onclick = () => void refreshRows().catch(error => feedback(error.message))
  element("reconnectTerminal").onclick = () => {if (finished) {feedback(uiText("终端已退出，请新建终端。")); return}; feedback(); void connect()}
  function showSearch(open: boolean) {
    element("terminalSearchBar").hidden = !open
    element("openTerminalSearch").setAttribute("aria-expanded", String(open))
    if (open) element<HTMLInputElement>("terminalSearch").focus()
    else element("openTerminalSearch").focus()
  }
  element("openTerminalSearch").onclick = () => showSearch(!!element("terminalSearchBar").hidden)
  element("closeTerminalSearch").onclick = () => showSearch(false)
  element("terminalSearchNext").onclick = () => search?.findNext(element<HTMLInputElement>("terminalSearch").value)
  element("terminalSearch").onkeydown = event => {if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.altKey) {event.preventDefault(); search?.findNext(element<HTMLInputElement>("terminalSearch").value)} else if (event.key === "Escape") {event.stopPropagation(); showSearch(false)}}
  element("stopTerminal").onclick = () => {element<HTMLDetailsElement>("terminalActionMenu").open = false; element<HTMLDialogElement>("stopTerminalDialog").showModal()}
  element<HTMLDialogElement>("stopTerminalDialog").onclose = () => {
    if (element<HTMLDialogElement>("stopTerminalDialog").returnValue !== "stop" || !current) return
    const id = current.id
    status(uiText("正在结束…"))
    void api<TerminalInfo>(`/api/terminals/${encodeURIComponent(id)}/stop`, "POST", {}).then(info => {
      if (disposed || current?.id !== id || finished) return
      if (info.state === "exited") terminalExited(info.exit_code)
    }).catch(error => {
      if (disposed || current?.id !== id || finished) return
      status(uiText("结束失败")); feedback(error.message)
    })
  }

  document.addEventListener("pointerdown", () => post("workhub:page-focus"), {...listenerOptions,capture:true})
  document.addEventListener("focusin", () => post("workhub:page-focus"), listenerOptions)
  window.addEventListener("workhub:pane-drag", event => {
    const detail = (event as CustomEvent<{phase: "start" | "move" | "end" | "cancel"; clientX?: number; clientY?: number}>).detail
    if (detail && ["start", "move", "end", "cancel"].includes(detail.phase)) {
      post("workhub:page-pane-drag", detail)
    }
  }, listenerOptions)
  function dispose() {
    if (disposed) return
    disposed = true; ++restoreRevision; listeners.abort(); disconnect(); resize.disconnect(); term?.dispose(); term = undefined; fit = undefined; search = undefined; clearInterval(poll)
    terminalTools.unmount(); unmountSurface()
    if (document.createElement === createNoncedElement) document.createElement = createElement
  }
  window.addEventListener("pagehide", dispose, {...listenerOptions,once:true})
  window.addEventListener("message", event => {
    if (disposed || event.source !== host || event.origin !== location.origin || !event.data) return
    const message = readPageMessage(event.data)
    if (!message) return
    if (message.type === "workhub:page-restore") {active = !!message.active; void restore(message.snapshot)}
    else if (message.type === "workhub:page-active") {active = !!message.active; if (active) requestAnimationFrame(measure)}
    else if (message.type === "workhub:parallel-layout") {
      const root = document.documentElement
      root.setAttribute("data-workspace-layout-synced", "")
      root.toggleAttribute("data-workspace-pane", !!message.split)
      root.toggleAttribute("data-workspace-focused", !!message.focused)
      root.toggleAttribute("data-workspace-zoomed", !!message.zoomed)
      root.toggleAttribute("data-workspace-compact", !!message.compact)
      root.toggleAttribute("data-workspace-can-zoom", !!message.canZoom)
      root.toggleAttribute("data-workspace-can-split-right", message.canSplitRight ?? message.canSplit !== false)
      root.toggleAttribute("data-workspace-can-split-down", message.canSplitDown ?? message.canSplit !== false)
      root.toggleAttribute("data-workspace-can-split-left", message.canSplitLeft ?? message.canSplit !== false)
      root.toggleAttribute("data-workspace-can-split-up", message.canSplitUp ?? message.canSplit !== false)
      root.toggleAttribute("data-workspace-can-close", !!message.canClose)
      window.dispatchEvent(new Event("workhub:parallel-layout"))
      element("closeTerminalView").hidden = !message.split
      element("zoomTerminal").hidden = !message.split || !message.canZoom
      const zoomLabel = message.zoomed ? uiText("恢复分栏") : uiText("放大当前对话")
      element("zoomTerminal").setAttribute("aria-label", zoomLabel); element("zoomTerminal").title = zoomLabel
      element("zoomTerminal").dataset.zoomed = String(!!message.zoomed)
    } else if (message.type === "workhub:page-closing") dispose()
    else if (message.type === "workhub:page-navigate" && typeof message.route === "string") post("workhub:page-open", {snapshot:{route:message.route, environment:saved.environment}})
  }, listenerOptions)
  const poll = setInterval(() => {if (active && !current && !restoring && !disposed && saved.environment === "local") void refreshRows().catch(() => {})}, 5000)
  ;(window as Window & {WorkHubPage?: object}).WorkHubPage = {snapshot, canClose:() => !startingProfile && !savingProfile, dispose, get restoring() {return restoring}}
  context()
  syncLauncher()
  post("workhub:page-ready")

  return {dispose}

}
