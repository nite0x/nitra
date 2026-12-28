import {test} from "node:test"
import {readFile} from "node:fs/promises"
import {chromium,expect} from "@playwright/test"
import {startBrowserApp} from "../fixtures/browser-app.mjs"

for (const entry of ["browser","desktop-chrome"]) test(entry+" searches, pins and opens the original run from history", {timeout:60000},async t=>{
  const app=await startBrowserApp(process.env.NITRA_TEST_BINARY)
  t.after(()=>app.close())
  const browser=await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(()=>browser.close())
  const page=await browser.newPage({locale:"zh-CN",viewport:{width:1440,height:900},colorScheme:entry==="browser"?"light":"dark"})
  if(entry==="desktop-chrome"){
    const chrome=await readFile(new URL("../../src-tauri/src/window-chrome.js",import.meta.url),"utf8")
    await page.addInitScript({content:chrome+'("macos");'})
  }
  const session=app.sessions[0].id
  const chat="/api/sessions/"+session+"/chat"
  for (const id of ["older","newer"]){
    await app.request(chat,"POST",{request_id:id,text:"[run-center] "+id,allow_shared:true})
    await expect.poll(async()=>(await app.request("/api/runs/history")).rows.some(r=>r.id===id)).toBe(true)
  }
  await app.openWithProjectExpanded(page)
  await page.locator(".rc-dock").click()
  const trigger=page.getByRole("button",{name:"运行历史",exact:true})
  await trigger.click()
  const drawer=page.locator(".rc-history")
  const search=drawer.locator("input")
  await search.fill("Browser fixture")
  await drawer.locator("select").selectOption("unread")
  const items=drawer.locator(".rc-history-entry")
  await expect(items).toHaveCount(2)
  await page.keyboard.press("Escape")
  await expect(trigger).toBeFocused()
  await trigger.click()
  await expect(search).toHaveValue("Browser fixture")
  await expect(items).toHaveCount(2)
  const older=drawer.locator('[data-run-id="older"]')
  await older.hover()
  await older.getByRole("button",{name:"固定到运行中心"}).click()
  const pins=async()=>(await app.request("/api/runs/history")).rows.filter(r=>r.pinned_at)
  await expect.poll(async()=>(await pins()).length).toBe(1)
  const [pinned]=await pins()
  expect(pinned.id).toBe("older")
  expect(pinned.unread).toBe(true)
  await older.locator(":scope > button").click()
  await expect(page.locator('[data-result-highlight]')).toBeVisible()
  await expect.poll(async()=>(await pins())[0].unread||false).toBe(false)
  await expect(page.locator(".rc-review-bar")).toHaveCount(0)
})
