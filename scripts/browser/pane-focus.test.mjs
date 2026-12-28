import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';
import {chromium, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';
import {splitConversation} from '../fixtures/split-conversation.mjs';

for (const platform of ['browser', 'macos']) test(`${platform} pane navigation keeps focus rings on controls`, async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve('bin'));
  t.after(() => app.close());
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:900}, locale:'zh-CN'});
  if (platform === 'macos') {
    const chrome = await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url), 'utf8');
    await page.addInitScript({content:`window.__TAURI_INTERNALS__={invoke:()=>Promise.resolve(false)};${chrome}("macos");`});
  }
  page.setDefaultTimeout(8000);
  await app.openWithProjectExpanded(page);
  await page.locator('.window-functions').click();
  await page.locator('.window-functions-menu [data-view=projects]').click();
  await page.locator(`.project-list-item[data-id="${app.project.id}"] .project-list-open`).click();
  await expect(page.locator('.project-detail-identity')).toBeVisible();
  const main = page.locator('#workspaceMainView');
  await page.keyboard.press('Tab');
  await main.focus();
  await expect(main).toBeFocused();
  await expect(main).toHaveCSS('outline-style','none');

  await page.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const panes = page.locator('[data-panel=conversation]:visible');
  await splitConversation(panes.first());
  await expect(panes).toHaveCount(2);
  const mac = await page.evaluate(() => navigator.platform.startsWith('Mac'));
  await page.keyboard.press(mac ? 'Meta+Alt+ArrowLeft' : 'Alt+Shift+ArrowLeft');
  const active = page.locator('[data-panel-active]');
  await expect(active).toBeFocused();
  await expect(active).toHaveCSS('outline-style','none');
  await page.keyboard.press('Tab');
  await expect(active.locator(':focus-visible')).not.toHaveCSS('outline-style','none');
});
