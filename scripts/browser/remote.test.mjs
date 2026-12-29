import {test} from "node:test"
import {createServer} from "node:net"
import path from "node:path"
import {chromium, expect} from "@playwright/test"
import {startBrowserApp} from "../fixtures/browser-app.mjs"

async function availablePort() {
  const listener = createServer()
  await new Promise((resolve,reject) => listener.once("error",reject).listen(0,"127.0.0.1", resolve))
  const {port} = listener.address()
  await new Promise(resolve => listener.close(resolve))
  return port
}

test("paired controls share desktop runs and keep mobile navigation reachable", {timeout:90000}, async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY))
  t.after(() => app.close())
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(() => browser.close())
  const page = await browser.newPage({locale:"zh-CN",hasTouch:true,viewport:{width:390,height:844}})
  page.setDefaultTimeout(8000)
  const port = await availablePort()
  const {code} = await app.request("/api/settings/browser-access","PUT",{enabled:true,port,regenerate_code:true})
  const errors = []
  page.on("pageerror",error => errors.push(error.message))
  page.on("response",res => {if (res.status()>=400) errors.push([res.status(),new URL(res.url()).pathname])})
  const shot = async name => {
    if (process.env.NITRA_TEST_ARTIFACT_DIR) await page.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR,name+".png")})
  }
  const button = name => page.getByRole("button",{name,exact:true})
  await page.goto("http://127.0.0.1:"+port)
  await shot("pairing")
  await page.fill("#code",code)
  await page.locator('button[type=submit]').click()
  await expect(page.locator(".rc-center")).toBeVisible()
  const navigation = page.locator(".remote-navigation")
  const board = navigation.locator(".rc-dock")
  const chat = "/api/sessions/"+app.sessions[0].id+"/chat"
  const sizes = [[360,800],[390,844],[430,932],[768,1024],[1440,900]]
  async function verifySizes(name, target) {
    for (const [width,height] of sizes) {
      await page.setViewportSize({width,height})
      await expect(target).toBeInViewport()
      await expect.poll(async () => (await navigation.boundingBox())?.width).toBeGreaterThan(width - 32)
      await expect.poll(async () => (await navigation.locator("form button").boundingBox())?.x).toBeGreaterThan(width - 70)
      await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width)
      await shot(name+"-"+width)
    }
    await page.setViewportSize({width:390,height:844})
  }

  // The deterministic Codex fixture drives a real, shared app and SQLite profile.
  await app.request(chat,"POST",{request_id:"mobile-approval",text:"[run-center] [request-directory]",allow_shared:true})
  const card = page.locator('.rc-card[data-phase="approval"]')
  await expect(card).toBeVisible()
  await verifySizes("runs",card)
  await expect(card.getByRole("button",{name:"授权选项"})).toBeInViewport({ratio:1})
  await card.locator(".rc-row").click()
  const reject = button("拒绝").first()
  await expect(page.locator("form[data-request-id]:visible pre").first()).toContainText("Read the shared design notes")
  await page.reload()
  await expect(reject).toBeVisible()
  await verifySizes("approval",reject)
  await reject.click()
  await expect.poll(async ()=>(await app.request(chat)).status).toBe("completed")
  await expect(reject).toHaveCount(0)
  const composer = page.locator("textarea.aui-composer-input:visible")
  await verifySizes("chat",composer)
  await board.click()
  await button("运行历史").click()
  await expect(page.locator(".rc-inspector")).toBeVisible()
  await page.keyboard.press("Escape")
  await button("对话列表").click()
  await expect(page.locator("#workspaceSharedList")).toBeVisible()
  await shot("mobile-list")
  await navigation.getByRole("button",{name:"新建对话"}).click()
  await expect(composer).toBeVisible()
  await expect(page.locator(".aui-composer-dictate:visible")).toHaveCount(0)
  await button("无项目").click()
  await page.locator(".draft-project-menu button").filter({hasText:"Browser fixture"}).first().click()
  await expect(page.locator(".draft-project-row:visible")).toContainText("Browser fixture")
  await shot("mobile-create")
  await composer.fill("Created from a paired browser")
  await page.locator(".aui-composer-send:visible").click()
  await expect(page.locator(".workspace-page:visible").getByText("Reviewed the selected directory.",{exact:true})).toBeVisible({timeout:10000})
  await board.click()

  const {session} = await app.request("/api/sessions/new","POST",{
    project_id:app.project.id,cwd:app.repository,request_id:"mobile-question",provider:"cursor",
    text:"Cursor integration [question]",allow_shared:true,
  })
  await expect(button("回答")).toBeInViewport({ratio:1})
  await button("回答").click()
  for (const name of ["Unit tests","Browser tests"]) await page.getByRole("checkbox",{name,exact:true}).check()
  const answer = button("提交回答")
  await verifySizes("question",answer)
  await expect.poll(async ()=>(await answer.boundingBox())?.height).toBeGreaterThanOrEqual(40)
  await answer.click()
  await expect.poll(async ()=>(await app.request("/api/sessions/"+session.id+"/chat")).status).toBe("completed")
  await button("深色").click()
  await expect(page.locator("html")).toHaveAttribute("data-color-scheme","dark")
  await page.reload()
  await expect(page.locator("html")).toHaveAttribute("data-color-scheme","dark")
  await expect(page.locator(".rc-center")).toBeVisible()
  await shot("mobile-dark")
  await page.context().setOffline(true)
  await expect(navigation.locator("output")).toHaveAttribute("data-online","false")
  await page.context().setOffline(false)
  await expect(navigation.locator("output")).toHaveAttribute("data-online","true")
  await navigation.locator("form button").click()
  await expect(page.locator("#code")).toBeVisible()
  expect(errors).toEqual([])
})
