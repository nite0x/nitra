import {test} from 'node:test';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {chromium, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

for (const entry of ['browser','desktop-chrome']) test(entry+' follows new turns in a long conversation', async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const id = app.sessions[0].id;
  const chat = '/api/sessions/'+id+'/chat';
  const idle = () => expect.poll(async () => (await app.request(chat)).busy).toBe(false);
  await idle();
  await app.request(chat,'POST',{text:'Long saved message\n'.repeat(80),request_id:'long',allow_shared:true});
  await idle();
  const browser = await chromium.launch({headless:true,executablePath:process.env.NITRA_BROWSER_EXECUTABLE});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1240,height:680}});
  if (entry==='desktop-chrome') await page.addInitScript({content:(await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8'))+'("macos");'});
  await page.goto(app.url);
  await page.locator('#workspaceSharedList [data-conversation-session="'+id+'"]').first().click();
  const viewport = page.locator('[data-slot="aui_thread-viewport"]:visible');
  const editor = viewport.locator('textarea.aui-composer-input');
  await editor.waitFor();
  await expect.poll(()=>viewport.evaluate(v=>v.scrollTop)).toBeGreaterThan(100);
  const atBottom = () => expect.poll(() => viewport.evaluate(v => v.scrollHeight - v.clientHeight - v.scrollTop)).toBeLessThan(2);
  await atBottom();
  // Send before the expanded draft's scroll event has necessarily arrived.
  await editor.fill('line\n'.repeat(14)+'first follow-up');
  await editor.press('Enter');
  await expect(viewport.getByText('first follow-up',{exact:false})).toBeVisible();
  await idle();
  await expect(viewport.locator('[data-chat-message-id]').last()).toContainText('Reviewed the selected directory.');
  await atBottom();

  await viewport.evaluate(v => { v.scrollTop -= 360; });
  await expect(viewport.locator('.aui-thread-scroll-to-bottom')).toBeVisible();
  await editor.fill('[hold]');
  await editor.press('Enter');
  await expect(viewport.getByText('[hold]',{exact:true})).toBeVisible();
  await atBottom();
  const top = await viewport.evaluate(v => v.scrollTop -= 360);
  await expect(viewport.locator('.aui-thread-scroll-to-bottom')).toBeVisible();
  await app.release();
  await idle();
  await expect(viewport.locator('[data-chat-message-id]').last()).toContainText('Reviewed the selected directory.');
  await expect.poll(() => viewport.evaluate(v => v.scrollTop)).toBeCloseTo(top,0);
});
