import {execFileSync} from "node:child_process"
import {test} from "node:test"
import {chromium, expect} from "@playwright/test"
import {readFile} from "node:fs/promises"
import path from "node:path"
import {startBrowserApp} from "../fixtures/browser-app.mjs"

for (const platform of ["browser", "macos"])
  test(platform + " project icons preview, persist and cancel", async (t) => {
    const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve("bin"))
    t.after(() => app.close())
    for (const name of [
      "gateway",
      "web",
      "backend",
      "mobile",
      "agent",
      "docs",
      "finance",
      "database",
      "cli",
    ]) {
      const dir = path.join(path.dirname(app.repository), name)
      execFileSync("/usr/bin/git", ["clone", "--quiet", app.repository, dir])
      await app.request("/api/projects", "POST", {name, path: dir})
    }
    const browser = await chromium.launch({executablePath: process.env.NITRA_BROWSER_EXECUTABLE})
    t.after(() => browser.close())
    const page = await browser.newPage({viewport: {width: 1120, height: 760}, locale: "zh-CN"})
    if (platform === "macos") {
      const script = await readFile("src-tauri/src/window-chrome.js", "utf8")
      await page.addInitScript({
        content: `window.__TAURI_INTERNALS__={invoke:()=>Promise.resolve(false)};${script}("macos");`,
      })
    }
    page.setDefaultTimeout(4500)
    page.on("pageerror", (e) => console.error(e.message))
    const shot = async (name) => {
      if (process.env.NITRA_TEST_ARTIFACT_DIR)
        await page.screenshot({
          path: path.join(process.env.NITRA_TEST_ARTIFACT_DIR, platform + "-" + name + ".png"),
        })
    }
    try {
      await page.goto(app.url)
      await page.locator(".window-functions").hover()
      await page.locator(".window-functions-menu [data-view=projects]").click()
      const edit = page.locator(`.project-list-item[data-id="${app.project.id}"] .project-list-avatar button`)
      await expect(edit).toBeVisible()
      const expanded = page.locator('[data-collection="project"] .project-icon').first()
      await expect(page.locator(".project-list-item")).toHaveCount(10)
      await expect(expanded).toBeVisible()
      const wideProjects = page.locator('#workspaceSharedList [data-collection="project"]')
      await expect(wideProjects).toHaveCount(1)
      const wideKey = await wideProjects.getAttribute("data-conversation-group")
      await edit.click()
      await page.locator('.pi-grid [aria-label="火箭"]').click()
      await expect(expanded).toHaveAttribute("data-icon", "rocket")
      await page.keyboard.press("Escape")
      await page.locator(".workspace-shared-list-resize").dblclick()
      await expect(page.locator(".rail-project")).toHaveCount(0)
      await page.locator(".window-conversations-trigger").click()
      await expect(wideProjects).toBeVisible()
      await expect(wideProjects).toHaveAttribute("data-conversation-group", wideKey)
      await expect(expanded).toBeVisible()
      await page.keyboard.press("Escape")
      await page.mouse.move(690, 31)
      await shot("list")
      await edit.click()
      const picker = page.locator(".project-icon-picker")
      await expect(picker).toBeVisible()
      await picker.locator(".pi-colors button").nth(9).click()
      await picker
        .locator('[aria-label="机器人"],[aria-label="智能体机器人"],[aria-label="Bot"]')
        .first()
        .click()
      await expect(edit.locator(".project-icon")).toHaveAttribute("data-icon", "bot")
      await shot("picker")
      await picker.locator("input[type=search]").fill("gateway")
      await expect(picker.locator(".pi-grid button")).toHaveCount(1)
      await picker.locator("input[type=search]").fill("网关")
      await expect(picker.locator(".pi-grid button")).toHaveCount(1)
      await page.keyboard.press("Escape")
      await expect(picker).toBeHidden()
      const bottom = page.locator(".project-list-avatar button").last()
      await bottom.click()
      await expect(picker).toBeVisible()
      await expect
        .poll(async () => picker.evaluate((el) => el.getBoundingClientRect().bottom))
        .toBeLessThanOrEqual(760)
      await picker.locator(".pi-footer button").nth(1).click()
      await edit.click()
      await picker.locator(".pi-tabs button").last().click()
      await picker.locator("input[type=file]").setInputFiles("web/nitra.svg")
      await expect(picker.locator(".pi-upload img")).toBeVisible()
      await shot("logo")
      await picker.locator(".pi-footer button").last().click()
      await expect(picker).toBeHidden()
      await expect(edit.locator("img")).toHaveAttribute("src", /^data:image/)
      await page.reload()
      await expect(edit.locator("img")).toBeVisible()
      await page.evaluate(() => window.NitraTheme.apply("dark"))
      await edit.click()
      await picker.locator(".pi-upload button").last().click()
      await picker.locator(".pi-tabs button").first().click()
      await shot("dark")
      await page.mouse.click(900, 650)
      await expect(picker).toBeHidden()
      await expect(edit.locator("img")).toBeVisible()
      await edit.click()
      await picker.locator(".pi-footer button").first().click()
      await picker.locator(".pi-footer button").last().click()
      await expect(edit.locator("img")).toHaveCount(0)
      await page.getByRole("button", {name: "撤销", exact: true}).click()
      await expect(edit.locator("img")).toBeVisible()
      await page.locator(`.project-list-item[data-id="${app.project.id}"] .project-list-open`).click()
      await expect(page.locator(".project-detail-identity .project-icon img")).toBeVisible()
      await page.setViewportSize({width: 385, height: 485})
      await page.locator(".project-detail-identity .resource-icon-edit").click()
      await expect(picker).toBeVisible()
      await expect
        .poll(() =>
          picker.evaluate((el) => {
            const r = el.getBoundingClientRect()
            return r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
          }),
        )
        .toBe(true)
    } catch (e) {
      await shot("error")
      throw e
    }
  })
