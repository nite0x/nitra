import {test} from "node:test"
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
  await page.setViewportSize({width:420,height:900})
  const toolbar = page.locator(".floating-toolbar")
  await expect(toolbar).toBeVisible()
  await expect.poll(async () => {
    const rail = await toolbar.boundingBox()
    return (await cards.first().boundingBox()).x >= rail.x+rail.width
  }).toBe(true)
})

test("Run center shares one live feed and clock and retains selection during updates at scale", {timeout:90000}, async t => {
  const data = []
  const {page,rows,cards,open,click,order,drag,url} = await workspace(t,data)
  await page.addInitScript(() => {
    const fetch = window.fetch
    const interval = window.setInterval
    const clear = window.clearInterval
    const clocks = new Set()
    const streams = new Set()
    window.fetch = function(path,opts) {
      if (path === "/api/runs/events") {
        streams.add(opts.signal)
        opts.signal.addEventListener("abort", () => streams.delete(opts.signal), {once:true})
      }
      return fetch.call(this,path,opts)
    }
    window.setInterval = function(fn,ms,...args) {
      const id = interval.call(this,fn,ms,...args)
      if (ms === 1000) clocks.add(id)
      return id
    }
    window.clearInterval = function(id) {
      clocks.delete(id)
      clear.call(this,id)
    }
    window.resources = () => ({clocks:clocks.size,streams:streams.size})
  })
  const resources = () => page.evaluate(() => window.resources())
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
    Object.assign(data[5],{summary:"Stream "+revision,revision})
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
  await expect(page.locator(".rc-inspector")).toContainText(title)
  await click("返回列表")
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
