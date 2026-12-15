import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

for (const entry of ['browser', 'desktop-chrome']) test(`${entry} composer accepts file drops and keeps draft text out of titles`, {timeout:60000}, async t => {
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
  await page.goto(app.url);
  const reader = page.locator('.workspace-page:visible');
  const editor = reader.locator('textarea.aui-composer-input');
  await expect(editor).toBeVisible();
  await editor.fill('Draft text must stay in the editor');
  await expect(reader.locator('.chat-panel-title')).toHaveText('新建对话');
  await expect(page).toHaveTitle('新建对话 · Nitra');
  const transfer = await editor.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['dropped text'], 'dropped.txt', {type:'text/plain'}));
    data.items.add(new File(['archive bytes'], 'archive.zip', {type:'application/zip'}));
    return data;
  });
  await editor.dispatchEvent('dragenter', {dataTransfer:transfer});
  await expect(reader.locator('[data-slot="aui_composer-shell"]')).toHaveAttribute('data-dragging', 'true');
  await editor.dispatchEvent('drop', {dataTransfer:transfer});
  await transfer.dispose();
  await expect(reader.locator('.aui-attachment-tile-remove')).toHaveCount(2);
  await expect(reader.locator('.aui-attachment-tile-uploading')).toHaveCount(0);
  await expect(editor).toHaveValue('Draft text must stay in the editor');
  await page.setViewportSize({width:900,height:700});
  await expect(editor).toBeVisible();
  await page.locator('.window-sidebar-settings').click();
  await expect(page.locator('#workspaceMainView')).toBeVisible(); await page.locator('.window-sidebar-settings').click();
  await expect(editor).toHaveValue('Draft text must stay in the editor');
  await expect(reader.locator('.aui-attachment-tile-remove')).toHaveCount(2);
  await expect(page.locator('#workspaceMainView')).toBeHidden();
  await reader.locator('.aui-composer-send').click();
  await expect(reader.locator('.aui-user-message-content').last()).toContainText('Draft text must stay in the editor');
  await expect(reader.locator('.aui-user-message-content').last()).toContainText('dropped.txt');
  await expect(reader.locator('.aui-user-message-content').last()).toContainText('archive.zip');
  await expect(editor).toHaveValue('');
  await expect(reader.locator('.chat-panel-title')).toHaveText('Draft text must stay');
  await editor.fill('A follow-up draft');
  const before = await reader.locator('.chat-panel-title').textContent();
  await editor.fill('Changed follow-up draft');
  await expect(reader.locator('.chat-panel-title')).toHaveText(before);
});
