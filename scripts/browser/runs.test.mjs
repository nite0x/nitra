// Browser regression suite: runs.test.mjs, run-preview.test.mjs, run-navigation.test.mjs, run-display.test.mjs, run-board.test.mjs
import {startBrowserApp} from "../fixtures/browser-app.mjs";
import {trackRunResources} from "../fixtures/run-board-resources.mjs";
import {chromium, expect} from "@playwright/test";
import {spawn} from "node:child_process";
import {open, readFile, writeFile} from "node:fs/promises";
import path from "node:path";
import {test} from "node:test";

for (const entry of ["browser", "desktop-chrome"]) test(entry + " shows shell edits without pre-existing changes", async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY))
  t.after(() => app.close())
  await writeFile(path.join(app.repository, "user.txt"), "unsent")
  await writeFile(path.join(app.repository, "README.md"), "user draft\nold line\n")
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(() => browser.close())
  const page = await browser.newPage({viewport:{width:1440,height:900},locale:"zh-CN"})
  page.setDefaultTimeout(8000)
  if (entry === "desktop-chrome") {
    const chrome = await readFile(new URL("../../src-tauri/src/window-chrome.js",import.meta.url),"utf8")
    await page.addInitScript({content:chrome+'("macos");'})
  }
  await app.openWithProjectExpanded(page)
  const openSession = id => page.locator('#workspaceSharedList [data-conversation-session="'+id+'"]').first().click()
  await openSession(app.sessions[0].id)
  const pane = page.locator(".workspace-page:visible")
  await pane.locator("textarea.aui-composer-input").fill("[run-center] [shell-only]")
  await pane.locator(".aui-composer-send").click()
  const summary = pane.locator(".chat-change-summary")
  await expect(summary.locator(".chat-change-title")).toContainText("已编辑 1 个文件")
  await expect(summary).toHaveCSS("border-radius", "8px")
  await expect(pane.locator(".aui-user-message-content").last()).toHaveCSS("border-radius", "8px")
  await expect(pane.locator('[data-slot="aui_composer-shell"]')).toHaveCSS("border-radius", "12px")
  const verifyPatch = async () => {
    await expect(summary.locator(".chat-change-title .chat-change-added")).toHaveText("+2")
    await expect(summary.locator(".chat-change-title .chat-change-deleted")).toHaveText("-1")
    const toggle = summary.locator(".chat-change-toggle")
    await expect(toggle).toHaveAttribute("aria-expanded","false")
    await expect(summary.locator(".chat-change-path")).toBeHidden()
    await toggle.click()
    await expect(summary.locator(".chat-change-path")).toBeVisible()
    if (process.env.NITRA_TEST_ARTIFACT_DIR) await summary.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR, entry+"-"+page.viewportSize().width+".png")})
    await expect(summary.locator(".chat-change-preview")).toHaveCount(0)
    await expect(summary.locator(".chat-change-path")).toHaveText(["README.md"])
    await summary.locator(".chat-change-view").click()
    const patch = summary.locator(".chat-change-preview pre")
    await expect(patch.locator(".chat-diff-added")).toHaveText(["+new line","+extra line"])
    await expect(patch.locator(".chat-diff-deleted")).toHaveText(["-old line"])
    await expect(patch).not.toContainText("user draft")
    await expect(patch).not.toContainText("Browser regression fixture")
  }
  await verifyPatch()
  await writeFile(path.join(app.repository, "README.md"), "later edit\n")
  await pane.locator("textarea.aui-composer-input").fill("Follow up")
  await pane.locator(".aui-composer-send").click()
  await expect(pane.locator(".aui-user-message-content").last()).toContainText("Follow up")
  await expect.poll(async () => (await app.request("/api/sessions/"+app.sessions[0].id+"/chat")).status).toBe("completed")
  await expect(summary.locator(".chat-change-title")).toContainText("已编辑 1 个文件")
  await openSession(app.sessions[1].id)
  await page.setViewportSize({width:960,height:720})
  await page.reload()
  await openSession(app.sessions[0].id)
  await expect(summary.locator(".chat-change-title")).toContainText("已编辑 1 个文件")
  await verifyPatch()
})

for (const entry of ["browser", "desktop-chrome"])
  test(entry + " run center filters cards, opens logs and returns to the originating pane", {
    timeout: 60000,
    skip: !["darwin", "linux"].includes(process.platform),
  }, async (t) => {
    const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY))
    t.after(() => app.close())
    const session = app.sessions[0].id
    // New turns must reappear even after dismissing the seed receipts.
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
    await app.openWithProjectExpanded(page)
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
    await expect(center.locator(".rc-card").first()).toHaveCSS("border-radius", "8px")
    await expect(center.locator(".rc-start")).toHaveCSS("border-radius", "6px")
    await expect(center.locator(".rc-search input")).toHaveCSS("border-radius", "6px")
    for (const name of ["列表", "执行树", "关系图", "并行对比"]) {
      await expect(center.getByRole("button", {name, exact:true})).toHaveCount(0)
    }
    await expect(center.getByRole("button", {name:"画布",exact:true})).toHaveCount(0)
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
    await center.locator(".rc-statuses").getByRole("button", { name: /待处理 1/ }).click({ timeout: 8000 })
    const card = center.locator('.rc-card[data-phase="approval"]')
    await card.locator(".rc-tree-toggle").click()
    await expect(card).toContainText("reviewer")
    await card.locator(".rc-tree-toggle").click()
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

for (const entry of ["browser","desktop-chrome"]) test(entry+" Run center hover shares cards without taking composer focus", {timeout:60000}, async t => {
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY)
  t.after(() => app.close())
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(() => browser.close())
  const page = await browser.newPage({locale:"zh-CN",viewport:{width:1440,height:900},
    colorScheme:entry==="browser"?"light":"dark"})
  page.setDefaultTimeout(6000)
  if (entry==="desktop-chrome") {
    await page.addInitScript({content:(await readFile(new URL("../../src-tauri/src/window-chrome.js",import.meta.url),"utf8"))+'("windows");'})
  }
  const resources = await trackRunResources(page)
  const errors = []
  page.on("pageerror",error => errors.push(String(error)))
  const session = app.sessions[0].id
  await app.openWithProjectExpanded(page)
  await page.locator('#workspaceSharedList [data-conversation-session="'+session+'"]').first().click()
  const composer = page.locator(".aui-composer-input:visible")
  await composer.fill("Keep this draft")
  const dock = page.locator(".rc-dock")
  const panel = page.locator(".rc-preview")
  const away = () => page.mouse.move(940,430)
  await dock.hover()
  await away()
  await page.waitForTimeout(400)
  await expect(panel).toHaveCount(0)
  const baseline = await resources()
  for (let i=0;i<2;i++) {
    await dock.hover()
    await expect(panel).toContainText("暂无运行中的任务")
    await expect(composer).toBeFocused()
    await panel.hover()
    await page.waitForTimeout(350)
    await expect(panel).toBeVisible()
    await away()
    await expect(panel).toHaveCount(0)
    await expect.poll(resources).toEqual(baseline)
  }
  await app.request("/api/sessions/"+app.sessions[1].id+"/chat","POST",{request_id:"needs-access",text:"[run-center] [request-directory]",allow_shared:true})
  const stops = []
  page.on("request", req => { if (req.url().endsWith("/chat/stop")) stops.push(req.url()) })
  const selectSession = id => page.locator('#workspaceSharedList [data-conversation-session="'+id+'"]').first().click()
  await selectSession(app.sessions[1].id)
  await expect(page.locator(".workspace-page:visible").getByRole("button",{name:"停止",exact:true})).toBeVisible()
  await composer.fill("Draft during approval")
  await dock.hover()
  await expect(panel.locator('[data-phase="approval"]')).toBeVisible()
  await expect(composer).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(panel).toHaveCount(0)
  await expect(composer).toBeFocused()
  await expect(composer).toHaveValue("Draft during approval")
  expect(stops).toEqual([])
  await selectSession(session)
  await expect(composer).toHaveValue("Keep this draft")
  await composer.focus()
  await dock.hover()
  const card = panel.locator(".rc-card")
  await expect(card).toHaveCount(1)
  await expect(card).toHaveCSS("height","123px")
  await expect(composer).toBeFocused()
  await card.hover()
  await card.getByRole("button",{name:"更多操作"}).click()
  await page.locator(".rc-card-menu").hover()
  await page.waitForTimeout(350)
  await expect(panel).toBeVisible()
  await page.keyboard.press("Escape")
  await card.getByRole("button",{name:"授权选项"}).click()
  await expect(card.locator("pre")).toContainText("Read the shared design notes")
  await card.getByRole("button",{name:"拒绝"}).click()
  await expect(card).toHaveAttribute("data-phase","ended")
  await expect(composer).toHaveValue("Keep this draft")
  await page.keyboard.press("Escape")
  await expect(panel).toHaveCount(0)
  await dock.hover()
  await expect(card).toBeVisible()
  const reader = page.locator(".workspace-page:visible")
  const target = await reader.boundingBox()
  await card.locator(".rc-row").hover()
  await page.mouse.down()
  await page.mouse.move(target.x+target.width-12,target.y+target.height/2,{steps:18})
  await expect(page.locator(".pane-layout-drop-preview")).toHaveAttribute("data-zone","right")
  await page.mouse.up()
  await expect(reader).toHaveCount(2)
  await expect(panel).toHaveCount(0)
  await dock.hover()
  await card.locator(".rc-row").click()
  await expect(panel).toHaveCount(0)
  await expect(reader).toHaveCount(2)
  await expect(page.locator(".rc-center")).toHaveCount(0)
  await dock.click()
  await expect(page.locator(".rc-center")).toBeVisible()
  await away()
  await dock.hover()
  await page.waitForTimeout(450)
  await expect(panel).toHaveCount(0)
  expect(errors).toEqual([])
})

test("Preview prioritizes attention, scrolls and follows all rail modes", {timeout:45000}, async t => {
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY)
  t.after(() => app.close())
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(() => browser.close())
  const page = await browser.newPage({locale:"zh-CN",viewport:{width:1440,height:900},reducedMotion:"reduce"})
  page.setDefaultTimeout(5000)
  const resources = await trackRunResources(page)
  const rows = [
    {status:"completed",review:"pending"}, {status:"failed"}, {request_kind:"approval",status:"waiting"},
    {request_kind:"question",status:"waiting"}, {status:"completed",review:"accepted"},
    {kind:"process"}, {kind:"terminal",status:"exited"}, {historical:true}, {superseded:true},
    ...Array.from({length:6},()=>({})),
  ].map((item,i)=>({kind:"agent",session:app.sessions[i%2].id,id:String(i),started:Math.floor(Date.now()/1000)-100+i,title:"Run "+i,
    project:"Project "+i%2,status:"running",...item}))
  await page.route(/\/api\/runs(\?|$)/,route => route.fulfill({json:rows}))
  await page.goto(app.url)
  const dock = page.locator(".rc-dock")
  const panel = page.locator(".rc-preview-body")
  const outside = async () => {
    await page.mouse.click(700,500)
    await expect(panel).toHaveCount(0)
    await expect.poll(resources).toEqual({clocks:0,streams:0})
  }
  const check = async right => {
    await dock.hover()
    await expect(panel).toBeVisible()
    await expect(panel.locator(".rc-card")).toHaveCount(10)
    expect(await panel.locator(".rc-card").evaluateAll(nodes=>nodes.map(n=>n.dataset.phase))).toEqual(
      ["approval","question","failed","review",...Array(6).fill("running")])
    const box = await panel.boundingBox()
    const anchor = await dock.boundingBox()
    expect(await panel.evaluate(el=>getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)")
    expect(box.width).toBe(360)
    expect(box.height).toBeLessThanOrEqual(630)
    expect(right ? box.x+box.width <= anchor.x : box.x >= anchor.x+anchor.width).toBe(true)
    await expect.poll(resources).toEqual({clocks:1,streams:1})
    await page.mouse.move(right ? anchor.x-3 : anchor.x+anchor.width+3,anchor.y+anchor.height/2)
    await page.waitForTimeout(350)
    await expect(panel).toBeVisible()
    await panel.locator(".rc-card").last().scrollIntoViewIfNeeded()
    await expect(panel.locator("header")).toBeInViewport()
    expect(await panel.locator(".rc-preview-list").evaluate(node=>node.scrollTop)).toBeGreaterThan(0)
    if (process.env.NITRA_PREVIEW_SCREENSHOT) await panel.screenshot({path:process.env.NITRA_PREVIEW_SCREENSHOT+(await page.locator("body").getAttribute("data-sidebar-mode"))+(right?"right":"left")+".png"})
    await outside()
  }
  await page.evaluate(()=>window.NitraTheme.apply("light"))
  await check(false)
  await page.getByRole("button",{name:"切换为悬浮工具栏",exact:true}).click()
  await expect(page.locator("body")).toHaveAttribute("data-sidebar-mode","floating")
  await expect(page.locator(".floating-toolbar .rc-dock")).toBeInViewport()
  await page.mouse.move(700,500)
  await check(false)
  const handle = page.locator(".floating-toolbar-drag")
  const box = await handle.boundingBox()
  await page.mouse.move(box.x+20,box.y+3)
  await page.mouse.down()
  await page.mouse.move(1430,730,{steps:8})
  await page.mouse.up()
  await expect.poll(async ()=>(await dock.boundingBox()).x).toBeGreaterThan(1350)
  await page.evaluate(()=>window.NitraTheme.apply("dark"))
  await check(true)
  await handle.dblclick()
  await expect(page.locator("body")).toHaveAttribute("data-sidebar-mode","compact")
  await check(false)
  rows.splice(0,rows.length,{...rows.at(-1),files:[{path:"preview.txt",additions:1,deletions:0}]})
  await page.setViewportSize({width:390,height:660})
  await dock.hover()
  await expect(panel.locator(".rc-card")).toHaveCount(1)
  await expect(panel.locator(".rc-card")).toHaveAttribute("data-phase","running")
  await expect(panel).toBeInViewport({ratio:1})
  await panel.getByRole("button",{name:"1 个变更文件"}).click()
  await expect(panel).toHaveCount(0)
  await expect(page.locator('.rc-inspector[data-panel="files"]')).toContainText("preview.txt")
  await expect(page.locator(".rc-center .rc-board")).toHaveAttribute("data-size","large")
})

for (const entry of ["browser","desktop-chrome"]) {
  test(entry + " opens the selected turn in one retained reader and keeps newer drafts intact", {timeout:65000}, async t => {
    const app = await startBrowserApp(process.env.NITRA_TEST_BINARY)
    t.after(() => app.close())
    const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
    t.after(() => browser.close())
    const page = await browser.newPage({locale:"zh-CN",viewport:{width:1440,height:900}})
    page.setDefaultTimeout(6500)
    if (entry === "desktop-chrome") {
      await page.addInitScript({content:(await readFile(new URL("../../src-tauri/src/window-chrome.js",import.meta.url),"utf8"))+'("windows");'})
    }
    const errors = []
    page.on("pageerror",error => errors.push(String(error)))
    const session = app.sessions[0].id
    const path = "/api/sessions/"+session+"/chat"
    const runs = () => app.request("/api/runs?desk=1&history=1&cards=1")
    await expect.poll(async () => (await runs()).filter(r=>r.kind==="agent" && r.historical).length).toBe(2)
    const send = async (id,text) => {
      await app.request(path,"POST",{request_id:id,text,review_policy:"manual",allow_shared:true})
      await expect.poll(async () => (await app.request(path)).status).toBe("completed")
      return (await app.request(path)).turn_id
    }
    const first = await send("execution-first","[run-center] [run-blocks] [build-step]")
    expect(first).not.toBe("execution-first")
    await app.openWithProjectExpanded(page)
    await page.locator('#workspaceSharedList [data-conversation-session="'+session+'"]').first().click()
    const composer = page.locator(".aui-composer-input:visible")
    const processDetails = page.locator(".chat-process").filter({hasText:"I found one changed file."})
    await expect(processDetails).toHaveCount(1)
    const interim = processDetails.getByText("I found one changed file.",{exact:true})
    await expect(interim).toBeHidden()
    const reply = processDetails.locator("..")
    await expect(reply.getByText("Reviewed the selected directory.",{exact:true})).toBeVisible()
    const footer = page.locator('[data-slot="aui_assistant-message-footer"]').filter({has:page.locator("[data-turn-summary]")})
    await expect(footer.locator(".aui-assistant-action-bar-root")).toBeVisible()
    await processDetails.locator("summary").click()
    await expect(interim).toBeVisible()
    const commands = processDetails.locator("[data-execution-block]").first()
    await expect(commands.locator(".chat-execution-label")).toHaveText("准备桌面构建")
    await commands.locator('[data-slot="tool-group-trigger"]').click()
    const buildStep = commands.locator('[data-slot="tool-fallback-trigger"]').filter({hasText:"准备桌面构建"})
    for (const width of [1440, 780]) {
      await page.setViewportSize({width,height:900})
      await expect(buildStep).toBeVisible()
      await expect(commands.locator(".chat-execution-failures")).toHaveText("1 步失败")
      if (process.env.NITRA_TEST_ARTIFACT_DIR) await commands.screenshot({path:`${process.env.NITRA_TEST_ARTIFACT_DIR}/${entry}-commands-${width}.png`})
    }
    await page.setViewportSize({width:1440,height:900})
    await commands.locator('[data-slot="tool-group-trigger"]').click()
    await processDetails.locator("summary").press("Enter")
    await expect(interim).toBeHidden()
    await composer.fill("Keep this draft")
    await page.locator(".rc-dock").click()
    const board = page.locator(".rc-center")
    const button = name => page.getByRole("button",{name,exact:true})
    await board.locator("#rc-search").fill("First")
    await button("验收").click()
    await expect(page.locator('[data-slot="conversation-panel"]:visible')).toHaveCount(1)
    await expect(page.locator(".rc-inspector")).toHaveCount(0)
    const summary = page.locator('[data-turn-summary][data-turn-id="'+first+'"]')
    await expect(summary).toHaveCount(1)
    await expect(summary.locator("[data-summary-toggle]")).toHaveAttribute("aria-expanded","true")
    await expect(page.locator('[data-execution-block][data-turn-id="'+first+'"]')).toHaveCount(2)
    await expect(button("确认通过")).toBeVisible()
    await expect(summary.locator(".chat-turn-jumps")).toHaveCount(0)
    await processDetails.locator("summary").click()
    await processDetails.locator('[data-slot="tool-group-trigger"]').last().click()
    await expect(interim).toBeVisible()
    await expect(processDetails.locator('[data-slot="tool-group-trigger"]').last()).toHaveAttribute("aria-expanded","true")
    await expect(board).toBeVisible()
    await button("继续修改").click()
    await expect(composer).toBeFocused()
    await expect(composer).toHaveValue("Keep this draft")
    expect((await runs()).find(r=>r.id==="execution-first").review).toBe("pending")
    await composer.fill("[run-center] second")
    await composer.press("Enter")
    await expect.poll(async () => (await app.request(path)).turn_id).not.toBe(first)
    await expect(summary.locator(".rc-review-bar")).toHaveCount(0)
    await expect.poll(async () => (await app.request(path)).status).toBe("completed")
    const second = (await app.request(path)).turn_id
    const summaries = page.locator('[data-turn-summary]:not([data-run-id="browser-0"])')
    await expect(summaries).toHaveCount(2)
    expect(await summaries.evaluateAll(nodes=>nodes.map(n=>n.dataset.turnId))).toEqual([first,second])
    await composer.fill("Unsent next turn")
    await expect(board.locator("#rc-search")).toHaveValue("First")
    await button("运行历史").click()
    await page.locator('.rc-history-entry[data-run-id="execution-first"] button[title="查看执行详情"]').click()
    await expect(summary).toHaveCount(1)
    await expect(summary).toBeInViewport()
    await expect(summary.locator(".rc-review-bar")).toHaveCount(0)
    await expect(composer).toHaveValue("Unsent next turn")
    await expect(page.locator('[data-slot="conversation-panel"]:visible')).toHaveCount(1)
    await page.setViewportSize({width:580,height:740})
    await expect(page.locator(".aui-composer-input:visible")).toHaveValue("Unsent next turn")
    await expect.poll(async () => {
      const toolbar = await page.locator(".floating-toolbar").boundingBox()
      const reader = await page.locator(".aui-thread-viewport-footer:visible").boundingBox()
      return !!toolbar && !!reader && reader.x >= toolbar.x + toolbar.width
    }).toBe(true)
    await page.locator(".rc-dock").click()
    await expect(board.locator("#rc-search")).toHaveValue("First")
    await page.setViewportSize({width:1440,height:900})
    await expect(board.locator("#rc-search")).toHaveValue("First")
    expect(errors).toEqual([])
  })
}

test("a notification, a card and a second reader resolve one receipt across windows", {timeout:55000}, async t => {
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY)
  t.after(() => app.close())
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(() => browser.close())
  const context = await browser.newContext({locale:"zh-CN",viewport:{width:1440,height:900},reducedMotion:"reduce"})
  const [left,right] = await Promise.all([context.newPage(),context.newPage()])
  const session = app.sessions[0].id
  const path = "/api/sessions/"+session+"/chat"
  const runs = () => app.request("/api/runs?desk=1&history=1&cards=1")
  const errors = []
  const posts = []
  const button = (page,name) => page.getByRole("button",{name,exact:true})
  for (const page of [left,right]) {
    page.setDefaultTimeout(7000)
    page.on("pageerror",error => errors.push(String(error)))
    page.on("request",req => { if (req.url().endsWith("/api/runs/review")) posts.push(req.postDataJSON()) })
    await page.goto(app.url)
    await expect(page.locator(".rc-dock")).toHaveAccessibleName(/0 个运行中/)
  }
  await app.request(path,"POST",{text:"[run-center] [run-blocks]",request_id:"cross-window",review_policy:"manual",allow_shared:true})
  await expect.poll(async () => (await runs()).find(row=>row.id==="cross-window")?.review).toBe("pending")
  const turn = (await app.request(path)).turn_id
  await left.evaluate(()=>window.dispatchEvent(new Event("online")))
  await left.locator(".rc-toast button").click()
  const summaries = page => page.locator('[data-turn-summary][data-turn-id="'+turn+'"]')
  await expect(summaries(left)).toHaveCount(1)
  await expect(summaries(left)).toBeInViewport()
  await summaries(left).locator("[data-summary-toggle]").click()
  await expect(button(left,"确认通过")).toBeVisible()
  await right.locator(".rc-dock").click()
  await right.locator(".rc-card-result").getByRole("button",{name:"验收",exact:true}).click()
  await expect(summaries(right)).toBeInViewport()
  await expect(button(right,"确认通过")).toBeVisible()
  expect(posts).toHaveLength(0)
  let resume
  const gate = new Promise(resolve => {resume=resolve})
  await left.route("**/api/runs/review",async route=>{await gate;await route.continue()},{times:1})
  try {
    await button(left,"确认通过").dblclick()
    await expect.poll(()=>posts.length).toBe(1)
    await left.locator(".rc-card-result").getByRole("button",{name:"验收",exact:true}).click()
    await expect(summaries(left).locator(".rc-review-bar button").last()).toBeDisabled()
    expect(posts).toHaveLength(1)
  } finally { resume() }
  await expect.poll(async () => (await runs()).find(row=>row.id==="cross-window")?.review).toBe("accepted")
  await expect(button(right,"确认通过")).toHaveCount(0)
  await expect(summaries(right)).toContainText("已验收")
  expect(posts).toEqual([{session,id:"cross-window",kind:"agent",turn_id:turn}])
  expect(errors).toEqual([])
})

test("narrow navigation retains filters, unavailable turns do not select the latest reply", {timeout:45000}, async t => {
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY)
  t.after(() => app.close())
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(() => browser.close())
  const page = await browser.newPage({locale:"zh-CN",viewport:{width:580,height:740}})
  page.setDefaultTimeout(6500)
  const path = "/api/sessions/"+app.sessions[0].id+"/chat"
  await app.request(path,"POST",{text:"[run-center]",request_id:"narrow",allow_shared:true})
  await expect.poll(async ()=>(await app.request(path)).status).toBe("completed")
  const turn=(await app.request(path)).turn_id
  await page.goto(app.url)
  await page.locator(".rc-dock").click()
  const search=page.locator("#rc-search")
  await search.fill("First")
  await page.locator(".rc-row").press("Enter")
  await expect(page.locator(".rc-center")).toHaveCount(0)
  await expect(page.locator('[data-turn-summary][data-turn-id="'+turn+'"]')).toBeInViewport()
  await page.locator(".rc-dock").click()
  await expect(search).toHaveValue("First")
  await expect(page.locator('.rc-row[aria-pressed="true"]')).toHaveCount(1)
  await page.route(/\/api\/runs\?/,async route => {
    const response=await route.fetch()
    const rows=await response.json()
    for(const row of rows.rows || rows) if(row.id==="narrow") row.turn_id="lost-turn"
    await route.fulfill({response,json:rows})
  })
  const updated = page.waitForResponse(r=>r.url().includes("/api/runs?") && r.url().includes("cards=1"))
  await page.evaluate(()=>window.dispatchEvent(new Event("online")))
  await updated
  await page.locator(".rc-row").press("Enter")
  await expect(page.getByText("未找到该轮记录",{exact:true})).toBeVisible()
  await expect(page.locator(".rc-review-bar")).toHaveCount(0)
  await expect(page.locator('[data-slot="conversation-panel"]:visible')).toHaveCount(1)
  await page.getByRole("button",{name:"返回运行中心"}).click()
  await expect(search).toHaveValue("First")
})

test("step details are opt-in, bounded and safe to copy while a live reader shares the board clock", {timeout:52000}, async t => {
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY)
  t.after(() => app.close())
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(() => browser.close())
  const page = await browser.newPage({locale:"zh-CN",viewport:{width:1512,height:900},reducedMotion:"reduce"})
  const resources = await trackRunResources(page)
  await page.addInitScript(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{window.lastCopy=text}}}))
  page.setDefaultTimeout(7500)
  const path = "/api/sessions/"+app.sessions[0].id+"/chat"
  await app.request(path,"POST",{text:"[run-center] [run-blocks] [long-output] [run-stream]",request_id:"safe-reader",allow_shared:true})
  await expect.poll(async ()=>(await app.request(path)).entries.length).toBeGreaterThan(4)
  await page.goto(app.url)
  await page.locator(".rc-dock").click()
  const row=page.locator(".rc-row")
  await expect(row).toHaveCount(1)
  await expect.poll(async ()=>(await resources()).clocks).toBe(1)
  await row.press("Enter")
  const blocks = page.locator("[data-execution-block]")
  await expect(blocks).toHaveCount(2)
  await expect(blocks.last()).toHaveAttribute("data-execution-state","running")
  const header = blocks.first().locator('[data-slot="tool-group-trigger"]')
  await expect(header).toHaveAttribute("aria-expanded","false")
  await header.press("Space")
  const step=blocks.first().locator('[data-slot="tool-fallback-trigger"]').filter({hasText:"查看变更统计"})
  await expect(step).toHaveAttribute("aria-expanded","false")
  await expect(page.getByText("sample line 1",{exact:false})).toHaveCount(0)
  await step.press("Enter")
  const output=blocks.first().getByRole("region",{name:"操作输出"})
  await expect(output).toBeVisible()
  expect((await output.innerText()).split("\n")).toHaveLength(20)
  await blocks.first().getByRole("button",{name:"查看完整输出"}).click()
  await expect(output).toContainText("sample line 34")
  await output.locator("..").getByRole("button").click()
  await expect.poll(()=>page.evaluate(()=>window.lastCopy)).toContain("sample line 34")
  const raw=await Promise.all([app.request(path),app.request("/api/runs?desk=1&cards=1"),app.request("/api/runs?desk=1&agent="+app.sessions[0].id+"&run=safe-reader")])
  expect(JSON.stringify(raw)).not.toContain("DEMO_SECRET")
  expect(await page.evaluate(()=>document.body.innerHTML+" "+window.lastCopy)).not.toContain("DEMO_SECRET")
  await expect.poll(resources).toEqual({clocks:1,streams:1})
  await page.setViewportSize({width:1512,height:560})
  const viewport = page.locator('[data-slot="aui_thread-viewport"]:visible')
  await expect.poll(()=>viewport.evaluate(node=>node.scrollHeight-node.clientHeight)).toBeGreaterThan(100)
  await viewport.evaluate(node=>{node.scrollTop=0;node.dispatchEvent(new Event("scroll"))})
  const revision=(await app.request(path)).revision
  await expect.poll(async ()=>(await app.request(path)).revision).toBeGreaterThan(revision+1)
  const unread=page.locator(".chat-unread-hint")
  await expect(unread).toBeVisible()
  expect(await viewport.evaluate(node=>node.scrollTop)).toBe(0)
  await page.locator(".aui-thread-scroll-to-bottom").click()
  await expect(unread).toBeHidden()
  await expect.poll(()=>viewport.evaluate(node=>node.scrollHeight-node.clientHeight-node.scrollTop)).toBeLessThan(2)
  await app.release()
  await expect.poll(async ()=>(await app.request(path)).status).toBe("completed")
  await expect(blocks.last()).toHaveAttribute("data-execution-state","settled")
  await expect(header).toHaveAttribute("aria-expanded","true")
  await expect(page.locator('[data-turn-summary][data-run-id="safe-reader"]')).toHaveCount(1)
  await expect.poll(resources).toEqual({clocks:0,streams:1})
})

const started = Math.floor(Date.now()/1000)-300
const run = (_,i) => ({
  kind:"agent", session:"s"+i, id:"id"+i, cwd:"/isolated", provider:i%2 ? "codex" : "pi",
  status:i===1 ? "failed" : "running", started:started-i, commands:0, failures:Number(i===1),
  title:"Item "+i+(i===9 ? "Long".repeat(40) : ""), project:i%2 ? "Docs" : "Core",
  branch:i===2 ? "" : "test", can_stop:i!==1, revision:1,
})

async function workspace(t, data) {
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY)
  t.after(() => app.close())
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(() => browser.close())
  const page = await browser.newPage({viewport:{width:1856,height:950},locale:"zh-CN"})
  page.setDefaultTimeout(8000)
  const errors = []
  page.on("pageerror", error => errors.push(String(error)))
  t.after(() => expect(errors).toEqual([]))
  await page.route(/\/api\/runs(?:\?|$)/, route => route.fulfill({json:data}))
  const cards = page.locator(".rc-card")
  const rows = cards.locator(".rc-row")
  const order = () => rows.evaluateAll(items => items.map(el => JSON.parse(el.dataset.key).at(-1)))
  const click = name => page.getByRole("button",{name,exact:true}).click()
  async function drag(i,j,cancel=false) {
    const a = await rows.nth(i).boundingBox()
    const b = await cards.nth(j).boundingBox()
    await page.mouse.move(a.x+40,a.y+14)
    await page.mouse.down()
    await page.mouse.move(b.x+b.width/2,b.y+b.height/2,{steps:8})
    if (cancel) await page.keyboard.press("Escape")
    await page.mouse.up()
    await expect(page.locator(".rc-grid[data-reordering]")).toHaveCount(0)
  }
  const open = async () => {
    if (!await page.locator(".rc-center").isVisible()) await page.locator(".rc-dock").click()
    await expect(cards).toHaveCount(data.length)
  }
  return {page,cards,rows,order,click,drag,open,url:app.url}
}

test("Run cards keep controls stationary, respect the floating toolbar and persist filtered moves", {timeout:60000}, async t => {
  const data = Array.from({length:10},run)
  const {page,cards,rows,order,click,drag,open,url} = await workspace(t,data)
  await page.addInitScript(() => localStorage.setItem("run-center.v1", JSON.stringify({layout:{size:"auto",group:"none"}})))
  await page.goto(url)
  await open()
  const original = await order()
  await expect.poll(() => page.locator(".rc-grid").evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length)).toBe(5)
  await expect(cards.nth(1).locator(".rc-card-top")).not.toContainText("失败")
  await expect(cards.nth(2).locator(".rc-card-context svg")).toHaveCount(0)
  const long = cards.last().locator(".rc-card-title")
  await expect(long).toHaveAttribute("title",data[9].title)
  expect(await long.evaluate(el => el.scrollWidth>el.clientWidth)).toBe(true)
  const card = cards.nth(2)
  const box = await card.boundingBox()
  await card.hover()
  await expect(card.locator(".rc-card-time")).toHaveCSS("opacity","0")
  expect(await card.boundingBox()).toEqual(box)
  const more = card.getByLabel("更多操作")
  await more.click()
  await expect(page.locator(".rc-card-menu")).toContainText("停止本轮")
  await page.keyboard.press("Escape")
  await expect(more).toBeFocused()
  await card.getByLabel("固定到顶部").click()
  await expect.poll(order).toEqual(["id2","id0","id1",...original.slice(3)])
  await drag(1,0)
  expect((await order())[0]).toBe("id2")
  await cards.first().hover()
  await click("取消固定")
  await expect.poll(order).toEqual(original)
  await drag(0,3,true)
  expect(await order()).toEqual(original)
  await page.keyboard.press("j")
  await expect(cards.nth(1)).toHaveAttribute("data-expanded","true")
  await page.keyboard.press("Escape")
  await expect(rows.nth(1)).toBeFocused()
  const group = async value => {
    await click("显示选项")
    await page.getByLabel("分组方式").selectOption(value)
    await click("完成")
  }
  await group("project")
  const grouped = await order()
  await drag(0,5)
  expect(await order()).toEqual(grouped)
  const fold = page.locator(".rc-batch h3 button").first()
  await fold.click()
  await expect(cards).toHaveCount(5)
  await fold.click()
  await group("none")
  const search = page.locator("#rc-search")
  await search.fill("Core")
  await expect(cards).toHaveCount(5)
  await drag(0,2)
  await search.fill("")
  const result = ["id2","id1","id4","id3","id0",...original.slice(5)]
  await expect.poll(order).toEqual(result)
  await page.reload()
  await open()
  await expect.poll(order).toEqual(result)
  await expect(page.locator(".rc-batch h3")).toHaveCount(0)
  await expect(page.locator(".rc-inspector")).toHaveCount(0)
  const toolbar = page.locator(".floating-toolbar")
  for (const width of [420,1440,320]) {
    await page.setViewportSize({width,height:900})
    if (width === 1440) {
      await expect(toolbar).toHaveCount(0)
      continue
    }
    await expect(toolbar).toBeVisible()
    await expect.poll(async () => {
      const rail = await toolbar.boundingBox()
      return (await cards.first().boundingBox()).x >= rail.x+rail.width
    }).toBe(true)
    await expect.poll(() => page.locator(".rc-statuses").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
})

test("Run center shares one live feed and clock and retains selection during updates at scale", {timeout:90000}, async t => {
  const data = []
  const {page,rows,cards,open,click,order,drag,url} = await workspace(t,data)
  await page.addInitScript(() => localStorage.setItem("run-center.v1",JSON.stringify({layout:{group:"none"}})))
  const resources = await trackRunResources(page)
  const refresh = () => page.evaluate(() => window.dispatchEvent(new Event("online")))
  await page.goto(url)
  await open()
  await expect(page.locator(".rc-empty")).toContainText("暂无运行记录")
  await expect.poll(async () => (await resources()).streams).toBe(1)
  const base = (await resources()).clocks
  for (const count of [1,10,50,200]) {
    const begin = Date.now()
    while (data.length < count) data.push(run(null,data.length))
    await refresh()
    await expect(cards).toHaveCount(count)
    await expect.poll(resources).toEqual({clocks:base+1,streams:1})
    t.diagnostic(count+" runs visible in "+(Date.now()-begin)+"ms including polling")
    if (count===10) await drag(2,4)
  }
  const initial = await order()
  expect(initial.slice(0,5)).toEqual(["id0","id1","id3","id4","id2"])
  await drag(0,3)
  const moved = await order()
  expect(moved[3]).toBe("id0")
  const focused = rows.nth(115)
  await focused.focus()
  const element = await focused.elementHandle()
  const scroll = () => page.locator(".rc-scroll").evaluate(el => el.scrollTop)
  const top = await scroll()
  expect(top).toBeGreaterThan(0)
  for (let revision=2; revision<=5; revision++) {
    Object.assign(data[5],{steps:[{id:"active",kind:"tool",status:"running",label:"Stream "+revision}],revision})
    await refresh()
    await expect(cards.nth(5)).toContainText("Stream "+revision)
    expect(await element.evaluate(el => el.isConnected && document.activeElement===el)).toBe(true)
    expect(await scroll()).toBe(top)
  }
  expect(await order()).toEqual(moved)
  const key = await cards.nth(4).locator(".rc-row").getAttribute("data-key")
  await cards.nth(4).locator(".rc-row").click()
  await expect(page.locator(".rc-inspector")).toHaveCount(0)
  // This load test provides only a list response. There is no backing
  // conversation, so the reader must not silently open the newest message.
  await expect(page.locator(".workspace-page:visible")).toHaveCount(1)
  await expect(page.locator(".rc-center")).toBeVisible()
  await page.locator(".rc-dock").click()
  await expect(page.locator("#runsPage .rc-center")).toBeVisible()
  await page.evaluate(() => {
    Object.defineProperty(document,"hidden",{value:true,configurable:true})
    document.dispatchEvent(new Event("visibilitychange"))
  })
  await expect.poll(resources).toEqual({clocks:base,streams:0})
  await page.evaluate(() => {
    delete document.hidden
    document.dispatchEvent(new Event("visibilitychange"))
  })
  await expect.poll(resources).toEqual({clocks:base+1,streams:1})
  await click("新任务")
  await expect(page.locator(".rc-center")).toHaveCount(0)
  await expect(page.locator(".workspace-page:visible .chat-panel-title")).toHaveText("新建对话")
  await expect.poll(async () => (await resources()).streams).toBe(0)
  await open()
  await expect.poll(resources).toEqual({clocks:base+1,streams:1})
  await expect(page.locator('.rc-row[aria-pressed="true"]')).toHaveAttribute("data-key",key)
  const selected = cards.filter({has:page.locator('.rc-row[aria-pressed="true"]')})
  await selected.scrollIntoViewIfNeeded()
  await expect(selected).toHaveCSS("content-visibility","visible")
  await expect(selected.locator(".rc-card-title")).toBeInViewport()
  await expect(selected.locator(".rc-card-activity")).toBeVisible()
})

for (const entry of ["browser","desktop-chrome"]) test(entry+" cards adapt execution history to density and isolate an exited process without ports", async t => {
  const steps = ["git-status","read","git-stat","search"].map((action,i) => ({
    action, kind:"command", id:String(i), label:["","App.tsx","","animationType"][i],
    status:i===3 ? "inProgress" : "completed", started_at_ms:(started+i)*1000,
  }))
  Object.assign(steps[2], {action:"command", program:"curl", status:"failed", exit_code:22, duration:1250})
  const data = [{...run(null,0),steps,step_count:4,branch:"long/".repeat(60)}]
  const {page,cards,open,url,click} = await workspace(t,data)
  if (entry === "desktop-chrome") {
    const chrome = await readFile(new URL("../../src-tauri/src/window-chrome.js",import.meta.url),"utf8")
    await page.addInitScript({content:chrome+'("macos");'})
  }
  await page.goto(url)
  await open()
  const card = cards.first()
  const notes = card.locator(".rc-card-notes")
  await expect(notes).toContainText("退出码 22 · 运行 curl")
  await expect(notes.locator(".rc-step-duration")).toHaveText("1.3s")
  await expect(card.locator(".rc-card-count")).toHaveText("共 4 步")
  await expect(notes.locator("time")).toHaveCount(3)
  await expect(notes.locator("time").first()).toHaveText(new Date((started+2)*1000).toTimeString().slice(0,8))
  await expect(notes).not.toContainText("animationType")
  await expect(card.locator(".rc-card-activity")).toContainText("animationType")
  for (const theme of ["light","dark"]) {
    await page.evaluate(value => window.NitraTheme.apply(value), theme)
    for (const width of [1200,1440,1920,460]) {
      const board = page.locator(".rc-board")
      await page.setViewportSize({width:width+300,height:900})
      await expect.poll(async () => {
        const delta = width - Math.round((await board.boundingBox()).width)
        if (delta) await page.setViewportSize({width:page.viewportSize().width+delta,height:900})
        return delta
      }).toBe(0)
      await expect(card).toHaveCSS("height","254px")
      await expect(card.locator(".rc-card-title")).toHaveCSS("line-height","21px")
      const top = (await card.boundingBox()).y
      for (const [selector,y] of [[".rc-card-context",70],[".rc-card-notes",104],[".rc-card-activity",199]])
        expect(Math.abs((await card.locator(selector).boundingBox()).y-top-y)).toBeLessThanOrEqual(2)
    }
  }
  await page.setViewportSize({width:1440,height:900})
  for (const [size,height,titleY,activityY] of [["中",184,46,132],["小",123,38,76]]) {
    await click("显示选项")
    await page.locator(".rc-options .ui-filter-group button").filter({hasText:size}).click()
    await click("完成")
    await expect(card).toHaveCSS("height",height+"px")
    await expect(notes.locator(":scope > span")).toHaveCount(size==="中" ? 2 : 1)
    await expect(notes).toContainText("运行 curl")
    await expect(notes.locator(".rc-step-duration")).toHaveText("1.3s")
    await expect(card.locator(".rc-card-activity")).toContainText("animationType")
    await expect(card.locator(".rc-card-count")).toBeVisible()
    const history = await notes.boundingBox()
    const above = await card.locator(size==="中" ? ".rc-card-context" : ".rc-card-title").boundingBox()
    expect(history.y).toBeGreaterThanOrEqual(above.y+above.height)
    expect(history.y+history.height).toBeLessThanOrEqual((await card.locator(".rc-card-activity").boundingBox()).y)
    const top = (await card.boundingBox()).y
    expect(Math.abs((await card.locator(".rc-card-title").boundingBox()).y-top-titleY)).toBeLessThanOrEqual(2)
    expect(Math.abs((await card.locator(".rc-card-activity").boundingBox()).y-top-activityY)).toBeLessThanOrEqual(2)
  }
  data.push({...run(null,1),kind:"process",status:"exited",title:"desktop.log",has_log:true})
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  await expect(page.locator(".rc-center button[aria-label='后台服务']")).toContainText("0")
  await expect(cards).toHaveCount(1)
  await click("后台服务")
  await expect(page.locator(".rc-service")).toContainText("desktop.log")
  await expect(page.locator(".rc-service")).toContainText("已退出")
})

test("port previews do not activate cards, and a service without listeners remains reachable", async t => {
  const agent = {...run(null,0),background_id:"listener"}
  const quiet = {...agent,kind:"process",id:"worker",title:"Worker without ports"}
  const listener = {...quiet,id:"listener",pid:41,title:"Verified listener",ports:[49321]}
  const data = [agent,quiet]
  const {page,cards,url,click} = await workspace(t,data)
  const previews = []
  await page.route("**/api/sessions/s0/open-link",route => {
    previews.push(route.request().postDataJSON())
    return route.fulfill({json:{ok:true}})
  })
  await page.goto(url)
  await page.locator(".rc-dock").click()
  await expect(cards).toHaveCount(1)
  const badge = page.locator(".rc-center button[aria-label='后台服务']")
  await expect(badge).toContainText("1")
  await badge.click()
  await expect(page.locator(".rc-service")).toContainText("Worker without ports")
  await expect(page.locator(".rc-service")).not.toContainText("localhost:")
  await page.keyboard.press("Escape")
  data.push(listener)
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  await expect(badge).toContainText("2")
  await click("预览服务端口 49321")
  await expect.poll(() => previews).toEqual([{url:"http://localhost:49321"}])
  await expect(page.locator('[data-slot="conversation-panel"]:visible,.rc-inspector')).toHaveCount(0)
  Object.assign(listener,{status:"exited",revision:2})
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  await expect(badge).toContainText("1")
  await expect(cards.locator(".rc-card-preview")).toHaveCount(0)
})

test("Run center keeps concurrent approvals scoped through transport failures, reload, review and history", {
  timeout: 60000,
}, async t => {
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY)
  t.after(() => app.close())
  const browser = await chromium.launch({executablePath: process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(() => browser.close())
  const page = await browser.newPage({locale:"zh-CN",viewport:{width:1440,height:900}})
  page.setDefaultTimeout(7000)
  const errors = []
  page.on("pageerror", e => errors.push(String(e)))
  const [first,second] = app.sessions
  const chat = session => "/api/sessions/"+session.id+"/chat"
  const open = async count => {
    if (!(await page.locator(".rc-center").isVisible())) await page.locator(".rc-dock").click()
    await expect(page.locator(".rc-card")).toHaveCount(count)
  }
  const button = name => page.getByRole("button",{name,exact:true})
  await page.goto(app.url)
  await open(0)
  await Promise.all([
    app.request(chat(first),"POST",{request_id:"needs-access",review_policy:"manual",text:"[run-center] [request-directory]",allow_shared:true}),
    app.request(chat(second),"POST",{request_id:"streaming",text:"[run-stream]",allow_shared:true}),
  ])
  const approval = page.locator('.rc-card[data-phase="approval"]')
  const live = page.locator('.rc-card[data-phase="running"]')
  await expect(approval).toContainText("First conversation")
  await expect(live).toContainText("Second conversation")
  const revision = (await app.request(chat(second))).revision
  await approval.locator(".rc-tree-toggle").click()
  await expect(approval).toContainText("reviewer")
  await approval.locator(".rc-tree-toggle").click()
  await expect.poll(async () => (await app.request(chat(second))).revision).toBeGreaterThan(revision)
  const attempts = []
  page.on("request", req => {
    if (req.url().endsWith("/chat/approval")) attempts.push(req.postDataJSON())
  })
  await page.context().setOffline(true)
  await expect(page.locator(".rc-error")).toContainText("连接中断，状态待确认")
  await expect(approval).toBeVisible()
  await expect(button("授权选项")).toHaveCount(0)
  await expect(button("允许关联")).toHaveCount(0)
  await page.context().setOffline(false)
  await button("授权选项").click()
  await expect(approval.locator("pre")).toContainText("Read the shared design notes",{timeout:9000})
  expect(attempts).toEqual([])
  await page.reload()
  await open(2)
  await expect(approval.locator(".rc-card-prompt")).toContainText("Read the shared design notes")
  await button("授权选项").click()
  await expect(approval.locator("pre")).toContainText("Read the shared design notes")
  await expect(button("关闭选项")).toBeFocused()
  await expect(approval.locator(".rc-card-decision")).toHaveJSProperty("scrollHeight",146)
  await button("关闭选项").press("Enter")
  await expect(approval.locator(".rc-row")).toBeFocused()
  await button("授权选项").press("Enter")
  await expect(approval.locator("pre")).toContainText("Read the shared design notes")
  const target = (await app.request(chat(first))).approvals[0]
  const posts = []
  await page.route("**/chat/approval", async route => {
    const req = route.request()
    posts.push({path:new URL(req.url()).pathname,env:req.headers()["x-environment-id"],...req.postDataJSON()})
    if (posts.length === 1) await route.fulfill({status:503,json:{error:"Fixture unavailable"}})
    else await route.continue()
  })
  await button("拒绝").click()
  await expect(approval.getByRole("alert")).toContainText("Fixture unavailable")
  await button("拒绝").evaluate(el => { el.click(); el.click() })
  const reviewed = page.locator('.rc-card[data-phase="review"]').filter({hasText:"First conversation"})
  await expect(reviewed).toHaveCount(1)
  expect(posts).toHaveLength(2)
  expect(attempts).toHaveLength(2)
  for (const post of posts) expect(post).toMatchObject({
    path:chat(first)+"/approval",env:"local",run_id:"needs-access",approval_id:target.id,decision:"decline",
  })
  expect((await app.providerLog()).split('"permissionReply"')).toHaveLength(2)
  expect((await app.request(chat(second))).busy).toBe(true)
  const frozen = await reviewed.locator(".rc-card-time").textContent()
  await app.release()
  await expect(live).toHaveCount(0)
  await expect(reviewed.locator(".rc-card-result")).toContainText("1 个文件")
  const notes = reviewed.locator(".rc-card-notes")
  await expect(notes).toContainText("README.md")
  await expect(reviewed).not.toContainText("Reviewed the selected directory.")
  await expect(reviewed).not.toContainText("+new")
  const box = await notes.boundingBox()
  expect(box.y+box.height).toBeLessThan((await reviewed.locator(".rc-card-result").boundingBox()).y)
  const cardText = await reviewed.innerText()
  await reviewed.getByRole("button",{name:"验收",exact:true}).click()
  const reader = page.locator('.workspace-page:visible [data-slot="conversation-panel"]')
  await expect(reader).toHaveCount(1)
  await expect(reader.locator("textarea").first()).toBeVisible()
  await expect(button("确认通过")).toBeVisible()
  await expect(page.locator(".rc-inspector")).toHaveCount(0)
  await expect(reviewed).toBeVisible()
  expect(await reviewed.innerText()).toBe(cardText)
  await expect(reader).toContainText("Reviewed the selected directory.")
  await reader.getByRole("button",{name:"查看变更",exact:true}).click()
  await expect(reader.locator(".chat-change-preview pre")).toContainText("+new")
  await expect(reader).toContainText("README.md")
  await reviewed.hover()
  await reviewed.getByRole("button",{name:"打开原对话"}).click()
  await expect(reader).toHaveCount(1)
  await expect(reviewed.locator(".rc-row")).toHaveAttribute("aria-pressed","true")
  await expect(reviewed.locator(".rc-card-time")).toHaveText(frozen)
  await reviewed.getByRole("button",{name:"验收",exact:true}).click()
  const accepted = []
  page.on("request", req => {
    if (req.url().endsWith("/api/runs/review")) accepted.push(req.postDataJSON())
  })
  await button("确认通过").evaluate(el => { el.click(); el.click() })
  await expect(page.locator('.rc-card[data-phase="ended"]')).toHaveCount(2)
  expect(accepted).toHaveLength(1)
  expect(accepted[0]).toMatchObject({session:first.id,id:"needs-access",kind:"agent"})
  await button("运行历史").click()
  await expect(page.locator(".rc-history")).toContainText("已验收")
  await expect(page.locator(".rc-history")).toContainText("Second conversation")
  await page.locator('.rc-history-entry[data-run-id="needs-access"] button[title="查看执行详情"]').click()
  await expect(page.locator(".rc-inspector")).toHaveCount(0)
  await expect(reader.locator('[data-turn-summary][data-run-id="needs-access"]')).toContainText("已验收")
  await expect(reader).toContainText("README.md")
  await expect(button("确认通过")).toHaveCount(0)
  expect(errors).toEqual([])
})

test("Run center handles Cursor ACP multi-select, plans, scoped permission choices and cancellation", {
  timeout: 60000,
}, async t => {
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY)
  t.after(() => app.close())
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(() => browser.close())
  const page = await browser.newPage({locale:"zh-CN",viewport:{width:1440,height:900}})
  page.setDefaultTimeout(8000)
  const button = name => page.getByRole("button",{name,exact:true})
  const {session} = await app.request("/api/sessions/new","POST",{
    project_id:app.project.id,cwd:app.repository,request_id:"rc-acp-flow",provider:"cursor",
    text:"Cursor integration [question]",allow_shared:true,
  })
  const path = "/api/sessions/"+session.id+"/chat"
  const send = type => app.request(path,"POST",{text:"["+type+"]",request_id:"rc-acp-"+type,allow_shared:true})
  const current = async () => (await app.request(path)).status
  const submitted = []
  page.on("request", req => {
    if (req.url().endsWith(path+"/approval")) submitted.push(req.postDataJSON())
  })
  await page.goto(app.url)
  await page.locator(".rc-dock").click()
  await button("回答").click()
  for (const name of ["Unit tests","Browser tests"]) await page.getByRole("checkbox",{name,exact:true}).check()
  await button("提交回答").click()
  await expect.poll(current).toBe("completed")
  expect(submitted[0]).toMatchObject({run_id:"rc-acp-flow",content:{choice:["unit","browser"]}})
  await send("plan")
  await button("授权选项").click()
  await expect(page.locator(".rc-card-decision")).toContainText("Read, edit and verify")
  // Force the snapshot to reach the inline form before the HTTP acknowledgement.
  let release
  const gate = new Promise(resolve => { release = resolve })
  await page.route("**/chat/approval", async route => {
    const response = await route.fetch()
    await gate
    await route.fulfill({response})
  }, {times:1})
  try {
    await button("执行计划").click()
    await expect.poll(current).toBe("completed")
    await expect(page.locator('.rc-card[data-phase="ended"]')).toHaveCount(1)
    await expect.poll(async () => (await app.request("/api/runs"))
      .find(row => row.id === "rc-acp-plan")?.status).toBe("completed")
    await expect(button("执行计划")).toHaveCount(0)
  } finally {
    release()
  }
  await expect(page.locator(".rc-inspector")).toHaveCount(0)
  await send("approval")
  await page.locator('.rc-card:has(.rc-row[data-key*="rc-acp-approval"])').getByText("授权选项").click()
  await button("Reject").click()
  expect(submitted).toHaveLength(2)
  await button("确认").click()
  await expect.poll(current).toBe("completed")
  expect(submitted[2]).toMatchObject({run_id:"rc-acp-approval",decision:"reject-once"})
  await send("hold")
  const live = page.locator('.rc-card[data-phase=running]:has(.rc-row[data-key*="rc-acp-hold"])')
  await live.hover()
  await live.getByLabel("更多操作").click()
  await page.getByRole("menuitem",{name:"停止本轮"}).click()
  await button("确认停止").click()
  await expect.poll(current).toBe("interrupted")
  await expect(live).toHaveCount(0)
  await expect(page.locator(".rc-inspector")).toHaveCount(0)
  await button("运行历史").click()
  await expect(page.locator(".rc-history")).toContainText("已停止")
})

for (const entry of ["browser", "desktop-chrome"]) {
  test(entry + " review shares drafts with the retained conversation and invalidates acceptance on follow-up", {timeout:45000}, async t => {
    const app = await startBrowserApp(process.env.NITRA_TEST_BINARY)
    t.after(() => app.close())
    const browser = await chromium.launch({executablePath: process.env.NITRA_BROWSER_EXECUTABLE || undefined})
    t.after(() => browser.close())
    const page = await browser.newPage({locale:"zh-CN",viewport:{width:1440,height:900}})
    page.setDefaultTimeout(7000)
    if (entry === "desktop-chrome") {
      const {readFile} = await import("node:fs/promises")
      await page.addInitScript({content:(await readFile(new URL("../../src-tauri/src/window-chrome.js",import.meta.url),"utf8"))+'("windows");'})
    }
    const session = app.sessions[0].id
    const path = "/api/sessions/"+session+"/chat"
    await app.request(path,"POST",{request_id:"review-draft",review_policy:"manual",text:"[run-center]",allow_shared:true})
    await expect.poll(async () => (await app.request(path)).status).toBe("completed")
    await app.openWithProjectExpanded(page)
    await page.locator('#workspaceSharedList [data-conversation-session="'+session+'"]').first().click()
    const composer = page.locator(".aui-composer-root textarea:visible").first()
    await composer.fill("Follow up [run-stream]")
    await page.locator(".rc-dock").click()
    const card = page.locator('.rc-card[data-phase="review"]').filter({hasText:"First conversation"})
    await card.getByRole("button",{name:"验收",exact:true}).click()
    const reader = page.locator('.workspace-page:visible [data-slot="conversation-panel"]')
    await expect(reader).toHaveCount(1)
    const monitor = page.locator('[data-resource-type="runs"]')
    await expect(monitor).toBeVisible()
    const sidebar = page.locator('[data-panel="sidebar"]')
    const gap = async () => {
      const nav = await sidebar.boundingBox()
      return (await monitor.boundingBox()).x - nav.x - nav.width
    }
    await expect.poll(gap).toBe(4)
    await page.evaluate(() => document.documentElement.style.setProperty("--layout-gap", "12px"))
    await expect.poll(gap).toBe(12)
    await page.evaluate(() => document.documentElement.style.removeProperty("--layout-gap"))
    await expect(composer).toHaveValue("Follow up [run-stream]")
    const accept = reader.getByRole("button",{name:"确认通过"})
    await expect(accept).toBeVisible()
    await reader.getByRole("button",{name:"继续修改"}).click()
    await expect(composer).toBeFocused()
    await expect(composer).toHaveValue("Follow up [run-stream]")
    await expect(accept).toBeVisible()
    await composer.press("Enter")
    await expect.poll(async () => (await app.request(path)).busy).toBe(true)
    await expect(accept).toHaveCount(0)
    await expect(reader).toBeVisible()
    await page.locator('.rc-card[data-phase="running"] .rc-row').press("Enter")
    await expect(reader).toHaveCount(1)
    await expect(page.locator(".rc-inspector")).toHaveCount(0)
    await expect(composer).toHaveValue("")
    await expect.poll(async () => (await app.request("/api/runs?history=1"))
      .find(row => row.id === "review-draft")?.superseded).toBe(true)
    await app.release()
  })
}

test("ten active turns share a clock and a stream across twenty open and close cycles", {timeout:90000}, async t => {
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY)
  t.after(() => app.close())
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(() => browser.close())
  const page = await browser.newPage({locale:"zh-CN",viewport:{width:1440,height:900},reducedMotion:"reduce"})
  page.setDefaultTimeout(7000)
  const errors = []
  page.on("pageerror", error => errors.push(String(error)))
  const resources = await trackRunResources(page)
  await page.goto(app.url)
  const sessions = await Promise.all(Array.from({length:10}, (_, index) => app.request("/api/sessions/new","POST",{
    project_id:app.project.id, cwd:app.repository, allow_shared:true, request_id:"parallel-"+index,
    text:"Parallel "+index+(index ? " [hold]" : " [run-stream]"),
  })))
  const path = "/api/sessions/"+sessions[0].session.id+"/chat"
  const cards = page.locator('.rc-card[data-phase="running"]')
  const open = async () => {
    await page.locator(".rc-dock").click()
    await expect(cards).toHaveCount(10)
  }
  const close = async () => {
    await page.locator(".rc-start").click()
    await expect(page.locator(".rc-center")).toHaveCount(0)
    await expect.poll(async () => (await resources()).streams).toBe(0)
  }
  await open()
  const nodes = await cards.elementHandles()
  const revision = (await app.request(path)).revision
  await expect.poll(async () => (await app.request(path)).revision).toBeGreaterThan(revision+1)
  const stable = await Promise.all(nodes.map(node => node.evaluate(el => el.isConnected)))
  expect(stable.every(Boolean)).toBe(true)
  await page.setViewportSize({width:1440,height:630})
  const space = page.locator(".rc-scroll")
  await space.evaluate(el => el.scrollTop = 85)
  await expect.poll(() => space.evaluate(el => el.scrollTop)).toBe(85)
  await close()
  const base = await resources()
  for (let iteration=1; iteration<=20; iteration++) {
    await open()
    await expect.poll(resources).toEqual({clocks:base.clocks+1,streams:1})
    await close()
    await expect.poll(resources).toEqual(base)
  }
  t.diagnostic("Closed after 20 cycles: "+JSON.stringify(await resources()))
  await app.release()
  await expect.poll(async () => (await app.request("/api/runs?desk=1&cards=1"))
    .filter(row=>row.id.startsWith("parallel-") && row.status==="running")).toEqual([])
  expect(errors).toEqual([])
})

for (const entry of ["browser","desktop-chrome"]) {
  test(entry+" drags cards into a new split and the retained pane layout without extra readers", {timeout:45000}, async t => {
    const app = await startBrowserApp(process.env.NITRA_TEST_BINARY)
    t.after(() => app.close())
    const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
    t.after(() => browser.close())
    const page = await browser.newPage({locale:"zh-CN",viewport:{width:1920,height:960},reducedMotion:"reduce"})
    page.setDefaultTimeout(6000)
    if (entry==="desktop-chrome") {
      const {readFile} = await import("node:fs/promises")
      await page.addInitScript({content:(await readFile(new URL("../../src-tauri/src/window-chrome.js",import.meta.url),"utf8"))+'("windows");'})
    }
    const errors = []
    page.on("pageerror",error=>errors.push(String(error)))
    const turns = []
    for (const session of app.sessions) {
      const path = "/api/sessions/"+session.id+"/chat"
      await app.request(path,"POST",{request_id:"drag-"+session.id,text:"[run-center] [run-blocks]",allow_shared:true})
      await expect.poll(async () => (await app.request(path)).status).toBe("completed")
      turns.push((await app.request(path)).turn_id)
    }
    await page.goto(app.url)
    await page.locator(".rc-dock").click()
    const center = page.locator(".rc-center")
    const area = center.locator(".rc-scroll")
    const reader = page.locator('.workspace-page:visible [data-slot="conversation-panel"]')
    const card = index => center.locator('.rc-row[data-key*="drag-'+app.sessions[index].id+'"]')
    const summary = index => reader.locator('[data-turn-summary][data-turn-id="'+turns[index]+'"]')
    const drag = async (index, target, cancel=false) => {
      const source = await card(index).boundingBox()
      const box = await target.boundingBox()
      await page.mouse.move(source.x+40,source.y+14)
      await page.mouse.down()
      await page.mouse.move(box.x+8,box.y+box.height/2,{steps:20})
      if (target===area) await expect(center.locator('.rc-drop-preview[data-edge="left"]')).toBeVisible()
      if (cancel) await page.keyboard.press("Escape")
      await page.mouse.up()
      await expect(center.locator(".rc-drop-preview,[data-reordering]")).toHaveCount(0)
    }
    await expect(center.locator(".rc-row")).toHaveCount(2)
    await drag(0,area,true)
    await expect(reader).toHaveCount(0)
    await drag(0,area)
    await expect(reader).toHaveCount(1)
    await expect(summary(0)).toBeVisible()
    await expect(center).toBeVisible()
    expect((await reader.boundingBox()).x).toBeLessThan((await center.boundingBox()).x)
    await drag(1,reader)
    await expect(reader).toHaveCount(2)
    await expect(summary(0)).toHaveCount(1)
    await expect(summary(1)).toHaveCount(1)
    await card(0).press("Enter")
    await expect(reader).toHaveCount(2)
    await expect(summary(0)).toBeInViewport()
    await expect(center.locator(".rc-inspector")).toHaveCount(0)
    expect(errors).toEqual([])
  })
}



test("Recent actions are scoped to visible results and skip pins when removing read cards", {timeout:45000}, async t => {
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY)
  t.after(() => app.close())
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(() => browser.close())
  const page = await browser.newPage({viewport:{width:1440,height:900},locale:"zh-CN"})
  page.setDefaultTimeout(7000)
  for (const [index,{id}] of app.sessions.entries()) {
    await app.request("/api/sessions/"+id+"/chat","POST",{request_id:"recent-"+index,text:"Reply",allow_shared:true})
  }
  await page.goto(app.url)
  await page.locator(".rc-dock").click()
  const cards = page.locator('.rc-card[data-phase="ended"]')
  const first = cards.filter({hasText:"First conversation"})
  const menu = page.locator('.rc-batch h3 [aria-haspopup]')
  const choose = name => page.getByRole("menuitem",{name,exact:true}).click()
  await expect(cards.locator(".rc-unread")).toHaveCount(2)
  await first.hover()
  await first.getByRole("button",{name:"固定到顶部"}).click()
  await expect(first).toHaveAttribute("data-pinned","true")
  const search = page.locator("#rc-search")
  await search.fill("First")
  await menu.click()
  await choose("全部标为已读")
  await expect(first.locator(".rc-unread")).toHaveCount(0)
  await search.clear()
  await expect(cards.locator(".rc-unread")).toHaveCount(1)
  await menu.click()
  await choose("全部标为已读")
  await expect(cards.locator(".rc-unread")).toHaveCount(0)
  await menu.click()
  await choose("移除已读")
  await expect(cards).toHaveCount(1)
  await first.hover()
  await first.getByRole("button",{name:"更多操作"}).click()
  await choose("标记为未读")
  await expect(first.locator(".rc-unread")).toHaveCount(1)
  await first.hover()
  await first.getByRole("button",{name:"更多操作"}).click()
  await choose("取消固定并移出")
  await expect(cards).toHaveCount(0)
  const history = (await app.request("/api/runs/history")).rows.filter(row=>row.id.startsWith("recent-"))
  expect(history).toHaveLength(2)
  expect(history.filter(row=>row.unread).map(row=>row.id)).toEqual(["recent-0"])
  expect(history.some(row=>row.pinned_at)).toBe(false)
})

test("expiry waits for an active menu, then removes the result without a server write", async t => {
  const deadline = Math.floor(Date.now()/1000)+1800
  const data = [{...run(null,0),status:"completed",ended:deadline-1800,visible_until:deadline,can_stop:false}]
  const {page,cards,open,url} = await workspace(t,data)
  const writes = []
  page.on("request", req => {if (req.url().endsWith("/api/runs/state")) writes.push(req.postData())})
  await page.goto(url)
  await open()
  await cards.hover()
  await cards.getByRole("button",{name:"更多操作"}).click()
  await page.locator(".rc-card-menu").hover()
  await page.clock.setFixedTime(new Date(deadline*1000))
  await page.evaluate(() => window.dispatchEvent(new Event("pageshow")))
  await expect(page.locator(".rc-card-menu")).toBeVisible()
  await page.keyboard.press("Escape")
  await page.mouse.move(0,0)
  await page.locator("#rc-search").focus()
  await expect(cards).toHaveCount(0)
  expect(writes).toEqual([])
})
