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
