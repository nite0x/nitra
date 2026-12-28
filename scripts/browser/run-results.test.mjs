import {readFile} from "node:fs/promises"
import path from "node:path"
import {test} from "node:test"
import {chromium,expect} from "@playwright/test"
import {startBrowserApp} from "../fixtures/browser-app.mjs"

for (const entry of ["browser","desktop-chrome"]) test(entry+" reads only a visible result and respects manual unread", {timeout:45000}, async t=>{
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY))
  t.after(()=>app.close())
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(()=>browser.close())
  const page = await browser.newPage({locale:"zh-CN",viewport:{width:1440,height:900},colorScheme:entry==="browser"?"light":"dark"})
  if (entry==="desktop-chrome") {
    const chrome=await readFile(new URL("../../src-tauri/src/window-chrome.js",import.meta.url),"utf8")
    await page.addInitScript({content:chrome+'("macos");'})
  }
  const errors=[]
  page.on("pageerror",e=>errors.push(e.message))
  const [first,second]=app.sessions.map(s=>s.id)
  const resource = (session,id) => ({session,id,environment:"local"})
  const state = async ({session,id}) => (await app.request("/api/runs?"+new URLSearchParams({
    desk:"1",history:"1",cards:"1",summary:"1",agent:session,run:id,
  })))[0]
  const firstResult=resource(first,"foreground")
  const otherResult=resource(second,"background")
  const open = session=>page.locator('#workspaceSharedList [data-conversation-session="'+session+'"]').first().click()
  for (const {session,id} of [firstResult,otherResult]) {
    await app.request("/api/sessions/"+session+"/chat","POST",{request_id:id,text:"Plain answer",allow_shared:true})
    await expect.poll(async()=>!!(await state({session,id}))?.unread).toBe(true)
  }
  await app.openWithProjectExpanded(page)
  await expect.poll(async()=>!!(await state(firstResult))?.unread).toBe(true)
  await open(first)
  await expect.poll(async()=>!!(await state(firstResult)).unread).toBe(false)
  expect((await state(otherResult)).unread).toBe(true)
  const result=resource(first,"automatic")
  await app.request("/api/sessions/"+first+"/chat","POST",{request_id:result.id,text:"[run-center] [hold]",allow_shared:true})
  // A modal overlay covers the result without unmounting the retained pane.
  await page.evaluate(()=>document.body.appendChild(document.createElement("dialog")).showModal())
  await app.release()
  await expect.poll(async()=>!!(await state(result))?.unread).toBe(true)
  const summary=page.locator('[data-turn-summary][data-run-id="automatic"]')
  await expect(summary).toContainText("已完成")
  await expect(summary.locator(".rc-review-bar")).toHaveCount(0)
  await page.waitForTimeout(950)
  expect((await state(result)).unread).toBe(true)
  await page.evaluate(()=>document.querySelector("body > dialog[open]").close())
  await expect.poll(async()=>!!(await state(result)).unread).toBe(false)
  const {read_at,ended}=await state(result)
  await app.request("/api/runs/state","POST",{session:first,id:result.id,action:"unread"})
  await page.evaluate(detail=>window.dispatchEvent(new CustomEvent("workhub:run-state",{detail})),{...result,action:"unread"})
  await page.waitForTimeout(950)
  expect((await state(result)).unread).toBe(true)
  await open(second)
  await expect.poll(async()=>!!(await state(otherResult)).unread).toBe(false)
  await open(first)
  await expect.poll(async()=>!!(await state(result)).unread).toBe(false)
  expect(await state(result)).toMatchObject({read_at,ended,status:"completed"})
  expect(errors).toEqual([])
})
