import { test } from "node:test"
import { spawn } from "node:child_process"
import { open, readFile } from "node:fs/promises"
import path from "node:path"
import { chromium, expect } from "@playwright/test"
import { startBrowserApp } from "../fixtures/browser-app.mjs"

for (const entry of ["browser", "desktop-chrome"])
  test(entry + " run center switches between cards and canvas, filters, opens logs and returns to the originating pane", {
    timeout: 60000,
    skip: !["darwin", "linux"].includes(process.platform),
  }, async (t) => {
    const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY))
    t.after(() => app.close())
    const session = app.sessions[0].id
    // Plain Q&A is historical. Only attributed changes belong on the grid.
    for (const {id} of app.sessions.slice(0,2)) {
      const chat = `/api/sessions/${id}/chat`
      await app.request(chat, "POST", {request_id:"deliver-"+id,text:"[run-center]",allow_shared:true})
      await expect.poll(async () => (await app.request(chat)).status).toBe("completed")
    }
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
    page.setDefaultTimeout(7500)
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
    await expect(center.locator(".rc-row")).toHaveCount(2)
    expect((await center.boundingBox()).width).toBeGreaterThan(900)
    await expect(center).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
    await expect(center.locator(".rc-card")).toHaveCount(2)
    for (const name of ["列表", "执行树", "关系图", "并行对比"]) {
      await expect(center.getByRole("button", {name, exact:true})).toHaveCount(0)
    }
    await center.getByRole("button", {name:"画布",exact:true}).click()
    await expect(center.locator(".rc-map-node")).toHaveCount(2)
    await center.getByRole("button", {name:"卡片",exact:true}).click()
    await expect(center.locator(".rc-card")).toHaveCount(2)
    await center.getByRole("button", {name:"后台服务",exact:true}).click()
    const service = page.locator(".rc-service").filter({hasText:"API server"})
    await expect(service).toContainText("localhost:")
    await expect(service.getByRole("button",{name:"取消跟踪"})).toBeVisible()
    await expect(service.getByRole("button",{name:"停止终端"})).toHaveCount(0)
    await service.getByRole("button",{name:"查看日志"}).click()
    await expect(page.locator(".rc-inspector .rc-lines")).toContainText("WARN port")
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
    const card = center.locator('.rc-card[data-phase="approval"]')
    await card.getByRole("button",{name:"1 个子任务"}).click()
    await expect(center.locator(".rc-inspector")).toContainText("reviewer")
    await center.getByRole("button",{name:"关闭",exact:true}).click()
    const files = card.getByRole("button",{name:"1 个变更文件"})
    await files.press("Enter")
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
    await center.getByRole("button",{name:"关闭"}).click()
    await expect(files).toBeFocused()
    await center.getByRole("button", {name:"后台服务",exact:true}).click()
    await expect(service).toContainText("已退出")
    await service.getByRole("button", { name: "取消跟踪" }).click()
    await expect(service).toHaveCount(0)
    await page.keyboard.press("Escape")
    await card.getByRole("button",{name:"打开对话",exact:true}).click()
    await expect(center).toHaveCount(0)
    await expect(page.locator('button[type="submit"]:visible').filter({hasText:/允许|Allow|Accept/}).first()).toBeVisible()
    expect(errors).toEqual([])
  })
