import {test} from "node:test"
import {chromium, expect} from "@playwright/test"
import {startBrowserApp} from "../fixtures/browser-app.mjs"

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
  const open = async () => {
    if (!(await page.locator(".rc-center").isVisible())) await page.locator(".rc-dock").click()
    await expect(page.locator(".rc-card")).toHaveCount(2)
  }
  const button = name => page.getByRole("button",{name,exact:true})
  await page.goto(app.url)
  await open()
  await Promise.all([
    app.request(chat(first),"POST",{request_id:"needs-access",text:"[run-center] [request-directory]",allow_shared:true}),
    app.request(chat(second),"POST",{request_id:"streaming",text:"[run-stream]",allow_shared:true}),
  ])
  const approval = page.locator('.rc-card[data-phase="approval"]')
  const live = page.locator('.rc-card[data-phase="running"]')
  await expect(approval).toContainText("First conversation")
  await expect(live).toContainText("Second conversation")
  const revision = (await app.request(chat(second))).revision
  await approval.getByRole("button",{name:"查看详情"}).click()
  await expect(page.locator(".rc-inspector")).toContainText("reviewer")
  await button("返回列表").click()
  await expect.poll(async () => (await app.request(chat(second))).revision).toBeGreaterThan(revision)
  await page.context().setOffline(true)
  await button("授权选项").click()
  await expect(page.locator(".rc-error")).toBeVisible()
  await page.context().setOffline(false)
  await expect(approval).toContainText("Read the shared design notes",{timeout:9000})
  await page.reload()
  await open()
  await button("授权选项").click()
  await expect(approval).toContainText("Read the shared design notes")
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
  for (const post of posts) expect(post).toMatchObject({
    path:chat(first)+"/approval",env:"local",run_id:"needs-access",approval_id:target.id,decision:"decline",
  })
  expect((await app.providerLog()).split('"permissionReply"')).toHaveLength(2)
  expect((await app.request(chat(second))).busy).toBe(true)
  const frozen = await reviewed.locator("time").textContent()
  await app.release()
  await expect(live).toHaveCount(0)
  await expect(reviewed.locator(".rc-card-result")).toContainText("查看结果")
  await expect(reviewed).not.toContainText("README.md")
  const cardText = await reviewed.innerText()
  await reviewed.getByRole("button",{name:"验收",exact:true}).click()
  const drawer = page.locator(".rc-conversation")
  await expect(drawer.locator('[data-slot="conversation-panel"]')).toBeVisible()
  await expect(drawer.locator("textarea").first()).toBeVisible()
  await expect(button("验收并归档")).toBeVisible()
  expect(await reviewed.innerText()).toBe(cardText)
  await expect(drawer).toContainText("Reviewed the selected directory.")
  await drawer.getByRole("button",{name:"查看变更",exact:true}).click()
  await expect(drawer.locator(".chat-change-preview pre")).toContainText("+new")
  await expect(drawer).toContainText("README.md")
  await button("返回列表").click()
  await reviewed.hover()
  await reviewed.getByRole("button",{name:"打开原对话"}).click()
  await expect(page.locator(".rc-center")).toHaveCount(0)
  await open()
  await expect(reviewed.locator(".rc-row")).toHaveAttribute("aria-pressed","true")
  await expect(reviewed.locator("time")).toHaveText(frozen)
  await reviewed.getByRole("button",{name:"验收",exact:true}).click()
  await button("验收并归档").click()
  await expect(page.locator(".rc-card")).toHaveCount(1)
  await button("运行历史").click()
  await expect(page.locator(".rc-history")).toContainText("已验收")
  await page.locator(".rc-history button").filter({hasText:"已验收"}).first().click()
  await expect(page.locator(".rc-inspector")).toContainText("README.md")
  await expect(button("验收并归档")).toHaveCount(0)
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
  await page.locator(".rc-card[data-phase=approval]").getByText("查看详情").click()
  await page.getByRole("tab",{name:"计划"}).click()
  await expect(page.locator(".rc-detail-panel:visible")).toContainText("Read, edit and verify")
  // Force the snapshot to reach the dialog before the HTTP acknowledgement.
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
    await expect(page.locator(".rc-inspector")).toContainText("待验收")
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
    await app.request(path,"POST",{request_id:"drawer-test",text:"[run-center]",allow_shared:true})
    await expect.poll(async () => (await app.request(path)).status).toBe("completed")
    await page.goto(app.url)
    await page.locator('#workspaceSharedList [data-conversation-session="'+session+'"]').first().click()
    const composer = page.locator(".aui-composer-root textarea:visible").first()
    await composer.fill("Follow up [run-stream]")
    await page.locator(".rc-dock").click()
    const card = page.locator('.rc-card[data-phase="review"]').filter({hasText:"First conversation"})
    await card.locator(".rc-row").click()
    const drawer = page.locator(".rc-conversation")
    const input = drawer.locator(".aui-composer-root textarea").first()
    await expect(input).toHaveValue("Follow up [run-stream]")
    const accept = page.getByRole("button",{name:"验收并归档"})
    await expect(accept).toBeVisible()
    await input.press("Enter")
    await expect.poll(async () => (await app.request(path)).busy).toBe(true)
    await expect(accept).toHaveCount(0)
    await expect(drawer).toBeVisible()
    await drawer.getByRole("button",{name:"返回列表"}).click()
    await page.locator('.rc-card[data-phase="running"] .rc-row').click()
    await expect(drawer.locator('[data-slot="conversation-panel"]')).toBeVisible()
    await drawer.getByRole("button",{name:"打开原对话"}).click()
    await expect(page.locator(".rc-center")).toHaveCount(0)
    await expect(composer).toHaveValue("")
    await app.release()
  })
}
