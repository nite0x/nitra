import { test } from "node:test"
import { spawn } from "node:child_process"
import { open, readFile } from "node:fs/promises"
import path from "node:path"
import { chromium, expect } from "@playwright/test"
import { startBrowserApp } from "../fixtures/browser-app.mjs"

for (const entry of ["browser", "desktop-chrome"])
  test(entry + " run center filters, compares, opens logs and returns to the originating pane", {
    timeout: 60000,
    skip: !["darwin", "linux"].includes(process.platform),
  }, async (t) => {
    const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY))
    t.after(() => app.close())
    const session = app.sessions[0].id
    const log = await open(path.join(app.repository, "server.log"), "w")
    const child = spawn(
      process.execPath,
      [
        "-e",
        'require("node:http").createServer().listen(0,"127.0.0.1",function(){console.log("WARN port",this.address().port);console.log(JSON.stringify({advanced:396,batch_size:1000}))})',
      ],
      { cwd: app.repository, stdio: ["ignore", log.fd, "ignore"] },
    )
    t.after(async () => {
      child.kill()
      await log.close()
    })
    await expect.poll(async () => readFile(path.join(app.repository, "server.log"), "utf8")).toContain("WARN port")
    await app.request(`/api/sessions/${session}/background`, "POST", { pid: child.pid, title: "API server" })
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.NITRA_BROWSER_EXECUTABLE || undefined,
    })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" })
    if (entry === "desktop-chrome")
      await page.addInitScript({
        content:
          (await readFile(new URL("../../src-tauri/src/window-chrome.js", import.meta.url), "utf8")) + '("windows");',
      })
    const errors = []
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.goto(app.url)
    await page
      .locator('#workspaceSharedList [data-conversation-session="' + session + '"]')
      .first()
      .click()
    await page.locator(".rc-dock").click({ timeout: 8000 })
    const center = page.locator(".rc-center")
    await expect(center).toBeVisible()
    await expect(page.locator("#workspaceMainView #runsPage")).toBeVisible()
    await expect(page.locator(".window-header-leading .rc-dock")).toHaveAttribute("aria-current","page")
    await expect(center.locator(".rc-row")).toHaveCount(3)
    expect((await center.boundingBox()).width).toBeGreaterThan(900)
    await expect(center).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
    await expect(center.locator(".rc-card")).toHaveCount(3)
    await center.getByRole("button", {name:"后台服务",exact:true}).click()
    const service = page.locator(".rc-service").filter({hasText:"API server"})
    await expect(service).toContainText("localhost:")
    await expect(service.getByRole("button",{name:"取消跟踪"})).toBeVisible()
    await expect(service.getByRole("button",{name:"停止终端"})).toHaveCount(0)
    await service.getByRole("button",{name:"查看来源任务"}).click()
    await expect(page.locator(".rc-inspector .rc-lines")).toContainText("WARN port")
    await page.getByRole("button",{name:"返回列表",exact:true}).click()
    await center.getByRole("button", {name:"列表",exact:true}).click()
    for (const mode of ["执行树", "关系图", "并行对比", "列表"]) {
      await center.getByRole("button", { name: mode, exact: true }).click({ timeout: 3000 })
      if (mode === "并行对比") {
        await expect(center.locator(".rc-compare button")).toHaveCount(2)
        await expect(center.getByRole("checkbox",{checked:true})).toHaveCount(2)
        await center.getByRole("checkbox",{checked:false}).first().check()
        await expect(center.locator(".rc-compare button")).toHaveCount(3)
      }
    }
    await expect(center.locator("section").filter({ has: page.getByRole("heading", {name: /后台任务/}) }).locator(".rc-row")).toContainText("API server")
    await center.getByRole("button", { name: /后台任务 1/ }).click()
    await expect(center.locator(".rc-row")).toHaveCount(1)
    await expect(center.getByRole("button", {name: "取消跟踪"})).toBeVisible()
    await center.getByRole("button", { name: /服务 1/ }).click({ timeout: 5000 })
    await center.locator(".rc-row").click()
    await expect(center.locator(".rc-lines")).toContainText("WARN port")
    await expect(center.getByRole("progressbar")).toHaveAttribute("value", "396")
    await center.getByPlaceholder("搜索日志").fill("port")
    await expect(center.locator("mark")).toHaveText("port")
    await page.setViewportSize({ width: 680, height: 740 })
    await expect(center.getByText("打开对话", { exact: true })).toBeVisible()
    await center.getByText("打开对话", { exact: true }).click()
    await expect(center).toHaveCount(0)
    await expect(page.locator(".background-tray:visible")).toHaveCount(1)
    await app.request(`/api/sessions/${session}/chat`, "POST", {
      request_id: "rc-event",
      text: "[run-center] [request-directory]",
      allow_shared: true,
    })
    await page.locator(".rc-dock").click()
    await center.getByRole("button", { name: /待处理 1/ }).click({ timeout: 8000 })
    await center.locator(".rc-row").click()
    await expect(center.locator(".rc-inspector")).toContainText("reviewer")
    await center.getByRole("tab",{name:"概览"}).press("End")
    await expect(center.getByRole("tab",{name:/文件变更/})).toHaveAttribute("aria-selected","true")
    await expect(center.locator(".rc-file")).toContainText("README.md")
    // Simulate the visibility transitions that headless Chromium skips between tabs.
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true })
      document.dispatchEvent(new Event("visibilitychange"))
    })
    child.kill()
    await expect.poll(async () => (await app.request("/api/runs")).find(r => r.pid === child.pid)?.status).toBe("exited")
    await page.evaluate(() => {
      delete document.hidden
      document.dispatchEvent(new Event("visibilitychange"))
    })
    await center.getByRole("button",{name:"返回列表"}).click()
    await expect(center.locator(".rc-row")).toBeFocused()
    await expect(center.getByRole("button", {name: /离开期间 1/})).toBeVisible()
    await center.locator(".rc-row").click()
    await expect(center.getByRole("status")).toContainText("API server", { timeout: 8000 })
    await center.getByText("前往处理", { exact: true }).click({ timeout: 4000 })
    await expect(center).toHaveCount(0)
    await expect(page.locator('button[type="submit"]:visible').filter({hasText:/允许|Allow|Accept/}).first()).toBeVisible()
    await page.locator(".rc-dock").click()
    await center.getByRole("button", { name: /后台任务 1/ }).click()
    await expect(center.locator(".rc-row")).toContainText("已退出")
    await center.locator(".rc-row").click()
    await center.getByRole("button", { name: "取消跟踪" }).click()
    await expect(center.getByRole("button", { name: /后台任务 0/ })).toBeVisible()
    expect(errors).toEqual([])
  })
