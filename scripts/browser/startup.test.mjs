import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

for (const entry of ['browser', 'desktop-chrome']) {
  test(`${entry} opens saved conversations while provider discovery is pending`, {timeout:45000}, async t => {
    assert(process.env.NITRA_TEST_BINARY, 'Set NITRA_TEST_BINARY to the built Go executable.');
    const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
    t.after(() => app.close());
    const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
    t.after(() => browser.close());
    const context = await browser.newContext({viewport:{width:1440,height:900}, locale:'zh-CN'});
    if (entry === 'desktop-chrome') {
      const chrome = await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url), 'utf8');
      await context.addInitScript({content:chrome + '("macos");'});
    }
    const page = await context.newPage();
    const refresh = Promise.withResolvers();
    await page.route(url => url.pathname === '/api/sessions' && !url.searchParams.has('cached'), async route => {
      await refresh.promise;
      await route.continue();
    });
    try {
      await page.goto(app.url);
      const nav = page.locator('#workspaceSharedList');
      const first = nav.locator(`[data-collection="project"] [data-conversation-session="${app.sessions[0].id}"]`);
      const reader = page.locator('.workspace-page:visible');
      await expect(first).toBeVisible();
      await expect(page.locator('#workspaceMainView')).toBeHidden();
      await expect(nav.locator('#sessionBrowserList')).toHaveAttribute('aria-busy', 'true');
      await first.click();
      await expect(reader.getByRole('heading', {name:'First conversation', exact:true})).toBeVisible();
      const editor = reader.locator('textarea.aui-composer-input');
      await editor.fill('Draft kept while discovery is pending');
      const retained = await page.locator('.workspace-page:visible').elementHandle();
      await page.locator('.window-functions').click();
      await page.locator('.window-functions-menu [data-view="projects"]').click();
      const resource = page.locator('#workspaceMainView');
      await expect(resource.getByText('Browser fixture', {exact:true}).first()).toBeVisible();
      assert(await retained.evaluate(node => node.isConnected && node.hidden));
      await first.click();
      await expect(editor).toHaveValue('Draft kept while discovery is pending');
      refresh.resolve();
      await expect(nav.locator('#sessionBrowserList')).toHaveAttribute('aria-busy', 'false');
      assert(await retained.evaluate(node => node.isConnected && !node.hidden));
    } finally {
      refresh.resolve();
    }
  });
}
