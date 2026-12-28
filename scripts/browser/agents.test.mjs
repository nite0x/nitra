// Browser regression suite: cursor.test.mjs, agy-fork.test.mjs, agy-timeout.test.mjs, agent-prompts.test.mjs, acp-running-history.test.mjs, pi-key.test.mjs
import {startBrowserApp} from "../fixtures/browser-app.mjs";
import {chromium, expect} from "@playwright/test";
import assert from "node:assert/strict";
import {mkdir, readFile, writeFile} from "node:fs/promises";
import path from "node:path";
import {test} from "node:test";

for (const entry of ['browser','desktop-chrome']) test(`${entry} runs the Cursor conversation lifecycle`, {timeout:120000}, async t=>{
 assert(process.env.NITRA_TEST_BINARY,'Set NITRA_TEST_BINARY to the built Go executable.');
 await mkdir(path.resolve('bin'),{recursive:true});
 const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY),path.resolve('bin'));
 t.after(()=>app.close());
 const browser=await chromium.launch({headless:true,...(process.env.NITRA_BROWSER_EXECUTABLE?{executablePath:process.env.NITRA_BROWSER_EXECUTABLE}:{})});
 t.after(()=>browser.close());
 const context=await browser.newContext({viewport:{width:1440,height:1000},locale:'zh-CN'});
 if(entry==='desktop-chrome'){
  const chrome=await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8');
  await context.addInitScript({content:chrome+'("windows");'});
 }
 const page=await context.newPage();page.setDefaultTimeout(15000);
 // Start outside the composer so a saved Codex draft cannot override the new default.
 await page.goto(app.url+'#/projects');
 await page.getByRole('button',{name:'设置',exact:true}).click();
 const settings=page.locator('#workspaceMainView');
 await settings.getByRole('button',{name:'模型与权限',exact:true}).click();
 await settings.locator('#defaultAgentSelect').selectOption('cursor');
 await expect.poll(async()=>(await app.request('/api/settings/default-agent')).provider).toBe('cursor');
 await settings.locator('#conversationDefaultProviderGroup label:has(input[value="cursor"])').click();
 await expect(settings.locator('#conversationDefaultModel')).toContainText('Fixture Model');
 await settings.locator('#conversationDefaultModel').selectOption('fixture-model');
 await expect.poll(async()=>(await app.request('/api/settings/conversation-defaults?provider=cursor')).settings.model).toBe('fixture-model');
 await settings.getByRole('button',{name:'诊断',exact:true}).click();
 await settings.locator('details:has(#cursorDiagnosticsTitle) > summary').click();
 await expect(settings.locator('#cursorDiagnosticsResults')).toContainText('Cursor ACP 已连接');
 await expect(settings.locator('#cursorDiagnosticsResults')).toContainText('已完成认证并成功读取对话列表');
 for(const width of [1440,760]){
  await page.setViewportSize({width,height:1000});
  await expect(settings.locator('#cursorDiagnosticsTitle')).toBeVisible();
  await settings.locator('#cursorDiagnosticsTitle').evaluate(node=>node.closest('.settings-card').scrollIntoView({block:'start',behavior:'instant'}));
  if(process.env.NITRA_TEST_ARTIFACT_DIR)await page.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR,`${entry}-cursor-diagnostics-${width}.png`)});
 }
 await page.setViewportSize({width:1440,height:1000});
 await page.getByRole('button',{name:'新建对话',exact:true}).click();
 let pane=page.locator('.workspace-page:visible');
 await pane.locator('.draft-project-row button').first().click();
 await page.locator('.draft-project-menu button').filter({hasText:'Browser fixture'}).first().click();
 await pane.locator('.draft-project-row button').last().click();
 await page.locator('.draft-project-menu').getByRole('button',{name:'创建新 Worktree'}).click();
 await expect(pane.locator('.chat-provider-bar')).toHaveText('Cursor');
 const editor=()=>pane.locator('textarea.aui-composer-input');
 const creation=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/api/sessions/new'));
 await editor().fill('Cursor integration [approval]');await editor().press('Enter');
 const response=await creation;assert(response.ok(),await response.text());assert.equal(response.request().postDataJSON().provider,'cursor');
 const created=(await response.json()).session;assert.notEqual(created.cwd,app.repository);
 pane=page.locator('.workspace-page:visible');
 await expect(pane.getByText('Run fixture command',{exact:true})).toBeVisible();
 await pane.getByRole('button',{name:'Allow once',exact:true}).click();
 await expect.poll(async()=>(await app.request(`/api/sessions/${created.id}/chat`)).status).toBe('completed');
 await expect(pane.getByText('Cursor fixture completed the request.',{exact:true})).toBeVisible();
 await page.reload();
 pane=page.locator('.workspace-page:visible');
 await expect(pane.getByText('Cursor fixture completed the request.',{exact:true})).toBeVisible();
 const send=async text=>{
  await expect(pane.getByRole('button',{name:'停止',exact:true})).toHaveCount(0);
  const sent=page.waitForResponse(r=>r.ok()&&r.request().method()==='POST'&&r.url().endsWith(`/api/sessions/${created.id}/chat`));
  await editor().fill(text);await editor().press('Enter');await sent;
 };
 await send('[question]');
 await pane.getByRole('checkbox',{name:'Unit tests',exact:true}).check();
 await pane.getByRole('checkbox',{name:'Browser tests',exact:true}).check();
 await pane.getByRole('button',{name:'提交回答',exact:true}).click();
 await expect.poll(async()=>(await app.request(`/api/sessions/${created.id}/chat`)).status).toBe('completed');
 await send('[plan]');
 await expect(pane.getByText('确认 Cursor 计划 · Cursor fixture plan',{exact:true})).toBeVisible();
 await pane.getByRole('button',{name:'执行计划',exact:true}).click();
 await expect.poll(async()=>(await app.request(`/api/sessions/${created.id}/chat`)).status).toBe('completed');
 await send('[hold]');await pane.getByRole('button',{name:'停止',exact:true}).click();
 await expect.poll(async()=>(await app.request(`/api/sessions/${created.id}/chat`)).status).toBe('interrupted');
 await pane.getByRole('button',{name:'更多对话操作',exact:true}).click();
 await expect(pane.getByRole('menuitem',{name:'从历史分叉',exact:true})).toHaveCount(0);
 await pane.getByRole('menuitem',{name:'重命名',exact:true}).click();
 await pane.getByRole('textbox',{name:'对话名称',exact:true}).fill('Cursor integration verified');
 await pane.getByRole('button',{name:'保存名称',exact:true}).click();
 await expect.poll(async()=>(await app.request('/api/sessions/search')).sessions.find(s=>s.id===created.id)?.name).toBe('Cursor integration verified');
 for(const width of [1440,760]){
  await page.setViewportSize({width,height:1000});
  await page.locator('.window-functions').click();
  await page.locator('.window-functions-menu [data-view="projects"]').click();
  await page.goBack();
  await expect(editor()).toBeVisible();
  if(process.env.NITRA_TEST_ARTIFACT_DIR)await page.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR,`${entry}-cursor-conversation-${width}.png`)});
 }
});

for(const entry of ['browser','desktop-chrome']) test(`${entry} forks an agy conversation and continues the copy`,{timeout:60000},async t=>{
 const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY),path.resolve('bin'));
 t.after(()=>app.close());
 const dir=path.dirname(app.repository);
 await writeFile(path.join(dir,'bin','agy'),`#!${process.execPath}\nprocess.argv.splice(2,0,${JSON.stringify(path.join(dir,'agy.json'))},'--fixture-agy');require(${JSON.stringify(path.resolve('scripts/fixtures/cursor-agent.cjs'))});`,{mode:0o700});
 const {session}=await app.request('/api/sessions/new','POST',{provider:'agy',project_id:app.project.id,cwd:app.repository,text:'Fork source text',request_id:'fork-source'});
 const base='/api/sessions/'+session.id;
 await expect.poll(async()=>(await app.request(base+'/chat')).status).toBe('completed');
 const browser=await chromium.launch({headless:true,executablePath:process.env.NITRA_BROWSER_EXECUTABLE});
 t.after(()=>browser.close());
 const context=await browser.newContext({viewport:{width:1240,height:860},locale:'zh-CN'});
 if(entry==='desktop-chrome')await context.addInitScript({content:(await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8'))+'("macos");'});
 const page=await context.newPage();await app.openWithProjectExpanded(page);
 const nav=page.locator('#workspaceSharedList');
 const row=id=>nav.locator(`[data-conversation-session="${id}"]`).first();
 const pane=page.locator('.workspace-page:visible');
 await row(session.id).click();
 await expect(pane.locator('[data-role=user]').getByText('Fork source text',{exact:true})).toBeVisible();
 await pane.getByRole('button',{name:'更多对话操作'}).click();
 await pane.getByRole('menuitem',{name:'从历史分叉'}).click();
 await expect(pane.getByLabel('分叉至哪一轮').locator('option')).toHaveCount(1);
 const [res]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(base+'/manage')),pane.getByRole('button',{name:'创建分叉对话'}).click()]);
 const child=(await res.json()).session;assert.ok(child);assert.notEqual(child.id,session.id);assert.equal(child.provider,'agy');
 await row(child.id).click();
 await expect(pane.locator('[data-role=user]').getByText('Fork source text',{exact:true})).toBeVisible();
 await pane.locator('textarea.aui-composer-input').fill('[hold] Child only');
 await pane.getByRole('button',{name:'发送消息',exact:true}).click();
 const childBase='/api/sessions/'+child.id;
 await expect.poll(async()=>(await app.request(childBase+'/chat')).status).toBe('running');
 const active=await app.request(childBase+'/chat');
 for(let i=0;i<2;i++) {
  await pane.locator('textarea.aui-composer-input').fill('Run the extra checks');
  const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(childBase+'/chat/steer')),pane.getByRole('button',{name:'发送消息',exact:true}).click()]);
  const {chat,accepted}=await response.json();
  assert.ok(accepted);assert.equal(chat.id,active.id);assert.equal(chat.busy,true);
  await expect(pane.locator('[data-role=user]').getByText('Run the extra checks',{exact:true})).toHaveCount(i+1);
 }
 await row(session.id).click();
 await row(child.id).click();
 await expect(pane.locator('[data-role=user]').getByText('Run the extra checks',{exact:true})).toHaveCount(2);
 await pane.getByRole('button',{name:'停止',exact:true}).click();
 await expect.poll(async()=>(await app.request(childBase+'/chat')).busy).toBe(false);
 assert.equal((await app.request(childBase+'/history')).entries.filter(e=>e.text==='Run the extra checks').length,2);
 await row(session.id).click();
 await expect(pane.getByText('[hold] Child only',{exact:true})).toHaveCount(0);
 assert.ok(!(await app.request(base+'/history')).entries.some(e=>e.text==='[hold] Child only'));
});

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
  await draft.locator('.draft-project-row button').first().click();
  await page.locator('.draft-project-menu button').filter({hasText:'Browser fixture'}).first().click();
  const provider = draft.locator('.chat-provider-bar');
  await provider.locator('button').click();
  await Promise.all([
    page.waitForResponse(r => r.url().includes('/api/agents/chat-options?provider=agy') && r.ok()),
    page.getByRole('menuitem',{name:'Antigravity'}).click(),
  ]);
  await expect(provider).toHaveText('Antigravity');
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

for (const entry of ['browser', 'desktop-chrome']) {
  test(`${entry} manages user instructions and inspects actual prompts`, {timeout:90000}, async t => {
    assert(process.env.NITRA_TEST_BINARY, 'Set NITRA_TEST_BINARY to the built Go executable.');
    const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
    t.after(() => app.close());
    const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
    t.after(() => browser.close());
    const context = await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
    if (entry === 'desktop-chrome') {
      const chrome = await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8');
      await context.addInitScript({content:chrome + '("macos");'});
    }
    const page = await context.newPage();
    await app.openWithProjectExpanded(page);
    await page.getByRole('button',{name:'设置',exact:true}).click();
    const settings=page.locator('#workspaceMainView');
    await settings.locator('[data-settings-section="settings-instructions"]').click();
    const text = settings.locator('#userAgentInstructions');
    await expect(text).toBeEnabled();
    await expect(text).toHaveValue('');
    await expect(settings.getByRole('checkbox',{name:'启用用户提示词'})).not.toBeChecked();
    await text.fill('Use concise answers.\n  Keep indentation.');
    await settings.getByRole('checkbox',{name:'启用用户提示词'}).check();
    await settings.getByRole('button',{name:'保存提示词',exact:true}).click();
    await expect.poll(async () => (await app.request('/api/settings/agent-instructions')).revision).toBe(1);
    // Another client writes first. Preserve this editor on a version conflict.
    await app.request('/api/settings/agent-instructions','PUT',{enabled:true,text:'Other window',revision:1});
    const instruction = 'Use concise answers.\n  Keep exact indentation.';
    await text.fill(instruction);
    await settings.getByRole('button',{name:'保存提示词',exact:true}).click();
    await expect(settings.getByRole('alert')).toContainText('其他窗口更新');
    await expect(text).toHaveValue(instruction);
    await settings.getByRole('button',{name:'读取最新版本',exact:true}).click();
    await expect(settings.getByRole('status').filter({hasText:'已读取最新版本'})).toBeVisible();
    await settings.getByRole('button',{name:'保存提示词',exact:true}).click();
    await expect.poll(async () => (await app.request('/api/settings/agent-instructions')).text).toBe(instruction);
    for (const width of [760,1440]) {
      await page.setViewportSize({width,height:900});
      await expect(text).toBeVisible();
      assert(await text.evaluate(node => node.getBoundingClientRect().width <= window.innerWidth));
    }
    const first = app.sessions[0].id;
    const nav = page.locator('#workspaceSharedList');
    await nav.locator(`[data-collection="project"] [data-conversation-session="${first}"]`).click();
    const pane = page.locator('.workspace-page:visible');
    await pane.getByRole('button',{name:'上下文与设置',exact:true}).click();
    await pane.getByRole('button',{name:'查看 Agent 提示词',exact:true}).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading',{name:'Nitra 发给 Agent 的内容'})).toBeVisible();
    await expect(dialog.locator('section[aria-label="用户提示词"]').first()).toContainText(instruction);
    await expect(dialog.locator('section[aria-label="Nitra 增强说明"]').first()).toContainText('request_user_input');
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await pane.getByRole('button',{name:'关闭设置',exact:true}).click();
    await pane.locator('textarea.aui-composer-input').fill('Inspect using the configured instructions');
    await pane.locator('.aui-composer-send').click();
    await expect.poll(async () => (await app.request(`/api/agent-prompts?session=${first}`)).calls.some(call => call.method === 'turn/start' && call.fragments.some(fragment => fragment.owner === 'user' && fragment.text === instruction))).toBe(true);
    await expect.poll(async () => (await app.request(`/api/sessions/${first}/chat`)).busy).toBe(false);
    await page.getByRole('button',{name:'设置',exact:true}).click();
    await settings.getByRole('button',{name:'清空',exact:true}).click();
    await settings.getByRole('button',{name:'保存提示词',exact:true}).click();
    await expect.poll(async () => (await app.request('/api/settings/agent-instructions')).enabled).toBe(false);
    await nav.locator(`[data-collection="project"] [data-conversation-session="${first}"]`).click();
    await pane.getByRole('button',{name:'上下文与设置',exact:true}).click();
    await pane.getByRole('button',{name:'查看 Agent 提示词',exact:true}).click();
    await expect(dialog.locator('section[aria-label="用户提示词"]').first()).toHaveText('用户提示词本次未添加');
    await expect(dialog).not.toContainText('获得授权后再操作');
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await pane.getByRole('button',{name:'关闭设置',exact:true}).click();
    await pane.locator('textarea.aui-composer-input').fill('Continue after clearing the instructions');
    await pane.locator('.aui-composer-send').click();
    await expect.poll(async () => (await app.request(`/api/agent-prompts?session=${first}`)).calls.filter(call => call.method === 'turn/start')[0]?.fragments.some(fragment => fragment.owner === 'user')).toBe(false);
    const log = await app.providerLog();
    assert(log.includes(instruction.replaceAll('\n','\\n')));
  });
}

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
  await app.openWithProjectExpanded(page);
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
  const file=pane.locator('.chat-change-file').filter({hasText:'example.txt'});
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
  await app.openWithProjectExpanded(page);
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

for (const entry of ['browser', 'desktop-chrome']) test(entry + ' saves an OpenAI key to Pi and OpenCode', async t => {
  assert(process.env.NITRA_TEST_BINARY);
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY);
  t.after(() => app.close());
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined});
  t.after(() => browser.close());
  const page = await browser.newPage({locale:'zh-CN',viewport:{width:1280,height:850}});
  if (entry === 'desktop-chrome') await page.addInitScript({content:(await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8'))+'("macos");'});
  await page.goto(app.url);
  await page.locator('.window-sidebar-footer [data-view="settings"]').click();
  await page.locator('[data-settings-section="settings-keys"]').click();
  await page.locator('.key-editor summary').click();
  const cli = path.resolve(app.repository,'../bin/opencode');
  await writeFile(cli, `#!/bin/sh
case "$2" in
  export) echo '[]' ;;
  import) cat > "$HOME/import.json" ;;
  switch) echo "$4" > "$HOME/active" ;;
  *) exit 1 ;;
esac
`, {mode:0o700});
  const provider = page.locator('#piProvider');
  await provider.fill('anthropic');
  await expect(page.locator('#openCodeSync')).toBeHidden();
  await provider.fill('openai');
  await expect(page.locator('#openCodeSync')).toBeChecked();
  const key = page.locator('#piKey');
  await expect(key).toHaveAttribute('type','password');
  await key.fill('fake-pi-test-key');
  const response = page.waitForResponse(r => r.url().includes('/api/settings/pi/api-key'));
  await page.locator('#piKeyForm button[type="submit"]').click();
  assert.deepEqual(await (await response).json(),{saved:true});
  await expect(key).toHaveValue('');
  await expect(page.locator('#piKeyStatus')).toContainText('openai');
  const file = path.resolve(app.repository,'../home/.pi/agent/auth.json');
  assert.equal(JSON.parse(await readFile(file,'utf8')).openai.key,'fake-pi-test-key');
  const [account] = JSON.parse(await readFile(path.resolve(app.repository,'../home/import.json'),'utf8'));
  assert.equal(account.integrationID,'openai');
  assert.deepEqual(account.value,{type:'key',key:'fake-pi-test-key'});
  assert.equal((await readFile(path.resolve(app.repository,'../home/active'),'utf8')).trim(),account.id);
  await page.locator('#openCodeSync').uncheck();
  await key.fill('fake-pi-only');
  await page.locator('#piKeyForm button[type="submit"]').click();
  await expect(key).toHaveValue('');
  assert.equal(JSON.parse(await readFile(file,'utf8')).openai.key,'fake-pi-only');
  assert.equal(JSON.parse(await readFile(path.resolve(app.repository,'../home/import.json'),'utf8'))[0].value.key,'fake-pi-test-key');
  await page.locator('#openCodeSync').check();
  await writeFile(cli,'#!/bin/sh\nexit 1\n');
  await key.fill('fake-partial');
  await page.locator('#piKeyForm button[type="submit"]').click();
  await expect(page.locator('#piKeyStatus')).toContainText('Pi 已保存');
  await expect(key).toHaveValue('');
  await page.locator('[data-settings-section="settings-general"]').click();
});


