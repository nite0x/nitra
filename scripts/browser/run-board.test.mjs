import {test} from "node:test"
import {chromium, expect} from "@playwright/test"
import {startBrowserApp} from "../fixtures/browser-app.mjs"
import {trackRunResources} from "./run-board-resources.mjs"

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
    app.request(chat(first),"POST",{request_id:"needs-access",text:"[run-center] [request-directory]",allow_shared:true}),
    app.request(chat(second),"POST",{request_id:"streaming",text:"[run-stream]",allow_shared:true}),
  ])
  const approval = page.locator('.rc-card[data-phase="approval"]')
  const live = page.locator('.rc-card[data-phase="running"]')
  await expect(approval).toContainText("First conversation")
  await expect(live).toContainText("Second conversation")
  const revision = (await app.request(chat(second))).revision
  await approval.getByRole("button",{name:"1 个子任务"}).click()
  await expect(page.locator(".rc-inspector")).toContainText("reviewer")
  await page.locator(".rc-inspector").getByRole("button",{name:"关闭",exact:true}).click()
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
  await expect(page.locator(".rc-card")).toHaveCount(0)
  expect(accepted).toHaveLength(1)
  expect(accepted[0]).toMatchObject({session:first.id,id:"needs-access",kind:"agent"})
  await button("运行历史").click()
  await expect(page.locator(".rc-history")).toContainText("已验收")
  await expect(page.locator(".rc-history")).toContainText("Second conversation")
  await page.locator(".rc-history button").filter({hasText:"已验收"}).first().click()
  await expect(page.locator(".rc-inspector")).toHaveCount(0)
  await expect(reader.locator("[data-turn-summary]")).toContainText("已验收")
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
    await expect(page.locator(".rc-card")).toHaveCount(0)
    await expect.poll(async () => (await app.request("/api/runs?history=1"))
      .find(row => row.id === "rc-acp-plan")?.historical).toBe(true)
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
    await app.request(path,"POST",{request_id:"review-draft",text:"[run-center]",allow_shared:true})
    await expect.poll(async () => (await app.request(path)).status).toBe("completed")
    await page.goto(app.url)
    await page.locator('#workspaceSharedList [data-conversation-session="'+session+'"]').first().click()
    const composer = page.locator(".aui-composer-root textarea:visible").first()
    await composer.fill("Follow up [run-stream]")
    await page.locator(".rc-dock").click()
    const card = page.locator('.rc-card[data-phase="review"]').filter({hasText:"First conversation"})
    await card.getByRole("button",{name:"验收",exact:true}).click()
    const reader = page.locator('.workspace-page:visible [data-slot="conversation-panel"]')
    await expect(reader).toHaveCount(1)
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
  const button = name => page.getByRole("button",{name,exact:true})
  await button("画布").click()
  await button("放大").click()
  const selection = page.locator(".rc-map-node").nth(8)
  await selection.click()
  const key = await selection.getAttribute("data-key")
  const space = page.locator(".rc-map-space")
  const top = () => space.evaluate(el => el.scrollTop)
  await expect.poll(top).toBeGreaterThan(120)
  await space.evaluate(el => el.scrollTop = 85)
  await expect.poll(top).toBe(85)
  await button("卡片").click()
  await expect(page.locator('.rc-row[aria-pressed="true"]')).toHaveAttribute("data-key",key)
  await button("画布").click()
  await expect(page.locator('.rc-map-node[aria-pressed="true"]')).toHaveAttribute("data-key",key)
  await expect(page.locator(".rc-map-tools")).toContainText("115%")
  await expect.poll(top).toBe(85)
  await button("卡片").click()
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
