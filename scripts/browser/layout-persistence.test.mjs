import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {chromium, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

for (const entry of ['browser', 'desktop-chrome']) test(`${entry} reports layout storage failures and recovers both copies`, {timeout:60000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build frontend and Go before running this test.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve('bin'));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1440,height:900}, locale:'zh-CN'});
  if (entry === 'desktop-chrome') {
    await context.addInitScript({content:await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url), 'utf8') + '("windows");'});
  }
  // Exercise the production localStorage adapter, including a real DOMException.
  await context.addInitScript(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (window.fixtureQuotaExceeded && key.startsWith('workhub:pane-layout:')) throw new DOMException('Quota exceeded', 'QuotaExceededError');
      return write.call(this, key, value);
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  let offline = false;
  await page.route('**/api/settings/pane-layout?context=*', route => offline && route.request().method() === 'PUT'
    ? route.fulfill({status:503,json:{error:'Fixture offline'}}) : route.continue());
  await page.goto(app.url);
  const nav = page.locator('#workspaceSharedList');
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const editor = page.locator('.workspace-page:visible').locator('textarea.aui-composer-input');
  await editor.fill('Draft retained through layout save failures');
  const status = page.locator('.workspace-layout-save-status');
  for (const width of [1440,760]) {
    await page.setViewportSize({width,height:900});
    await expect(status).toBeHidden();
    await page.evaluate(() => {window.fixtureQuotaExceeded = true;});
    offline = true;
    const readerFrame = page.locator('.workspace-page:visible');
    if (width === 1440) {
      await readerFrame.locator('.chat-workspace-context > summary').click();
      await readerFrame.locator('.session-dir-quick-action').first().click();
    } else {
      await page.getByRole('button', {name:'收起右侧面板',exact:true}).click();
    }
    await expect(status).toContainText('布局尚未保存，正在重试');
    await expect(status).not.toContainText('保存在本机');
    // Exhaust automatic attempts to expose the actual user retry control.
    await status.getByRole('button', {name:'重试',exact:true}).waitFor({state:'visible'});
    await expect(status).toContainText('布局保存失败，请重试');
    offline = false;
    await status.getByRole('button', {name:'重试',exact:true}).click();
    await expect(status).toContainText('布局已同步，正在重试本机保存');
    await page.evaluate(() => {window.fixtureQuotaExceeded = false; window.dispatchEvent(new Event('online'));});
    await expect(status).toBeHidden();
    const local = await page.evaluate(() => JSON.parse(localStorage.getItem('workhub:pane-layout:v1:default')));
    const remote = await app.request('/api/settings/pane-layout');
    assert.deepEqual(local.rightPanel, remote.rightPanel);
    await expect(editor).toHaveValue('Draft retained through layout save failures');
  }
});
