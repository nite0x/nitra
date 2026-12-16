import {test} from 'node:test';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {chromium, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

for (const entry of ['browser','desktop-chrome']) test(`${entry} keeps ACP history, live activity and line diffs coherent across pane changes`, {timeout:90000}, async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const {session} = await app.request('/api/sessions/new','POST',{provider:'cursor',project_id:app.project.id,cwd:app.repository,text:'Earlier saved turn',request_id:'earlier-acp',allow_shared:true});
  const base = '/api/sessions/'+session.id;
  await expect.poll(async () => (await app.request(base+'/chat')).status).toBe('completed');
  await app.request(base+'/chat','POST',{text:'[snapshot-edit]',request_id:'acp-edit',allow_shared:true});
  await expect.poll(async () => (await app.request(base+'/chat')).entries.some(e => e.kind==='change')).toBe(true);
  const browser=await chromium.launch({headless:true,executablePath:process.env.NITRA_BROWSER_EXECUTABLE});
  t.after(() => browser.close());
  const context=await browser.newContext({viewport:{width:1240,height:860},locale:'zh-CN'});
  if(entry==='desktop-chrome') await context.addInitScript({content:(await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8'))+'("macos");'});
  const page=await context.newPage();
  const nav=page.locator('#workspaceSharedList');
  const row=id=>nav.locator(`[data-conversation-session="${id}"]`).first();
  const pane=page.locator('.workspace-page:visible');
  await page.goto(app.url);
  // A history failure arriving alongside live output must not claim the run failed.
  await page.route('**'+base+'/history',route=>route.fulfill({status:503,json:{code:'history_timeout',error:'context deadline exceeded'}}),{times:1});
  await row(session.id).click();
  const disclosure=pane.locator('details[data-history-feedback]');
  await expect(disclosure).toBeVisible();
  await expect(disclosure).not.toHaveAttribute('open','');
  await expect(pane.getByText('正在处理，暂未输出正文…')).toBeVisible();
  const track = pane.locator('.composer-activity');
  await expect(track).toBeVisible();
  await expect(track).toHaveAttribute('data-effect','flow');
  await expect.poll(() => track.locator('canvas').evaluate(el => el.getContext('2d').getImageData(0,0,el.width,el.height).data.some(x=>x))).toBe(true);
  await expect(pane.locator('.chat-composer-status')).toHaveCSS('display','contents');
  await page.emulateMedia({reducedMotion:'reduce'});
  await expect(track.locator('canvas')).toBeHidden();
  await expect(track.locator('span > span').last()).not.toHaveCSS('box-shadow','none');
  await expect(pane.locator('.chat-run-indicator')).toHaveText('进行中…');
  await page.emulateMedia({reducedMotion:'no-preference'});
  await disclosure.locator('summary').click();
  await disclosure.getByRole('button',{name:'重试读取历史'}).click();
  await expect(disclosure).toHaveCount(0);
  await expect(pane.locator('[data-role="user"]').getByText('Earlier saved turn',{exact:true})).toBeVisible();
  await row(app.sessions[0].id).click();
  await row(session.id).click();
  await expect(pane.getByText('正在处理，暂未输出正文…')).toBeVisible();
  await pane.getByRole('button',{name:'查看变更',exact:true}).click();
  const file=pane.getByRole('button',{name:/example.txt/});
  await expect(file).toContainText('+1-1');
  const patch=pane.locator('.chat-change-preview pre');
  await expect(patch).toContainText('@@ -1998,4 +1998,4 @@');
  await expect(patch).toContainText('-old value');
  await expect(patch).toContainText('+new value');
  await page.setViewportSize({width:760,height:860});
  await expect(patch).toBeVisible();
  await expect(track).toBeVisible();
  await pane.getByRole('button',{name:'停止',exact:true}).click();
  await expect(track).toBeHidden();
  await expect(pane.getByText('正在处理，暂未输出正文…')).toHaveCount(0);
});

for (const entry of ['browser','desktop-chrome']) test(`${entry} clears a missed completion when reopening a pane after the run expires`, {timeout:60000}, async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const {session} = await app.request('/api/sessions/new','POST',{provider:'cursor',project_id:app.project.id,cwd:app.repository,text:'Keep this completed turn',request_id:'expired-acp',allow_shared:true});
  const base = '/api/sessions/'+session.id;
  await expect.poll(async () => (await app.request(base+'/chat')).status).toBe('completed');
  const completed = await app.request(base+'/chat');
  const browser = await chromium.launch({headless:true,executablePath:process.env.NITRA_BROWSER_EXECUTABLE});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1240,height:860},locale:'zh-CN'});
  if (entry==='desktop-chrome') await page.addInitScript({content:(await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8'))+'("macos");'});
  // Present the last busy snapshot, then simulate missing the terminal event
  // while away. Saved history remains available after the run cache expires.
  let expired = false;
  await page.route('**'+base+'/chat', route => route.fulfill({json:expired
    ? {status:'idle',busy:false,entries:[],approvals:[],revision:0}
    : {...completed,status:'running',busy:true}}));
  await page.route('**'+base+'/chat/events?*', route => route.fulfill({contentType:'text/event-stream',body:': keepalive\n\n'}));
  const row = id => page.locator('#workspaceSharedList').locator(`[data-conversation-session="${id}"]`).first();
  const pane = page.locator('.workspace-page:visible');
  const stop = pane.getByRole('button',{name:'停止',exact:true});
  await page.goto(app.url);
  await row(session.id).click();
  await expect(stop).toBeVisible();
  await row(app.sessions[0].id).click();
  expired = true;
  await row(session.id).click();
  await expect(pane.getByText('Keep this completed turn',{exact:true}).last()).toBeVisible();
  await expect(stop).toHaveCount(0);
  await expect(pane.locator('.chat-run-status')).toHaveCount(0);
  await pane.getByRole('textbox').last().fill('Next turn');
  await expect(pane.getByRole('button',{name:'发送消息',exact:true})).toBeEnabled();
});
