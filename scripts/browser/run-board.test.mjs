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
  await reviewed.getByRole("button",{name:"验收",exact:true}).click()
  await expect(page.locator(".rc-review")).toContainText("README.md")
  await expect(page.locator(".rc-review")).toContainText("+new")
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
