import {chromium, expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

test('queued appearance saves converge across settings windows, roll back failed changes and survive reload', {timeout:60000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Set NITRA_TEST_BINARY to the built Go executable.');
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY);
  t.after(() => app.close());
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1440,height:900},locale:'en-US',colorScheme:'light'});
  const first = await context.newPage();
  const second = await context.newPage();
  const chrome = await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8');
  await second.addInitScript({content:chrome+'("macos");'});
  const open = async page => {
    await page.goto(app.url);
    await page.locator('.window-sidebar-footer [data-view=settings]').click();
    await page.locator('[data-settings-section=settings-general]').click();
  };
  const persisted = async () => (await app.request('/api/settings/appearance')).appearance;
  const check = async expected => {
    await expect.poll(persisted).toEqual(expected);
    for (const page of [first, second]) {
      await expect.poll(() => page.evaluate(() => window.NitraTheme.current())).toEqual(expected);
      const form = page.locator('#appearanceForm');
      await expect(form.locator('[name=appearance_mode]:checked')).toHaveValue(expected.mode);
      await expect(form.locator('[name=appearance_accent]:checked')).toHaveValue(expected.accent);
      await expect(form.locator('[name=backgroundTint]')).toBeChecked({checked:expected.backgroundTint});
    }
  };
  await open(first);
  await open(second);
  const defaults = {mode:'light',accent:'graphite',backgroundTint:false};
  await check(defaults);

  // Hold the first response while the other controls change. Nothing speculative
  // should be published to another window or replace a newer local selection.
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const endpoint = '**/api/settings/appearance';
  await first.route(endpoint, async route => {
    started.resolve();
    await gate.promise;
    await route.continue();
  }, {times:1});
  const change = (page, selector) => page.locator(`#appearanceForm label:has(${selector})`).click();
  const mint = {mode:'dark',accent:'mint',backgroundTint:true};
  try {
    await change(first, '[value=dark]');
    await started.promise;
    for (const selector of ['[value=blue]','[value=violet]','[name=backgroundTint]','[value=mint]']) {
      await change(first, selector);
    }
    expect(await first.evaluate(() => window.NitraTheme.current())).toEqual(mint);
    expect(await second.evaluate(() => window.NitraTheme.current())).toEqual(defaults);
  } finally {
    gate.resolve();
  }
  await check(mint);

  // Failure in the receiving window must restore the most recent remote save.
  await second.route(endpoint, route => route.fulfill({status:500,json:{error:'Save failed'}}), {times:1});
  await change(second, '[value=graphite]');
  await expect(second.locator('#appearanceError')).toContainText('Save failed');
  await check(mint);
  await change(second, '[value=system]');
  await check({...mint,mode:'system'});
  await first.emulateMedia({colorScheme:'dark'});
  await expect(first.locator('html')).toHaveAttribute('data-color-scheme','dark');
  await expect(second.locator('html')).toHaveAttribute('data-color-scheme','light');
  await second.locator('#resetAppearance').click();
  await check(defaults);
  await open(first);
  await check(defaults);
});
