import {test} from "node:test"
import {trackRunResources} from "./run-board-resources.mjs"
import {chromium, expect} from "@playwright/test"
import {startBrowserApp} from "../fixtures/browser-app.mjs"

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
  await page.addInitScript(() => localStorage.setItem("run-center.v1", JSON.stringify({layout:{size:"auto"}})))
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
  await click("画布")
  await expect(page.locator(".rc-map-node")).toHaveCount(200)
  await click("放大")
  await expect(page.locator(".rc-map-tools")).toContainText("115%")
  await click("适应窗口")
  await click("定位当前任务")
  const node = page.locator(".rc-map-node").nth(4)
  await node.click()
  const key = await node.getAttribute("data-key")
  const title = data.find(r => r.id===JSON.parse(key).at(-1)).title
  await expect(page.locator(".rc-map-inspector")).toContainText(title)
  await click("卡片")
  await expect(page.locator('.rc-row[aria-pressed="true"]')).toHaveAttribute("data-key",key)
  await page.locator('.rc-row[aria-pressed="true"]').click()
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
})

test("large cards show only timed history and isolate an exited process without ports", async t => {
  const steps = ["git-status","read","git-stat","search"].map((action,i) => ({
    action, kind:"command", id:String(i), label:["","App.tsx","","animationType"][i],
    status:i===3 ? "inProgress" : "completed", started_at_ms:(started+i)*1000,
  }))
  const data = [{...run(null,0),steps,branch:"long/".repeat(60)}]
  const {page,cards,open,url,click} = await workspace(t,data)
  await page.goto(url)
  await open()
  const card = cards.first()
  const notes = card.locator(".rc-card-notes")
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
  await click("画布")
  await click("预览端口 49321")
  await expect.poll(() => previews).toHaveLength(2)
  await expect(page.locator('[data-slot="conversation-panel"]:visible,.rc-inspector')).toHaveCount(0)
  Object.assign(listener,{status:"exited",revision:2})
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  await expect(badge).toContainText("1")
  await expect(page.locator(".rc-map-tip")).toHaveCount(0)
  await click("卡片")
  await expect(cards.locator(".rc-card-preview")).toHaveCount(0)
})
