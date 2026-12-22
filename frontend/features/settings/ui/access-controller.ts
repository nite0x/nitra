import {uiText} from "@/shared/i18n"
import type {BrowserAccess, MCPResult, MCPSettings, RemoteMCPAccess, SettingsHost} from "../model/contracts"
import {control as $} from "./controls"
export function createAccessController(host: SettingsHost) {
  let browserAccessState: BrowserAccess | null = null
  let browserAccessLoading = false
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

  function updateBrowserAccessDirty() {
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
      list.append(row)
    }
  }

  function renderBrowserAccess(result: BrowserAccess) {
    browserAccessState = result
    $("#browserAccessFields").hidden = !result.can_manage
    $("#browserAccessFields").disabled = !result.can_manage
    $("#browserAccessLogout").hidden = result.can_manage
    $("#browserAccessEnabled").checked = result.enabled
    $("#browserAccessPort").value = String(result.port)
    $("#browserAccessCode").value = result.code
    $("#browserAccessConnection").hidden = !result.running
    $("#browserAccessStatus").textContent = result.error
      ? uiText(result.error)
      : result.running
        ? uiText("浏览器访问已开启")
        : uiText("浏览器访问已关闭")
    updateBrowserAccessDirty()
    renderCopyAddresses($("#browserAccessAddresses"), result.can_manage ? result.addresses : [])
  }

  async function loadBrowserAccess() {
    browserAccessLoading = true
    try {
      renderBrowserAccess(
        await host.request<BrowserAccess>("/api/settings/browser-access", {environment: "local"}),
      )
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause))
      $("#browserAccessStatus").textContent = error.message
    } finally {
      browserAccessLoading = false
    }
  }

  async function saveBrowserAccess(regenerate = false) {
    if (browserAccessLoading || !browserAccessState?.can_manage) return
    browserAccessLoading = true
    $("#browserAccessFields").disabled = true
    try {
      const enabled = regenerate ? browserAccessState.enabled : $("#browserAccessEnabled").checked
      const port = regenerate ? browserAccessState.port : Number($("#browserAccessPort").value)
      renderBrowserAccess(
        await host.request<BrowserAccess>("/api/settings/browser-access", {
          method: "PUT",
          environment: "local",
          body: JSON.stringify({enabled, port, regenerate_code: regenerate}),
        }),
      )
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause))
      $("#browserAccessStatus").textContent = error.message
    } finally {
      browserAccessLoading = false
      $("#browserAccessFields").disabled = !browserAccessState?.can_manage
    }
  }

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
    refresh() {
      if (host.context().view !== "settings") return
      if (!browserAccessState && !browserAccessLoading) void loadBrowserAccess()
      if (!remoteMCPState && !remoteMCPLoading) void loadRemoteMCP()
      if (!mcpSettingsChecked) void loadMCPSettings()
    },
  }
}
