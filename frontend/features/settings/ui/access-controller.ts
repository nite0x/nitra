import {uiText} from "@/shared/i18n"
import type {
  BackgroundSettings,
  BrowserAccess,
  MCPResult,
  MCPSettings,
  RemoteMCPAccess,
  SettingsHost,
} from "../model/contracts"
import {control as $} from "./controls"
export function createAccessController(host: SettingsHost) {
  let browserAccessState: BrowserAccess | null = null
  let browserAccessLoading = false
  let disposed = false
  let expiryTimer: number | undefined
  let backgroundLoaded = false
  let backgroundLoading = false
  let remoteMCPState: RemoteMCPAccess | null = null
  let remoteMCPLoading = false
  let mcpSettingsChecked = false
  let mcpSettingsBusy = false
  let mcpAgentSettings: MCPSettings | null = null
  const mcpStatusText: Record<string, string> = {
    available: "可安装",
    installed: "已安装",
    conflict: "已存在同名配置，请在 Agent 中检查 nitra。",
    missing_cli: "未找到 Agent CLI，请先安装后刷新。",
    unavailable: "无法读取 MCP 配置，请检查 Agent 后刷新。",
  }

  function renderMCPSettings() {
    const canManage = mcpAgentSettings?.can_manage !== false
    $("#mcpAgentRows").hidden = !canManage
    $("#mcpSettingsReload").hidden = !canManage
    $("#mcpSettingsReload").disabled = mcpSettingsBusy
    for (const row of $("#mcpAgentRows").querySelectorAll<HTMLElement>("[data-mcp-agent]")) {
      const id = row.dataset.mcpAgent
      if (!id) continue
      const status = mcpAgentSettings?.agents.find((item) => item.agent === id)?.status
      const install = row.querySelector<HTMLButtonElement>("[data-mcp-install]")
      const description = row.querySelector<HTMLElement>("[data-mcp-status]")
      if (!install || !description) continue
      install.disabled = mcpSettingsBusy || status !== "available"
      description.textContent = uiText(
        mcpStatusText[status || ""] || "无法读取 MCP 配置，请检查 Agent 后刷新。",
      )
    }
  }

  function showMCPSettingsError(message = "") {
    const feedback = $("#mcpSettingsError")
    feedback.textContent = message
    feedback.hidden = !message
  }

  async function loadMCPSettings() {
    if (mcpSettingsBusy) return
    mcpSettingsChecked = true
    mcpSettingsBusy = true
    $("#mcpSettingsReload").disabled = true
    for (const button of $("#mcpAgentRows").querySelectorAll<HTMLButtonElement>("[data-mcp-install]"))
      button.disabled = true
    $("#mcpSettingsStatus").textContent = uiText("正在检测 Agent…")
    showMCPSettingsError()
    try {
      const result = await host.request<MCPSettings>("/api/settings/mcp", {environment: "local"})
      if (!Array.isArray(result.agents)) throw new Error(uiText("无法读取 MCP 安装状态，请刷新后重试。"))
      mcpAgentSettings = result
      $("#mcpSettingsStatus").textContent = result.can_manage ? "" : uiText("请在主机上的 Nitra 中安装 MCP")
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause))
      $("#mcpSettingsStatus").textContent = ""
      showMCPSettingsError(error.message || uiText("无法读取 MCP 安装状态，请刷新后重试。"))
    } finally {
      mcpSettingsBusy = false
      renderMCPSettings()
    }
  }

  $("#mcpSettingsReload").addEventListener("click", () => {
    void loadMCPSettings()
  })
  $("#mcpAgentRows").addEventListener("click", async (event) => {
    const button =
      event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-mcp-install]") : null
    if (!button || button.disabled || mcpSettingsBusy) return
    const agent = button.closest<HTMLElement>("[data-mcp-agent]")?.dataset.mcpAgent
    if (!agent || !mcpAgentSettings) return
    mcpSettingsBusy = true
    renderMCPSettings()
    $("#mcpSettingsStatus").textContent = uiText("正在安装 MCP…")
    showMCPSettingsError()
    try {
      const result = await host.request<MCPResult>("/api/settings/mcp", {
        method: "POST",
        environment: "local",
        body: JSON.stringify({agent}),
      })
      if (result.agent !== agent || !Object.hasOwn(mcpStatusText, result.status))
        throw new Error(uiText("无法读取 MCP 安装状态，请刷新后重试。"))
      const item = mcpAgentSettings?.agents.find((item) => item.agent === agent)
      if (item) item.status = result.status
      $("#mcpSettingsStatus").textContent = uiText(
        result.status === "installed"
          ? "已安装 MCP，重新打开 Agent 会话后即可使用。"
          : mcpStatusText[result.status] || "无法读取 MCP 安装状态，请刷新后重试。",
      )
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause))
      $("#mcpSettingsStatus").textContent = ""
      showMCPSettingsError(error.message || uiText("未能保存 MCP 配置，请检查 Agent 设置与文件权限后重试。"))
    } finally {
      mcpSettingsBusy = false
      renderMCPSettings()
    }
  })

  async function backgroundSettings(enabled?: boolean) {
    if (backgroundLoading || disposed) return
    backgroundLoading = true
    $("#backgroundFields").disabled = true
    try {
      const result = await host.request<BackgroundSettings>("/api/settings/background", {
        environment: "local",
        ...(enabled === undefined ? {} : {method: "PUT", body: JSON.stringify({enabled})}),
      })
      if (disposed) return
      backgroundLoaded = true
      $("#backgroundEnabled").checked = result.headless || result.enabled
      $("#backgroundEnabled").disabled = result.headless
      $("#backgroundStatus").textContent = result.running
        ? uiText(result.headless ? "独立服务运行中 · {0}" : "服务运行中 · {0}", result.version)
        : uiText("后台正在退出")
      $("#backgroundFields").disabled = !result.running
    } catch (error) {
      if (disposed) return
      if (enabled !== undefined) $("#backgroundEnabled").checked = !enabled
      $("#backgroundFields").disabled = !backgroundLoaded
      $("#backgroundStatus").textContent = error instanceof Error ? error.message : String(error)
    } finally {
      backgroundLoading = false
    }
  }
  $("#backgroundEnabled").addEventListener(
    "change",
    () => void backgroundSettings($("#backgroundEnabled").checked),
  )
  const dialog = $("#stopBackgroundDialog")
  $("#stopBackground").addEventListener("click", () => dialog.showModal())
  $("#cancelBackgroundStop").addEventListener("click", () => dialog.close())
  dialog.addEventListener("cancel", (event) => {
    if ($("#confirmBackgroundStop").disabled) event.preventDefault()
  })
  $("#confirmBackgroundStop").addEventListener("click", async () => {
    $("#confirmBackgroundStop").disabled = true
    $("#cancelBackgroundStop").disabled = true
    try {
      if (!(await host.preferences.flushDrafts())) throw new Error(uiText("草稿保存失败，请重试"))
      if (disposed) return
      await host.request("/api/service/stop?confirm=1", {method: "POST", environment: "local", body: "{}"})
      if (disposed) return
      $("#stopBackgroundTitle").textContent = uiText("后台正在退出")
      $("#stopBackgroundImpact").textContent = uiText("请关闭此窗口。重新打开 Nitra 可再次启动服务。")
      $("#cancelBackgroundStop").hidden = true
      $("#confirmBackgroundStop").hidden = true
      window.dispatchEvent(new Event("nitra:service-stopped"))
    } catch (error) {
      if (disposed) return
      dialog.close()
      $("#backgroundStatus").textContent = error instanceof Error ? error.message : String(error)
      $("#confirmBackgroundStop").disabled = false
      $("#cancelBackgroundStop").disabled = false
    }
  })

  function renderDevices(result: BrowserAccess) {
    window.clearInterval(expiryTimer)
    const showExpiry = () => {
      const remaining = Math.ceil((Date.parse(result.code_expires_at || "") - Date.now()) / 1000)
      const valid = result.code && (!result.code_expires_at || remaining > 0)
      $("#browserAccessCode").value = valid ? result.code : ""
      $("#copyBrowserAccessCode").disabled = !valid
      $("#browserAccessExpiry").textContent =
        valid && remaining > 0 ? uiText("剩余 {0} 秒", String(remaining)) : ""
      if (!valid) window.clearInterval(expiryTimer)
    }
    if (result.code_expires_at) {
      let ticks = 0
      expiryTimer = window.setInterval(() => {
        showExpiry()
        // Pairing consumes the code immediately. Refresh only while a code is
        // pending and its owner is visible so a newly paired device appears.
        if (++ticks % 5 === 0 && !document.hidden && $("#browserAccessConnection").getClientRects().length)
          void loadBrowserAccess(true)
      }, 1000)
    }
    showExpiry()
    const list = $("#browserDevices")
    list.replaceChildren()
    const devices = result.devices ?? []
    $("#revokeBrowserDevices").disabled = !devices.length && !result.code
    if (!devices.length) list.textContent = uiText("暂无已配对设备")
    for (const device of devices) {
      const row = document.createElement("li")
      const name = document.createElement("span")
      name.textContent = uiText(
        "{0} · 最近访问 {1}",
        device.name,
        new Date(device.last_seen).toLocaleString(),
      )
      const revoke = document.createElement("button")
      revoke.type = "button"
      revoke.textContent = uiText("撤销设备")
      revoke.addEventListener("click", () => void saveBrowserAccess(false, device.id))
      row.append(name, revoke)
      list.append(row)
    }
  }

  function updateBrowserAccessDirty() {
    $("#browserAccessWarning").hidden = !$("#browserAccessEnabled").checked
    const button = $("#saveBrowserAccess")
    if (!button || !browserAccessState) return
    const dirty =
      $("#browserAccessEnabled").checked !== !!browserAccessState.enabled ||
      Number($("#browserAccessPort").value) !== Number(browserAccessState.port)
    button.dataset.dirty = dirty ? "true" : "false"
  }

  function renderCopyAddresses(list: HTMLElement, items: string[]) {
    list.replaceChildren()
    for (const address of items) {
      if (!address) continue
      const row = document.createElement("li")
      const label = document.createElement("code")
      label.textContent = address
      const button = document.createElement("button")
      button.type = "button"
      button.textContent = uiText("复制地址")
      button.setAttribute("aria-label", uiText("复制地址 {0}", address))
      button.addEventListener("click", () => host.copy(address))
      row.append(label, button)
      if (list.id === "browserAccessAddresses") {
        const open = document.createElement("button")
        open.type = "button"
        open.textContent = uiText("在浏览器中打开")
        open.addEventListener("click", async () => {
          try {
            await host.request("/api/settings/background/open", {
              environment: "local",
              method: "POST",
              body: "{}",
            })
          } catch (error) {
            if (!disposed)
              $("#browserAccessStatus").textContent = error instanceof Error ? error.message : String(error)
          }
        })
        row.append(open)
      }
      list.append(row)
    }
  }

  function renderBrowserAccess(result: BrowserAccess) {
    if (disposed) return
    browserAccessState = result
    $("#browserAccessFields").hidden = !result.can_manage
    $("#browserAccessFields").disabled = !result.can_manage
    $("#browserAccessLogout").hidden = result.can_manage
    $("#browserAccessEnabled").checked = result.enabled
    $("#browserAccessPort").value = String(result.port)
    renderDevices(result)
    $("#browserAccessConnection").hidden = !result.running
    $("#browserAccessStatus").textContent = result.error
      ? uiText(result.error)
      : result.running
        ? uiText("浏览器访问已开启")
        : uiText("浏览器访问已关闭")
    updateBrowserAccessDirty()
    renderCopyAddresses($("#browserAccessAddresses"), result.can_manage ? result.addresses : [])
  }

  async function loadBrowserAccess(devicesOnly = false) {
    if (browserAccessLoading || disposed) return
    browserAccessLoading = true
    try {
      const result = await host.request<BrowserAccess>("/api/settings/browser-access", {environment: "local"})
      if (disposed) return

      if (devicesOnly && $("#saveBrowserAccess").dataset.dirty === "true") renderDevices(result)
      else renderBrowserAccess(result)
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause))
      if (!disposed) $("#browserAccessStatus").textContent = error.message
    } finally {
      browserAccessLoading = false
    }
  }

  async function saveBrowserAccess(regenerate = false, revoke?: string) {
    if (browserAccessLoading || !browserAccessState?.can_manage) return
    browserAccessLoading = true
    $("#browserAccessFields").disabled = true
    try {
      const enabled = regenerate || revoke ? browserAccessState.enabled : $("#browserAccessEnabled").checked
      const port = regenerate || revoke ? browserAccessState.port : Number($("#browserAccessPort").value)
      renderBrowserAccess(
        await host.request<BrowserAccess>("/api/settings/browser-access", {
          method: "PUT",
          environment: "local",
          body: JSON.stringify({enabled, port, regenerate_code: regenerate, revoke}),
        }),
      )
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause))
      if (!disposed) $("#browserAccessStatus").textContent = error.message
    } finally {
      browserAccessLoading = false
      if (!disposed) $("#browserAccessFields").disabled = !browserAccessState?.can_manage
    }
  }

  $("#refreshBrowserDevices").addEventListener("click", () => void loadBrowserAccess(true))
  $("#revokeBrowserDevices").addEventListener("click", () => void saveBrowserAccess(false, "*"))
  $("#browserAccessEnabled").addEventListener("change", updateBrowserAccessDirty)
  $("#browserAccessPort").addEventListener("input", updateBrowserAccessDirty)
  $("#browserAccessForm").addEventListener("submit", (event) => {
    event.preventDefault()
    void saveBrowserAccess()
  })
  $("#copyBrowserAccessCode").addEventListener("click", () => host.copy($("#browserAccessCode").value))
  $("#resetBrowserAccessCode").addEventListener("click", () => {
    void saveBrowserAccess(true)
  })

  function updateRemoteMCPDirty() {
    const button = $("#saveRemoteMCP")
    if (!button || !remoteMCPState) return
    const manageEnabled = $("#remoteMCPAllowManage").checked
    $("#remoteMCPAllowEdit").disabled = !manageEnabled || !remoteMCPState.can_manage || remoteMCPLoading
    if (!manageEnabled) $("#remoteMCPAllowEdit").checked = false
    const dirty =
      $("#remoteMCPEnabled").checked !== !!remoteMCPState.enabled ||
      Number($("#remoteMCPPort").value) !== Number(remoteMCPState.port) ||
      $("#remoteMCPPublicUrl").value.trim() !== (remoteMCPState.public_url || "") ||
      manageEnabled !== !!remoteMCPState.allow_manage ||
      $("#remoteMCPAllowEdit").checked !== !!remoteMCPState.allow_edit
    button.dataset.dirty = dirty ? "true" : "false"
  }

  function renderRemoteMCP(result: RemoteMCPAccess) {
    remoteMCPState = result
    $("#remoteMCPFields").hidden = !result.can_manage
    $("#remoteMCPFields").disabled = !result.can_manage
    $("#remoteMCPEnabled").checked = result.enabled
    $("#remoteMCPPort").value = String(result.port)
    $("#remoteMCPPublicUrl").value = result.public_url || ""
    $("#remoteMCPAllowManage").checked = result.allow_manage
    $("#remoteMCPAllowEdit").checked = result.allow_manage && result.allow_edit
    $("#remoteMCPCode").value = result.code || ""
    $("#remoteMCPConnection").hidden = !result.running
    $("#remoteMCPStatus").textContent = !result.can_manage
      ? uiText("请在主机上的 Nitra 中配置远程 MCP")
      : result.error
        ? uiText(result.error)
        : result.running
          ? uiText("远程 MCP 已开启（令牌：{0}）", String(result.active_tokens ?? 0))
          : uiText("远程 MCP 已关闭")
    renderCopyAddresses(
      $("#remoteMCPAddresses"),
      result.can_manage ? [result.mcp_url, result.local_target] : [],
    )
    updateRemoteMCPDirty()
  }

  async function loadRemoteMCP() {
    remoteMCPLoading = true
    try {
      renderRemoteMCP(await host.request<RemoteMCPAccess>("/api/settings/remote-mcp", {environment: "local"}))
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause))
      $("#remoteMCPStatus").textContent = error.message
    } finally {
      remoteMCPLoading = false
      updateRemoteMCPDirty()
    }
  }

  async function saveRemoteMCP(options: {regenerate?: boolean; revoke?: boolean} = {}) {
    if (remoteMCPLoading || !remoteMCPState?.can_manage) return
    remoteMCPLoading = true
    $("#remoteMCPFields").disabled = true
    try {
      const keepSaved = Boolean(options.regenerate || options.revoke)
      const enabled = keepSaved ? remoteMCPState.enabled : $("#remoteMCPEnabled").checked
      const port = keepSaved ? remoteMCPState.port : Number($("#remoteMCPPort").value)
      const publicUrl = keepSaved ? remoteMCPState.public_url : $("#remoteMCPPublicUrl").value.trim()
      const allowManage = keepSaved ? remoteMCPState.allow_manage : $("#remoteMCPAllowManage").checked
      const allowEdit =
        allowManage && (keepSaved ? remoteMCPState.allow_edit : $("#remoteMCPAllowEdit").checked)
      renderRemoteMCP(
        await host.request<RemoteMCPAccess>("/api/settings/remote-mcp", {
          method: "PUT",
          environment: "local",
          body: JSON.stringify({
            enabled,
            port,
            public_url: publicUrl,
            allow_manage: allowManage,
            allow_edit: allowEdit,
            regenerate_code: Boolean(options.regenerate),
            revoke_tokens: Boolean(options.revoke),
          }),
        }),
      )
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause))
      $("#remoteMCPStatus").textContent = error.message
    } finally {
      remoteMCPLoading = false
      $("#remoteMCPFields").disabled = !remoteMCPState?.can_manage
      updateRemoteMCPDirty()
    }
  }

  $("#remoteMCPEnabled").addEventListener("change", updateRemoteMCPDirty)
  $("#remoteMCPPort").addEventListener("input", updateRemoteMCPDirty)
  $("#remoteMCPPublicUrl").addEventListener("input", updateRemoteMCPDirty)
  $("#remoteMCPAllowManage").addEventListener("change", updateRemoteMCPDirty)
  $("#remoteMCPAllowEdit").addEventListener("change", updateRemoteMCPDirty)
  $("#remoteMCPForm").addEventListener("submit", (event) => {
    event.preventDefault()
    void saveRemoteMCP()
  })
  $("#copyRemoteMCPCode").addEventListener("click", () => host.copy($("#remoteMCPCode").value))
  $("#resetRemoteMCPCode").addEventListener("click", () => {
    void saveRemoteMCP({regenerate: true})
  })
  $("#revokeRemoteMCPTokens").addEventListener("click", () => {
    void saveRemoteMCP({revoke: true})
  })

  return {
    dispose() {
      disposed = true
      window.clearInterval(expiryTimer)
    },
    refresh() {
      if (disposed || host.context().view !== "settings") return
      if (!backgroundLoaded) void backgroundSettings()
      if (!browserAccessState && !browserAccessLoading) void loadBrowserAccess()
      if (!remoteMCPState && !remoteMCPLoading) void loadRemoteMCP()
      if (!mcpSettingsChecked) void loadMCPSettings()
    },
  }
}
