import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {chromium, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

for (const platform of ['browser', 'macos', 'windows']) test(`${platform} sidebar toolbar preserves readers, shortcuts and narrow navigation`, {timeout:60000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build frontend assets and Go first.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve('bin'));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1440,height:900}});
  if (platform !== 'browser') {
    const script = await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url), 'utf8');
    await context.addInitScript({content:`window.__TAURI_INTERNALS__ = {invoke:() => Promise.resolve(false)};${script}(${JSON.stringify(platform)});`});
  }
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/sessions?*', async route => {
    if (new URL(route.request().url()).searchParams.has('cached')) return route.continue();
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({response,json:{...data,error_provider:'agy',error:'Authentication required'}});
  });
  await page.goto(app.url);
  const toggle = page.locator('.window-sidebar-toggle');
  const nav = page.locator('#workspaceSharedList');
  await expect(nav.locator('#sessionBrowserList')).toHaveAttribute('aria-busy', 'false');
  await expect.poll(() => nav.locator('#sessionBrowserList').evaluate(node => node.ownerDocument.defaultView.WorkHubConversations.current?.error)).toContain('Authentication required');
  await expect(nav.locator('#sessionBrowserError')).toBeHidden();
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const reader = page.locator('.workspace-page:visible');
  const editor = reader.locator('textarea.aui-composer-input');
  await editor.fill('Preserve the sidebar layout draft');
  const retained = await reader.elementHandle();
  const checkGeometry = async () => {
    assert.equal((await page.locator('#workspacePages').boundingBox()).y, 0);
    const toolbar = await page.locator('.workhub-window-drag').boundingBox();
    for (const button of await page.locator('#workhubWindowControls button').all()) {
      const box = await button.boundingBox();
      assert(box.x >= toolbar.x && box.x + box.width <= toolbar.x + toolbar.width, 'Sidebar buttons fit without clipping');
    }
    await expect(page.locator('.window-history,.window-search-trigger,.window-utilities,.window-app-menu')).toHaveCount(0);
  };
  await checkGeometry();
  await expect(nav.locator('.brand')).toBeHidden();
  await page.locator('.workspace-shared-list-resize').press('Home');
  await expect(page.locator('.workhub-window-drag')).toHaveCSS('width', '240px');
  await expect(page.locator('.workhub-window-drag')).toHaveCSS('height', '198px');
  await checkGeometry();
  await toggle.click();
  await expect(page.locator('.workspace-shared-navigation')).toBeHidden();
  await expect(page.locator('.workhub-window-drag')).toHaveCSS('width', platform === 'macos' ? '84px' : '44px');
  await expect(page.locator('.workspace-shared-list-resize')).toBeHidden();
  await checkGeometry();
  assert(await retained.evaluate(node => node.isConnected && !node.hidden));
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(page.locator('.workhub-window-drag')).toHaveCSS('width', '240px');
  const afterReload = page.locator('.workspace-page:visible');
  const reloadedEditor = afterReload.locator('textarea.aui-composer-input');
  await expect(reloadedEditor).toHaveValue('Preserve the sidebar layout draft');
  const stable = await afterReload.elementHandle();
  await page.locator('.window-sidebar-footer [data-view="settings"]').click();
  await page.locator('.window-sidebar-footer [data-view="settings"]').click();
  assert(await stable.evaluate(node => node.isConnected && !node.hidden));
  await expect(reloadedEditor).toHaveValue('Preserve the sidebar layout draft');
  await page.keyboard.press('Control+k');
  await expect(page.locator('#globalSearch')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#globalSearch')).toBeHidden();
  await page.setViewportSize({width:760,height:900});
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(page.locator('.workspace-shared-navigation')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(page.locator('.workspace-shared-navigation')).toBeHidden();
  await page.setViewportSize({width:1440,height:900});
  await expect(reloadedEditor).toHaveValue('Preserve the sidebar layout draft');
  await page.evaluate(() => window.NitraTheme.apply('dark'));
  await checkGeometry();
  if (platform === 'windows') {
    const actions = await page.locator('.workhub-window-actions').boundingBox();
    const paneActions = await afterReload.locator('.chat-panel-actions').boundingBox();
    assert(paneActions.x + paneActions.width <= actions.x, 'System buttons do not obscure pane controls');
  }
  assert.deepEqual(errors, []);
});
