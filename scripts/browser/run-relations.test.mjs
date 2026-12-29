import {test} from "node:test"
import {readFile} from "node:fs/promises"
import {chromium,expect} from "@playwright/test"
import {startBrowserApp} from "../fixtures/browser-app.mjs"

function runs() {
  const started = Math.floor(Date.now()/1000)-400
  const workers = [
    {id:"lint",path:"类型检查",status:"completed",duration:4100,summary:"检查通过"},
    {id:"search",path:"调用链分析",status:"running",started_at_ms:(started+120)*1000},
    {id:"tests",path:"回归测试",status:"running",started_at_ms:(started+80)*1000},
  ]
  const delegation = {batch_id:"local:group:g",title:"优化服务请求延迟",source:"Nitra Bot"}
  const row = (i,title,patch={}) => ({kind:"agent",id:"run"+i,session:"s"+i,turn_id:"t"+i,provider:"codex",
    title,started:started-i*35,status:"running",project:"Gateway",branch:"feat/request-tracing",cwd:"/repo",
    commands:0,failures:0,revision:1,steps:[{id:"tool",kind:"tool",label:"检查请求时间线",status:"running"}],...patch})
  return [
    row(1,"更新网关配置文档",{branch:"docs/gateway"}),
    row(2,"跟踪数据库查询",{delegation,children:workers}),
    row(3,"检查缓存命中率",{delegation,provider:"claude",status:"waiting",request_kind:"approval",request_id:"a"}),
    row(4,"验证连接池配置",{delegation,provider:"gemini",project:"Storage",status:"completed",review:"pending"}),
    row(5,"分析性能测试结果",{children:workers,branch:"perf/metrics"}),
    row(6,"同步客户端类型",{project:"Client",branch:"feat/sdk",status:"failed"}),
    row(7,"修复日志采样",{branch:"fix/logs",status:"completed",review:"pending"}),
  ]
}

for (const entry of ["browser","desktop-chrome"]) test(entry+" delegation layout, isolation, selection and focus",{timeout:65000},async t=>{
  const app=await startBrowserApp(process.env.NITRA_TEST_BINARY)
  t.after(()=>app.close())
  const browser=await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(()=>browser.close())
  const page=await browser.newPage({locale:"zh-CN",viewport:{width:1440,height:900}})
  page.setDefaultTimeout(5500)
  if(entry==="desktop-chrome") await page.addInitScript({content:(await readFile(new URL("../../src-tauri/src/window-chrome.js",import.meta.url),"utf8"))+'("windows");'})
  const errors=[]
  page.on("pageerror",error=>errors.push(String(error)))
  const data=runs()
  const shots=process.env.NITRA_RUN_SHOTS
  const shot=async name=>{
    if(shots) await page.screenshot({path:shots+"/"+entry+"-"+name+".png",animations:"disabled",timeout:20000})
  }
  t.after(()=>expect(errors).toEqual([]))
  await page.route(/\/api\/runs(?:\?|$)/,route=>route.fulfill({json:data}))
  await page.goto(app.url)
  await page.locator(".rc-dock").click()
  const top=page.locator(".rc-batch > .rc-grid > .rc-card")
  const stack=page.locator(".rc-stack-toggle")
  const panel=page.locator(".rc-stack-panel")
  const launch=page.locator(".rc-bot-launch")
  const tree=page.locator(".rc-tree-toggle")
  await expect(top).toHaveCount(5)
  await expect(tree).toHaveAttribute("aria-expanded","false")
  await expect(stack).toHaveAttribute("aria-expanded","false")
  await expect(launch).toBeVisible()
  await shot("A-ordinary")
  await tree.press("Space")
  await page.locator(".rc-tree-branch").first().click()
  await expect(page.locator(".rc-tree-details")).toContainText("检查通过")
  await shot("B-internal")
  await page.keyboard.press("Escape")
  await expect(tree).toBeFocused()
  await page.getByRole("button",{name:"显示选项"}).click()
  await page.locator(".rc-options").getByText("中",{exact:true}).click()
  await page.keyboard.press("Escape")
  await expect(page.locator(".rc-board")).toHaveAttribute("data-size","medium")
  await shot("C-closed")
  const batch = top.filter({has:stack})
  const start=await batch.boundingBox()
  await stack.press("Enter")
  await expect(panel.locator(".rc-card")).toHaveCount(3)
  await expect(launch).toBeVisible()
  expect((await batch.boundingBox()).y).toBe(start.y)
  await shot("C-open")
  await panel.locator(".rc-tree-toggle").click()
  await expect(panel.locator(".rc-tree-branch")).toHaveCount(3)
  await shot("D-nested")
  await stack.click()
  await stack.click()
  await expect(panel.locator(".rc-tree-branch")).toHaveCount(3)
  await page.keyboard.press("Escape")
  await expect(panel.locator(".rc-tree-branch")).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(panel).toHaveCount(0)
  await stack.click()
  await panel.locator("header button").first().click()
  await expect(page.locator(".rc-bot-tags > span")).toHaveCount(1)
  await expect(panel.locator(".rc-pick:checked")).toHaveCount(3)
  await panel.locator(".rc-pick").first().click()
  await expect(batch.locator(".rc-pick")).toHaveJSProperty("indeterminate",true)
  await expect(page.locator(".rc-bot-tags > span")).toHaveCount(2)
  await page.locator(".rc-bot-minimize").click()
  await expect(launch).toContainText("2")
  await page.locator("#rc-search").fill("缓存命中")
  await expect(panel.locator(".rc-card")).toHaveCount(1)
  await expect(stack).toContainText("1/3")
  await launch.click()
  await page.locator(".rc-bot-tags > span").last().locator("button").first().click()
  await page.getByText("清除筛选并定位").click()
  await expect(panel.locator('.rc-row[aria-pressed="true"]')).toHaveCount(1)
  await page.locator(".rc-bot-minimize").click()
  for(const [width,height,size] of [[1280,800,"中"],[1920,1080,"小"],[540,760,"大"],[1440,900,"大"]]){
    await page.setViewportSize({width,height})
    await page.evaluate(dark=>window.NitraTheme.update({...window.NitraTheme.current(), mode:dark?"dark":"light"}),width!==1440)
    await page.getByRole("button",{name:"显示选项"}).click()
    await page.locator(".rc-options").getByText(size,{exact:true}).click()
    await page.keyboard.press("Escape")
    await expect.poll(()=>panel.evaluate(el=>{
      const grid=el.parentElement
      const card=grid.querySelector("[data-stack]")
      const arrow=parseFloat(getComputedStyle(el,"::before").left)+el.getBoundingClientRect().x
      const r=card.getBoundingClientRect()
      const previous=el.previousElementSibling.getBoundingClientRect()
      return Math.abs(arrow-r.x-r.width/2)<3 && el.clientWidth>=grid.clientWidth-3 &&
        previous.y===r.y && previous.bottom<=el.getBoundingClientRect().top+1 && grid.scrollWidth<=grid.clientWidth+1
    })).toBe(true)
    await shot("layout-"+width)
  }
})

test("batches move together, open on the last row and never choose between requests implicitly", {timeout:45000},async t=>{
  const app=await startBrowserApp(process.env.NITRA_TEST_BINARY)
  t.after(()=>app.close())
  const browser=await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(()=>browser.close())
  const page=await browser.newPage({locale:"zh-CN",viewport:{width:1440,height:900},reducedMotion:"reduce"})
  const data=runs()
  const extra={batch_id:"local:group:second",title:"核对日志采样",source:"Nitra Bot"}
  data.push(...[8,9].map(i=>({...data[2],session:"s"+i,id:"run"+i,title:"confirm "+i,started:data.at(-1).started-i,delegation:extra,request_id:"approval"+i})))
  await page.route(/\/api\/runs(?:\?|$)/,route=>route.fulfill({json:data}))
  await page.goto(app.url)
  await page.locator(".rc-dock").click()
  await page.getByRole("button",{name:"显示选项"}).click()
  await page.locator(".rc-options").getByText("中",{exact:true}).click()
  await page.keyboard.press("Escape")
  const first=page.locator("[data-stack]").filter({hasText:"优化服务请求延迟"})
  const last=page.locator("[data-stack]").filter({hasText:extra.title})
  const panel=page.locator(".rc-stack-panel")
  const toggle=card=>card.locator(".rc-stack-toggle")
  await toggle(first).click()
  await toggle(last).click()
  await expect(panel).toHaveCount(1)
  await expect(panel.locator(".rc-row")).toHaveCount(2)
  await expect(toggle(first)).toHaveAttribute("aria-expanded","false")
  await last.getByText("待授权 2").click()
  await expect(page.locator(".rc-card-menu [role=menuitem]")).toHaveCount(2)
  await expect(panel.locator(".rc-card-decision .rc-decision")).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(panel).toHaveCount(1)
  await last.hover()
  await last.getByRole("button",{name:"固定到顶部"}).click()
  await expect(page.locator(".rc-batch > .rc-grid > .rc-card").first()).toContainText(extra.title)
  await expect(panel.locator(".rc-row")).toHaveCount(2)
  await last.hover()
  await last.getByRole("button",{name:"取消固定"}).click()
  const rows=page.locator(".rc-batch > .rc-grid > .rc-card")
  await last.locator(".rc-row").dragTo(first.locator(".rc-row"))
  await expect(rows.first()).toContainText(extra.title)
  await first.locator(".rc-row").dragTo(last.locator(".rc-row"))
  await expect(rows.first()).toContainText("优化服务请求延迟")
  await toggle(first).click()
  await expect(panel.locator(".rc-row")).toHaveCount(3)
  await page.getByRole("button",{name:"显示选项"}).click()
  await page.locator(".rc-options select").first().selectOption("project")
  await page.keyboard.press("Escape")
  await expect(panel.locator(".rc-row")).toHaveCount(3)
  await expect.poll(()=>panel.evaluate(el=>el.clientWidth >= el.closest(".rc-board").clientWidth-3)).toBe(true)
})
