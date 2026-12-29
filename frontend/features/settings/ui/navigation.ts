import {setupHelpTips} from "@/shared/ui/help-tip"

// Navigation observes the shared settings surface without owning form state.
export function setupSettingsNavigation() {
  const page = document.getElementById("settingsPage")
  if (page) setupHelpTips(page)
  const scroller = page?.querySelector<HTMLElement>(".settings-sections") || page?.closest("main")
  const nav = page?.querySelector<HTMLElement>("#categoryNav")
  const toggle = page?.querySelector<HTMLButtonElement>("#categoryToggle")
  const search = nav?.querySelector("input")
  const aliases: Record<string, string[]> = {
    general: [
      "界面语言 language",
      "布局 资源栏 项目图标 对话数量",
      "流光 呼吸 光带 速度 亮度 动效",
      "外观 主题 配色 强调色 染色 石墨灰 经典蓝紫 薄荷 浅色 深色 跟随系统 appearance theme accent color tint graphite blue indigo mint light dark system",
    ],
    conversation: ["快捷键 Enter", "标题模型"],
    defaults: ["环境 Agent 模型 权限 思考强度"],
    instructions: ["提示词 增强"],
    keys: ["API Key 密钥 Pi OpenCode 提供商"],
    environment: ["Worktree 根目录", "终端"],
    access: ["MCP CLI", "远程 MCP ChatGPT Cloudflare Tunnel OAuth"],
    remote: ["后台 服务 background", "浏览器 端口 配对 设备 browser web pairing"],
    "issue-sources": ["GitHub Linear 插件"],
    diagnostics: ["ACP RPC 登录 CLI"],
  }
  const targets: Record<string, string[]> = {
    general: ["languageTitle", "resourcePanelTitle", "composerActivityMount", "appearanceTitle"],
    keys: ["piProvider"],
    diagnostics: ["agyDiagnosticsTitle"],
    conversation: ["chatInputHeading", "sessionTitleHeading"],
    environment: ["environmentSettingsTitle", "terminalTitle"],
    access: ["mcpSettingsTitle", "remoteMCPTitle"],
    remote: ["backgroundTitle", "browserAccessTitle"],
  }
  function filter() {
    const term = search?.value.trim().toLowerCase() || ""
    nav?.querySelectorAll<HTMLElement>("[data-settings-section]").forEach((button) => {
      const key = (button.dataset.settingsSection || "").slice(9)
      const match = aliases[key]?.findIndex((label) => label.toLowerCase().includes(term)) ?? -1
      button.hidden = !!term && match < 0 && !button.textContent?.toLowerCase().includes(term)
      button.dataset.target = term ? targets[key]?.[match] || "" : ""
    })
  }
  function drawer(open: boolean) {
    nav?.parentElement?.classList.toggle("drawer-open", open)
    toggle?.setAttribute("aria-expanded", String(open))
    if (scroller) scroller.inert = open
    if (open) search?.focus()
  }
  const keyboard = (e: KeyboardEvent) => {
    if (e.key === "Escape" && toggle?.getAttribute("aria-expanded") === "true") {
      drawer(false)
      toggle.focus()
    }
    if (e.key === "Enter" && e.target === search && !e.isComposing)
      nav?.querySelector<HTMLButtonElement>("button:not([hidden])")?.click()
  }
  search?.addEventListener("input", filter)
  page?.addEventListener("keydown", keyboard)
  let routeFrame = 0
  const mark = (id: string) =>
    page?.querySelectorAll<HTMLElement>("[data-settings-section]").forEach((button) => {
      if (button.dataset.settingsSection === id) button.setAttribute("aria-current", "location")
      else button.removeAttribute("aria-current")
    })
  const reveal = (id: string) => {
    const heading = page?.querySelector<HTMLElement>(`#${id}-title`)
    if (!heading || !scroller) return
    page?.querySelectorAll<HTMLElement>(".settings-section").forEach((section) => {
      section.hidden = section.id !== id
    })
    drawer(false)
    scroller.scrollTo({top: 0, behavior: "instant"})
    heading.focus({preventScroll: true})
    mark(id)
  }
  const jump = (event: Event) => {
    const button = (event.target as Element).closest("button")
    if (!button) return
    if (button === toggle || button.id === "categoryShade")
      return drawer(button === toggle && toggle?.getAttribute("aria-expanded") !== "true")
    const section = button.dataset.settingsSection || button.dataset.jump
    if (!section) return
    const target = button.dataset.target
    if (search) search.value = ""
    filter()
    reveal(section)
    if (target) {
      const node = page?.querySelector<HTMLElement>(`#${target}`)
      const details = node?.closest("details")
      if (details) details.open = true
      if (node && scroller)
        scroller.scrollTop += node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 36
      node?.focus({preventScroll: true})
    }
  }
  const followRoute = () => {
    cancelAnimationFrame(routeFrame)
    const [route, query = ""] = location.hash.slice(1).split("?")
    if (route !== "/settings") return
    const section = new URLSearchParams(query).get("section")
    if (!section || !/^[a-z-]+$/.test(section)) return
    routeFrame = requestAnimationFrame(() => {
      reveal(`settings-${section}`)
    })
  }
  followRoute()
  window.addEventListener("workhub:route-read", followRoute)
  window.addEventListener("hashchange", followRoute)
  page?.addEventListener("click", jump)

  const resize =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          if (toggle && getComputedStyle(toggle).display === "none") drawer(false)
        })
  if (page) resize?.observe(page)
  const cleanup = () => {
    resize?.disconnect()
    page?.removeEventListener("click", jump)
    page?.removeEventListener("keydown", keyboard)
    search?.removeEventListener("input", filter)
    cancelAnimationFrame(routeFrame)
    window.removeEventListener("workhub:route-read", followRoute)
    window.removeEventListener("hashchange", followRoute)
  }
  window.addEventListener("pagehide", cleanup, {once: true})
  return {
    revealSection(section: string) {
      if (!section || !/^[a-z-]+$/.test(section)) return
      cancelAnimationFrame(routeFrame)
      routeFrame = requestAnimationFrame(() => {
        reveal(section.startsWith("settings-") ? section : `settings-${section}`)
      })
    },
    dispose() {
      window.removeEventListener("pagehide", cleanup)
      cleanup()
    },
  }
}
