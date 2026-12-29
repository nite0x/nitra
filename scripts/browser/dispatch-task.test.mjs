import {test} from "node:test"
import {readFile} from "node:fs/promises"
import {chromium, expect} from "@playwright/test"
import {startBrowserApp} from "../fixtures/browser-app.mjs"

// Stand in for one structured model call using the isolated fixture's live
// turn grant. All resource resolution, session admission and runs are real.
for (const entry of ["browser", "desktop-chrome"]) test(entry+" resolves a Bot choice and follows one isolated run", {timeout:60000}, async t=>{
  const app=await startBrowserApp(process.env.NITRA_TEST_BINARY)
  t.after(()=>app.close())
  const browser=await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1280,height:800},locale:"zh-CN"})
  if (entry==="desktop-chrome") await page.addInitScript({content:(await readFile(new URL("../../src-tauri/src/window-chrome.js",import.meta.url),"utf8"))+'("windows");'})
  await app.openWithProjectExpanded(page)
  await page.locator(".window-nav-item[data-view=assistant]").click()
  const bot=page.locator("#workspaceMainView .nitra-assistant-shell")
  const editor=bot.locator("textarea.aui-composer-input")
  const text="优化一下登录页面。 [hold]"
  await editor.fill(text)
  await editor.press("Enter")
  let grant
  await expect.poll(async()=>{
    for(const line of (await app.providerLog()).trim().split("\n")){
      const call=JSON.parse(line)
      grant ||= call.params?.config?.mcp_servers?.nitra_assistant?.env?.NITRA_ASSISTANT_GRANT
    }
    return !!grant
  }).toBe(true)
  const send=()=>fetch(app.url+"/internal/assistant-tool",{method:"POST",
    headers:{"Content-Type":"application/json","X-Nitra-Assistant-Grant":grant},
    body:JSON.stringify({tool:"dispatch_task",input:{kind:"development",title:"Login layout",branch:"feat/login-layout"}})})
  const result=await send()
  expect(await result.json()).toMatchObject({status:"information_required"})
  expect((await send()).ok).toBe(true)
  const choice=bot.getByRole("button",{name:"Browser fixture",exact:true})
  await expect(choice).toHaveCount(1)
  await choice.click()
  const runs=async()=>(await app.request("/api/runs")).filter(r=>r.branch==="feat/login-layout")
  await expect.poll(async()=>(await runs()).length,{timeout:12000}).toBe(1)
  const [run]=await runs()
  expect(run.cwd).not.toBe(app.repository)
  await page.locator(".rc-dock").click()
  await expect(page.locator(".rc-board:visible").getByText("Login layout",{exact:false}).first()).toBeVisible()
  await app.release()
  await page.locator(".window-nav-item[data-view=assistant]").click()
  await expect(bot.getByText("调度依据").first()).toBeVisible()
  await expect.poll(async()=>(await runs())[0]?.status).toBe("completed")
})
