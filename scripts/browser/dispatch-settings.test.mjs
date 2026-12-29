import {test} from "node:test"
import {readFile} from "node:fs/promises"
import {chromium, expect} from "@playwright/test"
import {startBrowserApp} from "../fixtures/browser-app.mjs"

for (const desktop of [false, true]) {
  const entry = desktop ? "desktop-chrome" : "browser"
  test(entry + " changes and resets Bot dispatch preferences without changing Bot access", {timeout: 60000}, async t => {
    const app = await startBrowserApp(process.env.NITRA_TEST_BINARY)
    t.after(() => app.close())
    const browser = await chromium.launch({executablePath: process.env.NITRA_BROWSER_EXECUTABLE || undefined})
    t.after(() => browser.close())
    const page = await browser.newPage({viewport: {width: 1280, height: 800}, locale: "zh-CN", colorScheme: desktop ? "dark" : "light"})
    if (desktop) {
      const chrome = await readFile(new URL("../../src-tauri/src/window-chrome.js", import.meta.url), "utf8")
      await page.addInitScript({content: chrome + '("windows");'})
    }
    const errors = []
    page.on("pageerror", e => errors.push(e.message))
    page.setDefaultTimeout(8000)
    const original = (await app.request("/api/assistant/state")).profile
    const access = await app.request("/api/assistant/access")
    await app.openWithProjectExpanded(page)
    const mode = desktop ? "dark" : "light"
    await page.evaluate(mode => window.NitraTheme.apply({...window.NitraTheme.current(), mode}), mode)
    await expect(page.locator("html")).toHaveAttribute("data-color-scheme", mode)
    const dialog = page.locator("dialog.bot-delegation-dialog")
    const development = dialog.getByLabel("开发任务")
    const confirm = dialog.getByRole("switch", {name: "执行前确认"})
    const open = async () => {
      await page.locator(".window-nav-item[data-view=assistant]").click()
      await page.locator("#workspaceMainView .nitra-assistant-shell").getByRole("button", {name: "更多操作"}).click()
      await page.getByRole("button", {name: "Bot 设置"}).click()
      await expect(development).toBeEnabled()
    }
    await open()
    await expect(dialog.getByRole("switch", {name: "修改代码时创建独立 Worktree"})).toBeChecked()
    await page.route("**/api/assistant/profile", route => route.fulfill({status: 400, json: {error: "Save failed"}}), {times: 1})
    await confirm.click()
    await expect(dialog.getByRole("alert")).toHaveText("Save failed")
    await expect(confirm).not.toBeChecked()
    await development.selectOption("codex")
    await expect(development).toHaveValue("codex")
    await confirm.check()
    await expect(confirm).toBeChecked()
    await expect(confirm).toBeEnabled()
    if (process.env.NITRA_TEST_ARTIFACT_DIR) await page.screenshot({path: process.env.NITRA_TEST_ARTIFACT_DIR + "/" + entry + "-dispatch.png"})
    await page.keyboard.press("Escape")
    await page.locator(".rc-dock").click()
    await page.setViewportSize({width: 720, height: 800})
    await open()
    await expect(development).toHaveValue("codex")
    await expect(confirm).toBeChecked()
    const profile = (await app.request("/api/assistant/state")).profile
    expect(profile.dispatch).toEqual({...original.dispatch, development_agent: "codex", confirm: true})
    expect(profile.provider).toBe(original.provider)
    await dialog.getByRole("button", {name: "恢复默认设置"}).click()
    await expect(confirm).toBeEnabled()
    await expect(confirm).not.toBeChecked()
    await expect(development).toHaveValue("")
    expect((await app.request("/api/assistant/state")).profile.dispatch).toEqual(original.dispatch)
    expect((await app.request("/api/assistant/access")).access).toEqual(access.access)
    expect(errors).toEqual([])
  })
}
