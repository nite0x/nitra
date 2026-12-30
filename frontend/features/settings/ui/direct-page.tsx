import {renderToStaticMarkup} from "react-dom/server"
import {Toaster, toast} from "sonner"
import {createAPIClient} from "@/core/api-client"
import {uiText} from "@/shared/i18n"
import {setupPaneScrollbar} from "@/shared/lib/overlay-scrollbar"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"
import {mountSettings} from "../bridge"
import {
  defaultAppearance,
  type Environment,
  type SettingsHost,
  type SidebarListDisplay,
  type TerminalAvailability,
} from "../model/contracts"
import {EnvironmentForm} from "./forms"
import {setupSettingsNavigation} from "./navigation"
import {SettingsPage} from "./settings"

export interface DirectSettingsContext {
  active: boolean
  environment: string
  section?: string
  onEnvironmentChange?: (environment: string) => void
  choices: SettingsHost["choices"]
}

interface HostGlobals {
  WorkHubResourcePanel?: SettingsHost["preferences"]["resourcePanel"]
  NitraTheme?: SettingsHost["preferences"]["theme"]
  NitraChatInput?: {current(): string; apply(value: string): void}
  NitraI18n?: {language?: string}
}

interface EnvironmentsResponse {
  environments: Environment[]
  distributions: string[]
  platform?: string
  wsl_supported?: boolean
  wsl_message?: string
}

interface WorkspaceStateResponse {
  root?: string
  terminal?: TerminalAvailability
}

const SIDEBAR_MODE_KEY = "workhub:conversation-list-mode:v1"
const SIDEBAR_DISPLAY_KEY = "workhub:conversation-project-display:v1"
const SIDEBAR_DEFAULTS = {icons: true, counts: false}

function readSidebarPreference(): SidebarListDisplay {
  let mode: "grouped" | "recent" = "grouped"
  const display = {...SIDEBAR_DEFAULTS}
  try {
    if (localStorage.getItem(SIDEBAR_MODE_KEY) === "recent") mode = "recent"
    const parsed = JSON.parse(localStorage.getItem(SIDEBAR_DISPLAY_KEY) || "null") as Record<
      string,
      unknown
    > | null
    if (parsed && typeof parsed === "object") {
      display.icons = typeof parsed.icons === "boolean" ? parsed.icons : SIDEBAR_DEFAULTS.icons
      display.counts = typeof parsed.counts === "boolean" ? parsed.counts : SIDEBAR_DEFAULTS.counts
    }
  } catch {
    /* Keep defaults when storage is unavailable. */
  }
  return {mode, ...display}
}

function escapeHTML(value: unknown) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[c] || c,
  )
}

function ensureToaster() {
  if (document.getElementById("workspaceToaster")) return
  const host = document.createElement("div")
  host.id = "workspaceToaster"
  host.className = "shadcn-scope"
  document.body.append(host)
  const root = createRecoverableRoot(host)
  root.render(
    <Toaster
      position="bottom-right"
      closeButton
      richColors
      visibleToasts={3}
      containerAriaLabel={uiText("通知")}
      toastOptions={{closeButtonAriaLabel: uiText("关闭通知")}}
    />,
  )
  window.addEventListener("pagehide", () => root.unmount(), {once: true})
}

function showToast(message: string, isError = false) {
  ensureToaster()
  const host = document.getElementById("workspaceToaster")
  const parent = Array.from(document.querySelectorAll("dialog[open]")).at(-1) || document.body
  if (host && host.parentElement !== parent) parent.append(host)
  if (isError) toast.error(message, {duration: 9000})
  else toast.success(message, {duration: 4500})
}

async function copyText(text: string) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      showToast(uiText("已复制到剪贴板"))
      return
    }
  } catch {
    /* Fall back to textarea copy below. */
  }
  const area = document.createElement("textarea")
  area.value = text
  area.readOnly = true
  area.style.position = "fixed"
  area.style.opacity = "0"
  document.body.append(area)
  try {
    area.select()
    document.execCommand("copy")
    showToast(uiText("已复制到剪贴板"))
  } catch {
    showToast(uiText("复制失败，请手动复制"), true)
  } finally {
    area.remove()
  }
}

interface MountedSettings {
  update: (context: DirectSettingsContext) => void
  dispose: () => void
}

const instances = new Map<HTMLElement, MountedSettings>()

function mountDirectSettings(container: HTMLElement, initial: DirectSettingsContext): MountedSettings {
  let active = initial.active
  let activeEnvironment = initial.environment || "local"
  let onEnvironmentChange = initial.onEnvironmentChange
  let environmentRevision = 0
  let busy = false
  let loaded = false
  let rootPath = ""
  let terminalState: TerminalAvailability = {}
  let inventory: Environment[] = [{id: "local", name: uiText("本机")}]
  const readOnly =
    document.querySelector<HTMLMetaElement>('meta[name="session-mode"]')?.content === "readonly"

  const request = createAPIClient({
    token: document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content || "",
    context: () => ({environment: activeEnvironment, revision: environmentRevision}),
    read: (path, options) => fetch(path, options),
    text: uiText,
  })

  container.innerHTML = ""
  const section = document.createElement("section")
  section.id = "settingsPage"
  section.className = "settings-page shadcn-scope"
  section.setAttribute("aria-label", uiText("设置"))
  section.innerHTML = renderToStaticMarkup(<SettingsPage />)
  const disposeScrollbar = setupPaneScrollbar(section.querySelector(".settings-sections"))

  const envDialog = document.createElement("dialog")
  envDialog.id = "environmentDialog"
  envDialog.className = "shadcn-scope"
  envDialog.setAttribute("aria-labelledby", "environmentTitle")
  envDialog.innerHTML = renderToStaticMarkup(<EnvironmentForm />)

  container.append(section, envDialog)

  const nav = setupSettingsNavigation()

  const sidebarListeners = new Set<() => void>()
  let sidebarSnapshot = readSidebarPreference()
  const syncSidebarSnapshot = () => {
    const next = readSidebarPreference()
    if (
      next.mode === sidebarSnapshot.mode &&
      next.icons === sidebarSnapshot.icons &&
      next.counts === sidebarSnapshot.counts
    ) {
      return
    }
    sidebarSnapshot = next
    for (const listener of sidebarListeners) listener()
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === SIDEBAR_MODE_KEY || event.key === SIDEBAR_DISPLAY_KEY || event.key === null) {
      syncSidebarSnapshot()
    }
  }
  window.addEventListener("storage", onStorage)
  window.addEventListener("workhub:sidebar-display", syncSidebarSnapshot)

  const globals = window as unknown as HostGlobals
  const sidebarListPreference: NonNullable<SettingsHost["preferences"]["sidebarList"]> = {
    current: () => sidebarSnapshot,
    subscribe(listener) {
      sidebarListeners.add(listener)
      return () => sidebarListeners.delete(listener)
    },
    apply(next) {
      const mode: "grouped" | "recent" = next.mode === "recent" ? "recent" : "grouped"
      const projectDisplay = {
        icons: typeof next.icons === "boolean" ? next.icons : SIDEBAR_DEFAULTS.icons,
        counts: typeof next.counts === "boolean" ? next.counts : SIDEBAR_DEFAULTS.counts,
      }
      try {
        localStorage.setItem(SIDEBAR_MODE_KEY, mode)
        localStorage.setItem(SIDEBAR_DISPLAY_KEY, JSON.stringify(projectDisplay))
      } catch {
        /* Keep the current window preference. */
      }
      sidebarSnapshot = {mode, ...projectDisplay}
      for (const listener of sidebarListeners) listener()
      window.dispatchEvent(new CustomEvent("workhub:sidebar-display", {detail: {mode, projectDisplay}}))
    },
  }

  const environmentName = (id = activeEnvironment) =>
    inventory.find((entry) => entry.id === id)?.name || (id === "local" ? uiText("本机") : id)

  const mutation: SettingsHost["mutation"] = async (_message, operation, errorTarget) => {
    if (busy) return
    busy = true
    if (errorTarget) errorTarget.hidden = true
    try {
      await operation()
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      if (errorTarget) {
        errorTarget.textContent = message
        errorTarget.hidden = false
      } else {
        showToast(message, true)
      }
    } finally {
      busy = false
    }
  }

  const host: SettingsHost = {
    context: () => ({
      environment: activeEnvironment,
      inventory,
      view: active ? "settings" : "sessions",
      loaded,
      root: rootPath,
      terminal: terminalState,
      readOnly,
    }),
    request,
    environmentName,
    loadEnvironments: async () => {
      await loadEnvironments()
    },
    toast: showToast,
    copy: copyText,
    setTerminal(value) {
      terminalState = value
    },
    mutation,
    choices: initial.choices,
    broadcastDefaults(environment, provider) {
      window.dispatchEvent(
        new CustomEvent("workhub:conversation-defaults", {detail: {environment, provider}}),
      )
    },
    preferences: {
      resourcePanel: globals.WorkHubResourcePanel,
      sidebarList: sidebarListPreference,
      theme: globals.NitraTheme || {
        current: () => defaultAppearance,
        defaults: () => defaultAppearance,
        update: () => {},
        apply: () => {},
      },
      shortcut: globals.NitraChatInput || {current: () => "enter", apply: () => {}},
      language: globals.NitraI18n?.language || "system",
      async flushDrafts() {
        const saves: Promise<boolean>[] = []
        for (const pane of document.querySelectorAll(".workspace-conversation-pane")) {
          pane.dispatchEvent(new CustomEvent("workhub:flush-drafts", {detail: saves}))
        }
        return (await Promise.all(saves)).every(Boolean)
      },
      reload() {
        window.location.reload()
      },
    },
  }

  const controller = mountSettings(host)

  const envSelect = section.querySelector<HTMLSelectElement>("#environmentSelect")
  const envStatus = section.querySelector<HTMLElement>("#environmentStatus")
  const reconnectButton = section.querySelector<HTMLButtonElement>("#reconnectEnvironment")
  const addEnvButton = section.querySelector<HTMLButtonElement>("#addEnvironment")
  const envDistro = envDialog.querySelector<HTMLSelectElement>("#environmentDistro")
  const envUser = envDialog.querySelector<HTMLInputElement>("#environmentUser")
  const envRoot = envDialog.querySelector<HTMLInputElement>("#environmentRoot")
  const envImport = envDialog.querySelector<HTMLInputElement>("#environmentImport")
  const envError = envDialog.querySelector<HTMLElement>("#environmentError")
  const connectButton = envDialog.querySelector<HTMLButtonElement>("#connectEnvironment")
  const envForm = envDialog.querySelector<HTMLFormElement>("#environmentForm")

  async function loadEnvironments() {
    const data = await request<EnvironmentsResponse>("/api/environments", {environment: "local"})
    inventory = (data.environments || []).map((entry) =>
      entry.id === "local" ? {...entry, name: uiText("本机")} : entry,
    )
    if (!inventory.length) inventory = [{id: "local", name: uiText("本机")}]
    const distributions = Array.isArray(data.distributions) ? data.distributions : []
    controller.setUnregistered(
      distributions.filter((name) => !inventory.some((entry) => entry.distro === name)),
    )
    if (envSelect) {
      envSelect.innerHTML = inventory
        .map((entry) => `<option value="${escapeHTML(entry.id)}">${escapeHTML(entry.name)}</option>`)
        .join("")
      envSelect.value = activeEnvironment
    }
    if (reconnectButton) reconnectButton.hidden = activeEnvironment === "local"
    if (envDistro) {
      envDistro.innerHTML = distributions.map((name) => `<option>${escapeHTML(name)}</option>`).join("")
    }
    if (addEnvButton) {
      addEnvButton.disabled = !distributions.length
      addEnvButton.hidden = data.wsl_supported === false
      addEnvButton.title = data.wsl_message || uiText("连接已安装的 WSL 发行版")
    }
    if (connectButton) {
      connectButton.hidden = data.wsl_supported === false
      connectButton.disabled = !distributions.length
    }
    if (envStatus) envStatus.textContent = environmentName(activeEnvironment)
    controller.refresh()
  }

  async function loadEnvironmentState(envId = activeEnvironment) {
    const revision = environmentRevision
    try {
      const data = await request<WorkspaceStateResponse>("/api/state", {environment: envId})
      if (revision !== environmentRevision || envId !== activeEnvironment) return
      rootPath = data.root || ""
      terminalState = data.terminal || {}
      loaded = true
      controller.refresh()
    } catch (cause) {
      if (revision !== environmentRevision || envId !== activeEnvironment) return
      if (envStatus) envStatus.textContent = cause instanceof Error ? cause.message : String(cause)
    }
  }

  function switchEnvironment(nextEnv: string, notifyHost = true) {
    if (busy) {
      if (envSelect) envSelect.value = activeEnvironment
      showToast(uiText("请等待当前操作完成后切换环境"))
      return
    }
    const changed = nextEnv !== activeEnvironment
    activeEnvironment = nextEnv || "local"
    if (changed) {
      environmentRevision++
      loaded = false
      rootPath = ""
      terminalState = {}
    }
    if (envSelect) envSelect.value = activeEnvironment
    if (reconnectButton) reconnectButton.hidden = activeEnvironment === "local"
    if (envStatus) envStatus.textContent = environmentName(activeEnvironment)
    if (notifyHost && changed) onEnvironmentChange?.(activeEnvironment)
    controller.refresh()
    if (active) void loadEnvironmentState(activeEnvironment)
  }

  const onEnvChange = () => {
    if (envSelect) switchEnvironment(envSelect.value, true)
  }
  const onAddEnv = async () => {
    if (busy) return
    try {
      await loadEnvironments()
      if (envError) envError.hidden = true
      envDialog.showModal()
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : String(cause), true)
    }
  }
  const onEnvSubmit = async (event: SubmitEvent) => {
    event.preventDefault()
    let connected: Environment | undefined
    if (!envError) return
    await mutation(
      uiText("正在部署并连接 WSL 辅助程序"),
      async () => {
        connected = await request<Environment>("/api/environments", {
          method: "POST",
          environment: "local",
          body: JSON.stringify({
            distro: envDistro?.value || "",
            user: envUser?.value.trim() || "",
            root: envRoot?.value.trim() || "",
            import_existing: !!envImport?.checked,
          }),
        })
        envDialog.close()
        await loadEnvironments()
      },
      envError,
    )
    if (connected?.id) switchEnvironment(connected.id, true)
  }
  const onReconnect = async () => {
    await mutation(
      uiText("正在重新连接 WSL"),
      async () => {
        await request(`/api/environments/${encodeURIComponent(activeEnvironment)}/reconnect`, {
          method: "POST",
          environment: "local",
          body: "{}",
        })
        await loadEnvironments()
        showToast(uiText("执行环境已重新连接，请检查最近操作结果"))
      },
      envError || section,
    )
  }
  const onDialogClick = (event: MouseEvent) => {
    const close = event.target instanceof Element ? event.target.closest<HTMLElement>(".close-dialog") : null
    if (close && !envDialog.hasAttribute("data-block-close")) envDialog.close()
  }

  envSelect?.addEventListener("change", onEnvChange)
  addEnvButton?.addEventListener("click", () => void onAddEnv())
  envForm?.addEventListener("submit", (event) => void onEnvSubmit(event))
  reconnectButton?.addEventListener("click", () => void onReconnect())
  envDialog.addEventListener("click", onDialogClick)

  void loadEnvironments().catch((cause) => {
    if (envStatus) envStatus.textContent = cause instanceof Error ? cause.message : String(cause)
  })
  if (active) {
    void loadEnvironmentState(activeEnvironment)
    if (initial.section) nav.revealSection(initial.section)
  }

  return {
    update(next) {
      const becameActive = !active && next.active
      const nextEnv = next.environment || "local"
      active = next.active
      onEnvironmentChange = next.onEnvironmentChange
      if (nextEnv !== activeEnvironment) {
        switchEnvironment(nextEnv, false)
      } else {
        controller.refresh()
        if (becameActive) {
          void loadEnvironments().catch(() => {})
          if (!loaded) void loadEnvironmentState(activeEnvironment)
        }
      }
      if (active && next.section) {
        nav.revealSection(next.section)
      }
    },
    dispose() {
      window.removeEventListener("storage", onStorage)
      window.removeEventListener("workhub:sidebar-display", syncSidebarSnapshot)
      disposeScrollbar?.()
      nav.dispose()
      controller.dispose()
      container.replaceChildren()
    },
  }
}

export function renderSettingsPage(container: HTMLElement, context: DirectSettingsContext) {
  const existing = instances.get(container)
  if (existing) {
    existing.update(context)
    return
  }
  if (!context.active) return
  instances.set(container, mountDirectSettings(container, context))
}

export function unmountSettingsPage(container: HTMLElement) {
  const existing = instances.get(container)
  if (!existing) return
  instances.delete(container)
  existing.dispose()
}

export function disposeSettingsPages() {
  for (const instance of instances.values()) instance.dispose()
  instances.clear()
}
