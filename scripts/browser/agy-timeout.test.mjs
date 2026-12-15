import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {chromium, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

for (const entry of ['browser','desktop-chrome']) test(`${entry} recovers the agy creation timeout without sending again`, {timeout:60000}, async t => {
  await mkdir('bin', {recursive:true});
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY),path.resolve('bin'));
  t.after(() => app.close());
  const script = await readFile(new URL('../fixtures/agy-timeout.cjs', import.meta.url), 'utf8');
  await writeFile(path.join(path.dirname(app.repository),'bin','agy'), `#!${process.execPath}\n${script}`, {mode:0o700});
  const browser = await chromium.launch({headless:true,executablePath:process.env.NITRA_BROWSER_EXECUTABLE});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1240,height:860},locale:'zh-CN'});
  if (entry === 'desktop-chrome') {
    const chrome = await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8');
    await context.addInitScript({content:chrome+'("macos");'});
  }
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(app.url);
  await page.getByRole('button',{name:'新建对话',exact:true}).click();
  const draft = page.locator('.workspace-page:visible');
  const editor = draft.locator('textarea.aui-composer-input');
  await draft.locator('.conversation-creation-setup').getByRole('button',{name:/Browser fixture/}).click();
  const provider = draft.getByRole('radio',{name:'Antigravity',exact:true});
  await Promise.all([
    page.waitForResponse(r => r.url().includes('/api/agents/chat-options?provider=agy') && r.ok()),
    draft.getByRole('group',{name:'对话引擎',exact:true}).getByText('Antigravity',{exact:true}).click(),
  ]);
  await expect(provider).toBeChecked();
  const keys = [];
  let posts = 0;
  await page.route('**/api/sessions/new', async route => {
    posts++;
    keys.push(route.request().postDataJSON().request_id);
    assert.equal(route.request().postDataJSON().provider,'agy');
    const response = await route.fetch();
    assert.equal((await response.json()).code, 'agy_creation_timeout');
    await route.abort('connectionreset');
  });
  await editor.fill('Keep this first message');
  await expect(editor).toHaveValue('Keep this first message');
  await expect(draft.locator('button.aui-composer-send')).toBeEnabled();
  const [receipt] = await Promise.all([
    page.waitForResponse(r => r.url().includes('/api/session-creations/')),
    draft.getByRole('button',{name:'发送消息',exact:true}).click(),
  ]);
  assert.equal((await receipt.json()).code, 'agy_creation_timeout');
  await expect(draft.getByText(/agy 创建对话超时，首条消息尚未发送/)).toBeVisible();
  await expect(editor).toHaveValue('Keep this first message');
  assert.equal(posts,1);
  page.once('dialog', dialog => dialog.dismiss());
  await draft.getByRole('button',{name:'发送消息',exact:true}).click();
  await expect(editor).toHaveValue('Keep this first message');
  assert.equal(posts,1);
  page.once('dialog', dialog => dialog.accept());
  await Promise.all([page.waitForResponse(r=>r.url().includes('/api/session-creations/')),draft.getByRole('button',{name:'发送消息',exact:true}).click()]);
  assert.equal(posts,2);
  assert.notEqual(keys[0],keys[1]);
});
