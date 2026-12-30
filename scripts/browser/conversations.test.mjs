// Browser regression suite: conversations.test.mjs, sidebar-branch.test.mjs, sidebar-indent.test.mjs, sidebar-scroll.test.mjs, composer-activity.test.mjs, composer-drop.test.mjs, composer-menu.test.mjs, reading-send.test.mjs, dom-reuse.test.mjs
import {startBrowserApp} from "../fixtures/browser-app.mjs";
import {splitConversation} from "../fixtures/split-conversation.mjs";
import {chromium, expect, webkit} from "@playwright/test";
import assert from "node:assert/strict";
import {execFile, execFileSync} from "node:child_process";
import {mkdir, readFile, writeFile} from "node:fs/promises";
import path from "node:path";
import {test} from "node:test";
import {promisify} from "node:util";

test('conversation scrollbars appear independently and fade without reserving space', {timeout:60000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Set NITRA_TEST_BINARY to the built Go executable.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  for (let index = 0; index < 16; index++) {
    await app.request('/api/sessions/new', 'POST', {
      project_id:app.project.id, cwd:app.repository, request_id:`list-${index}`, text:`Sidebar conversation ${index}`, allow_shared:true,
    });
  }
  const [first, second] = app.sessions.map(session => session.id);
  for (const id of [first, second]) {
    await expect.poll(async () => (await app.request(`/api/sessions/${id}/chat`)).busy).toBe(false);
    const text = Array.from({length:60}, (_, line) => `Long saved message, line ${line + 1}`).join('\n');
    await app.request(`/api/sessions/${id}/chat`, 'POST', {text, request_id:`long-${id}`, allow_shared:true});
  }
  await expect.poll(async () => (await app.request(`/api/sessions/${first}/chat`)).busy).toBe(false);
  await app.request(`/api/sessions/${first}/chat`, 'POST', {text:'[hold]', request_id:'show-running-status', allow_shared:true});
  const browser = await chromium.launch({headless:true, args:['--disable-overlay-scrollbar'], ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:680}});
  await page.addInitScript(() => localStorage.setItem('workhub:conversation-list-mode:v1', 'recent'));
  const nav = page.locator('#workspaceSharedList');
  const list = nav.locator('#sessionBrowserList');
  const listBar = nav.locator('.overlay-scrollbar');
  const row = id => nav.locator(`[data-conversation-session="${id}"]`);
  const viewports = '[data-slot="aui_thread-viewport"]';
  const frames = page.locator('.workspace-page:visible');
  await page.goto(app.url);
  await page.locator('.floating-toolbar .sidebar-float-button').click();
  const running = row(first).locator('.session-browser-item-status');
  await expect(running).toHaveAttribute('data-state', 'running');
  await expect(running).toBeVisible();
  const stateBox = await running.boundingBox();
  const timeBox = await row(first).locator('time').boundingBox();
  assert(stateBox && timeBox);
  assert(timeBox.x - stateBox.x - stateBox.width <= 8);
  assert(Math.abs(timeBox.y + timeBox.height / 2 - stateBox.y - stateBox.height / 2) < 1);
  await row(first).click();
  await row(second).click({modifiers:['ControlOrMeta']});
  await expect(frames).toHaveCount(2);

  await page.mouse.move(500, 20);
  await expect(row(first)).toHaveAttribute('data-parallel-member','true');
  await expect(row(second)).toHaveAttribute('data-parallel-member','true');
  const selection = id => row(id).evaluate(node => [
    getComputedStyle(node).backgroundColor,
    getComputedStyle(node.querySelector('.session-browser-item-title')).color,
    getComputedStyle(node.querySelector('.session-browser-item-agent')).opacity,
  ]);
  await expect(row(second)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await selection(first))[0]).toBe('rgba(0, 0, 0, 0)');
  await expect.poll(async () => (await selection(second))[0]).not.toBe('rgba(0, 0, 0, 0)');
  assert.deepEqual((await selection(first)).slice(1), (await selection(second)).slice(1));

  const checkScroll = async (viewport, bar, delta, inactive, drag = false) => {
    const thumb = bar.locator(':scope > div');
    await expect.poll(() => viewport.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(100);
    await expect(thumb).toHaveCSS('opacity', '0');
    const dimensions = () => viewport.evaluate(node => [node.offsetWidth, node.clientWidth]);
    const before = await dimensions();
    assert.equal(before[0], before[1]);
    const position = () => viewport.evaluate(node => node.scrollTop);
    await viewport.hover({position:{x:35,y:140}});
    await expect(thumb).toHaveCSS('opacity', '0');
    for (const other of inactive) await expect(other).not.toHaveAttribute('data-visible');
    const previous = await position();
    const range = await viewport.evaluate(node => node.scrollHeight - node.clientHeight);
    await page.mouse.wheel(0, previous > range / 2 ? -delta : delta);
    await expect.poll(position).not.toBe(previous);
    await expect(bar).toHaveAttribute('data-visible', '');
    for (const other of inactive) await expect(other).not.toHaveAttribute('data-visible');
    assert.deepEqual(await dimensions(), before);
    if (drag) {
      const bounds = await thumb.boundingBox();
      assert(bounds);
      const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
      const start = await position();
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + (start > range / 2 ? -34 : 34), {steps:4});
      await page.mouse.up();
      await expect.poll(position).not.toBe(start);
      await viewport.hover({position:{x:35,y:140}});
    }
    await expect(thumb).toHaveCSS('opacity', '0');
    assert.deepEqual(await dimensions(), before);
  };
  const paneBars = [0, 1].map(index => frames.nth(index).locator('.chat-reading .overlay-scrollbar'));
  await checkScroll(list, listBar, 120, paneBars, true);
  for (let index = 0; index < 2; index++) {
    const pane = frames.nth(index);
    await checkScroll(pane.locator(viewports), paneBars[index], 250, [paneBars[1 - index], listBar]);
  }
  await app.release();
});

test('project groups can be dropped in gaps and keep their order after reload', {timeout:45000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Set NITRA_TEST_BINARY to the built Go executable.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const projectIDs = new Map([['Browser fixture', app.project.id]]);
  for (const name of ['Nitra', 'Zeta']) {
    const cwd = path.join(path.dirname(app.repository), name);
    execFileSync('git', ['clone', '--quiet', app.repository, cwd]);
    const project = await app.request('/api/projects', 'POST', {name, path:cwd});
    projectIDs.set(name, project.id);
    await app.request('/api/sessions/new', 'POST', {project_id:project.id,cwd,request_id:name,text:name,allow_shared:true});
  }
  // Repository discovery order can change with Git/status completion timing.
  // Exercise drag/drop from a known saved order, leaving the movement and
  // persistence assertions independent of that backend enumeration.
  await app.request('/api/settings/conversation-project-order', 'PUT', {
    order: ['Nitra', 'Browser fixture', 'Zeta'].map(name => JSON.stringify(['local', 'project', projectIDs.get(name)])),
  });
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  const nav = page.locator('#workspaceSharedList');
  const projects = nav.locator('[data-collection="project"]');
  const names = projects.locator('.session-workspace-name');
  const group = name => nav.locator(`[data-collection="project"][aria-label="${name}"]`);
  const zeta = group('Zeta').locator('[data-project-reorder]');
  await page.goto(app.url);
  await page.locator('.floating-toolbar .sidebar-float-button').click();
  await expect(names).toHaveText(['Nitra','Browser fixture','Zeta']);
  await group('Nitra').locator('.session-collection-toggle').click({modifiers:['Alt']});
  // Project headings arrive before their conversation inventories. Measuring
  // the gap while rows are still filling would drag to obsolete coordinates.
  await expect(group('Nitra').locator('[data-conversation-session]')).toHaveCount(1);
  await expect(group('Browser fixture').locator('[data-conversation-session]')).toHaveCount(2);
  await expect(group('Zeta').locator('[data-conversation-session]')).toHaveCount(1);
  await expect(nav.locator('#sessionBrowserList')).toHaveAttribute('aria-busy', 'false');
  const source = await zeta.boundingBox();
  const first = await group('Nitra').boundingBox();
  const second = await group('Browser fixture').boundingBox();
  assert(source && first && second);
  const gap = (first.y + first.height + second.y) / 2;
  const x = source.x + source.width / 2;
  await page.mouse.move(x, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, gap, {steps:8});
  await expect(group('Browser fixture')).toHaveAttribute('data-project-drop', 'before', {timeout:3000});
  const saved = page.waitForResponse(response => response.ok()
    && response.request().method() === 'PUT' && response.url().endsWith('/api/settings/conversation-project-order'));
  await page.mouse.up();
  await saved;
  await expect(names).toHaveText(['Nitra','Zeta','Browser fixture']);
  await expect(zeta).toHaveAttribute('aria-expanded','true');
  await expect(nav.locator('[data-project-drop], [data-project-dragging]')).toHaveCount(0);
  await page.reload();
  await expect(names).toHaveText(['Nitra','Zeta','Browser fixture']);
  await zeta.click();
  await expect(zeta).toHaveAttribute('aria-expanded','false');
});

for (const entry of ['browser', 'desktop-chrome']) test(`${entry} switches between chat, terminal and Codex Cloud in the creation form`, {timeout:90000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Set NITRA_TEST_BINARY to the built Go executable.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve('bin'));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1240,height:860},locale:'zh-CN'});
  if (entry === 'desktop-chrome') {
    const chrome = await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url), 'utf8');
    await context.addInitScript({content:chrome + '("windows");'});
  }
  await context.route('**/api/codex/cloud-environments', route => route.fulfill({json:[{id:'cloud-fixture',name:'Cloud fixture',shared:false}]}));
  const page = await context.newPage();
  await page.goto(app.url);
  await page.getByRole('button', {name:'新建对话',exact:true}).click();
  const surface = page.locator('.workspace-page:visible');
  const modes = surface.getByRole('group', {name:'对话形式',exact:true});
  const chat = modes.getByRole('button', {name:'对话',exact:true});
  const terminal = modes.getByRole('button', {name:'终端',exact:true});
  const cloud = modes.getByRole('button', {name:'Codex Cloud',exact:true});
  const environment = surface.getByLabel('云端环境', {exact:true});
  const directory = surface.locator('.draft-project-row');
  const editor = surface.locator('textarea.aui-composer-input');
  await expect(modes.getByRole('button')).toHaveText(['对话','终端','Codex Cloud']);
  await expect(chat).toHaveAttribute('aria-pressed','true');
  const providerBar = surface.locator('.aui-composer-root .chat-provider-bar');
  await expect(providerBar).toBeVisible();
  await directory.getByText('无项目').click();
  await expect(page.locator('.draft-project-menu')).toHaveCSS('background-color', /^rgb\(/);
  await page.locator('.draft-project-menu input').fill('Browser');
  await page.locator('.draft-project-menu input').press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(directory).toContainText('Browser fixture');
  await editor.fill('Keep this draft across creation modes');
  await providerBar.locator('button').click();
  await expect(page.locator('.chat-setting-options')).toHaveCSS('background-color', /^rgb\(/);
  await page.getByRole('menuitem',{name:'Cursor'}).click();
  await expect(providerBar).toHaveText('Cursor');
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue('Keep this draft across creation modes');
  for (const next of ['OpenCode','Pi']) {
    await editor.press('Control+Shift+A');
    await expect(providerBar).toHaveText(next);
  }
  await editor.press('Control+Shift+A');
  await expect(providerBar).toHaveText('Codex');
  await editor.press('Control+Shift+A');
  await expect(providerBar).toHaveText('Antigravity');
  await cloud.focus();
  await cloud.press('Enter');
  await expect(cloud).toBeFocused();
  await expect(cloud).toHaveAttribute('aria-pressed','true');
  await expect(directory).toBeHidden();
  await expect(providerBar).toHaveCount(0);
  await expect(editor).toHaveValue('');
  await editor.fill('Independent cloud draft');
  await environment.selectOption('cloud-fixture');
  await terminal.click();
  await expect(terminal).toHaveAttribute('aria-pressed','true');
  await expect(modes.getByRole('button')).toHaveText(['对话','终端','Codex Cloud']);
  await cloud.click();
  await expect(cloud).toHaveAttribute('aria-pressed','true');
  await expect(environment).toHaveValue('cloud-fixture');
  await expect(editor).toHaveValue('Independent cloud draft');
  await terminal.click();
  await expect(terminal).toHaveAttribute('aria-pressed','true');
  await chat.click();
  await expect(chat).toHaveAttribute('aria-pressed','true');
  await expect(directory).toBeVisible();
  await expect(directory).toContainText('Browser fixture');
  await expect(environment).toBeHidden();
  await expect(providerBar).toHaveText('Antigravity');
  await expect(editor).toHaveValue('Keep this draft across creation modes');
  await page.setViewportSize({width:375,height:780});
  const buttons = await modes.getByRole('button').all();
  const positions = await Promise.all(buttons.map(button => button.boundingBox()));
  assert(positions.every(position => position && position.y === positions[0]?.y && position.x + position.width <= 375));
  const narrowBar = await providerBar.boundingBox();
  assert(narrowBar && narrowBar.x >= 0 && narrowBar.x + narrowBar.width <= 375);
});

for (const entry of ['browser', 'desktop-chrome']) test(`${entry} uses shared directories without blocking confirmations`, {timeout:90000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Set NITRA_TEST_BINARY to the built Go executable.');
  // The picker filters system temporary directories out of the repository inventory.
  const fixtureRoot = path.resolve('bin');
  await mkdir(fixtureRoot, {recursive:true});
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), fixtureRoot);
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
  if (entry === 'desktop-chrome') {
    const chrome = await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url), 'utf8');
    await context.addInitScript({content:chrome + '("windows");'});
  }
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  for (let i = 0; i < 10; i++) {
    await promisify(execFile)('git', ['-C',app.repository,'worktree','add','-b',`picker-${i}`,`${app.repository}-${i}`]);
  }
  await expect.poll(async () => (await app.request('/api/state?refresh=1')).projects.find(p => p.id === app.project.id)?.worktrees.length).toBe(11);
  const busy = app.sessions[0].id;
  await expect.poll(async () => (await app.request(`/api/sessions/${busy}/chat`)).busy).toBe(false);
  await app.request(`/api/sessions/${busy}/chat`, 'POST', {text:'[hold]',request_id:'occupy-directory'});
  await page.goto(app.url);
  const openDraft = () => page.getByRole('button', {name:'新建对话',exact:true}).click();
  const draft = page.locator('.workspace-page:visible');
  const setup = draft.locator('.conversation-creation-setup');
  const choice = draft.locator('.draft-project-row button').first();
  const choose = async name => {
    await choice.click();
    await page.locator('.draft-project-menu button').filter({hasText:name}).first().click();
  };
  const worktree = draft.getByRole('checkbox', {name:'创建新 Worktree'});
  const notice = draft.locator('.session-creation-directory-conflict');
  const editor = draft.locator('textarea.aui-composer-input');
  const noModal = () => expect(draft.getByRole('dialog', {name:'共享工作目录'})).toHaveCount(0);

  await openDraft();
  await choose('Browser fixture');
  await expect(notice).toHaveCount(0);
  await expect(worktree).toHaveCount(0);
  await expect(notice.getByRole('checkbox')).toHaveCount(0);
  await noModal();
  for (const width of [1440, 760]) {
    await page.setViewportSize({width,height:900});
    await expect(choice).toContainText('Browser fixture');
    await expect(notice).toHaveCount(0);
    const artifacts = process.env.NITRA_TEST_ARTIFACT_DIR;
    if (artifacts) {
      await mkdir(artifacts, {recursive:true});
      await page.screenshot({path:path.join(artifacts, `${entry}-shared-directory-${width}.png`)});
    }
  }

  const firstDraft = 'Keep editing while choosing a worktree';
  await editor.fill(firstDraft);
  await choose('无项目');
  await expect(notice).toHaveCount(0);
  await choose('Browser fixture');
  await expect(notice).toHaveCount(0);
  await expect(editor).toHaveValue(firstDraft);
  const tree = draft.locator('.draft-project-row button').last();
  await tree.click();
  const menu = page.locator('.draft-project-menu');
  await expect(menu).toHaveAttribute('data-side','bottom');
  await expect(menu.locator('input')).toBeFocused();
  await menu.locator('input').fill('picker-9');
  await expect(menu.locator('button')).toHaveCount(1);
  await menu.locator('input').fill('');
  await expect(page.locator('.draft-project-menu')).toHaveCSS('background-color', /^rgb\(/);
  await page.getByRole('button',{name:'创建新 Worktree',exact:true}).click();
  await expect(worktree).toHaveCount(0);
  await expect(tree).toHaveText('新 Worktree');
  await tree.click();
  await menu.locator('button').filter({hasText:'main'}).first().click();
  await expect(tree).toHaveText('main');
  await tree.click();
  await menu.getByRole('button',{name:'创建新 Worktree'}).click();
  await expect(tree).toHaveText('新 Worktree');
  await expect(notice).toHaveCount(0);
  const creationTraffic = [];
  const relevantCreationRequest = request => /\/api\/(sessions\/new|projects\/[^/]+\/(git|worktrees))$/.test(new URL(request.url()).pathname);
  page.on('response', response => {
    if (relevantCreationRequest(response.request())) creationTraffic.push({path:new URL(response.url()).pathname, status:response.status()});
  });
  page.on('requestfailed', request => {
    if (relevantCreationRequest(request)) creationTraffic.push({path:new URL(request.url()).pathname, failure:request.failure()});
  });
  await expect(draft.locator('.aui-composer-send')).toBeEnabled();
  const worktreesURL = '**/api/projects/*/worktrees';
  await page.route(worktreesURL, route => route.fulfill({status:500,json:{error:'Worktree failed'}}), {times:1});
  await editor.press('Enter');
  await expect(draft.getByText("Worktree failed",{exact:true})).toBeVisible();
  await expect(editor).toHaveValue(firstDraft);
  await expect(tree).toHaveText('新 Worktree');
  await expect(draft.locator('.aui-composer-send')).toBeEnabled();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(worktreesURL, async route => { await gate; await route.continue(); }, {times:1});
  await draft.locator('.aui-composer-send').click();
  try {
    await expect(draft.getByText(firstDraft,{exact:true})).toBeVisible();
    await expect(draft.locator('.chat-run-status')).toContainText('正在准备工作目录…');
    await expect(setup).toBeHidden();
    assert(!creationTraffic.some(item => item.path.endsWith('/sessions/new')));
  } catch (error) {
    release();
    throw error;
  }
  const isolatedSend = page.waitForResponse(response => response.url().endsWith('/api/sessions/new'));
  release();
  const isolated = await isolatedSend.catch(async error => {
    t.diagnostic(JSON.stringify({creationTraffic, draft:await editor.inputValue(), worktree:await tree.innerText(), setup:await setup.innerText(), alerts:await draft.getByRole('alert').allTextContents()}));
    throw error;
  });
  assert(isolated.ok(), await isolated.text());
  assert.notEqual(isolated.request().postDataJSON().cwd, app.repository);
  assert.equal(isolated.request().postDataJSON().project_id, app.project.id);
  assert.equal(isolated.request().postDataJSON().allow_shared, undefined);
  await expect(draft.getByText('Reviewed the selected directory.', {exact:true})).toBeVisible();

  await openDraft();
  await choose('Browser fixture');
  await expect(notice).toHaveCount(0);
  await expect(worktree).toHaveCount(0);
  const message = 'Use the selected directory directly';
  await editor.fill(message);
  await expect(draft.locator('.aui-composer-send')).toBeEnabled();
  const sharedSend = page.waitForResponse(response => response.url().endsWith('/api/sessions/new'));
  await editor.press('Enter');
  const response = await sharedSend;
  assert(response.ok(), await response.text());
  const shared = response.request().postDataJSON();
  assert.equal(shared.cwd, app.repository);
  assert.equal(shared.allow_shared, undefined);
  assert.equal(shared.text, message);
  await expect(draft.getByText('Reviewed the selected directory.', {exact:true})).toBeVisible();
  await noModal();

  // An established conversation sends directly while another turn owns the cwd.
  const followUp = page.waitForResponse(response => /\/api\/sessions\/[^/]+\/chat$/.test(new URL(response.url()).pathname) && response.request().method() === 'POST');
  await editor.fill('Continue in the same directory');
  await editor.press('Enter');
  const continued = await followUp;
  assert(continued.ok(), await continued.text());
  assert.equal(continued.request().postDataJSON().allow_shared, undefined);
  await noModal();
  await app.release();
});

for (const entry of ['browser', 'desktop-chrome']) test(`${entry} preserves drafts, split panes and approvals through navigation and reconnect`, {timeout:120000}, async t => {
  const binary = process.env.NITRA_TEST_BINARY;
  assert(binary, 'Build Go after npm run build and set NITRA_TEST_BINARY to the executable.');
  const app = await startBrowserApp(path.resolve(binary));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1440,height:1000},locale:'zh-CN'});
  if (entry === 'desktop-chrome') {
    const chrome = await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url), 'utf8');
    await context.addInitScript({content:chrome + '("windows");'});
  }
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const screenshot = async size => {
    if (!process.env.NITRA_TEST_ARTIFACT_DIR) return;
    await mkdir(process.env.NITRA_TEST_ARTIFACT_DIR, {recursive:true});
    await page.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR, `${entry}-${size}.png`)});
  };
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const nav = page.locator('#workspaceSharedList');
  const row = id => nav.locator(`[data-collection="project"] [data-conversation-session="${id}"]`);
  const reader = id => page.locator(`.workspace-page[data-session-id="${id}"]`);
  async function pane(id) {
    await expect(reader(id).locator('textarea.aui-composer-input')).toBeVisible({timeout:15000});
    return reader(id);
  }
  const first = app.sessions[0].id, second = app.sessions[1].id;
  await app.openWithProjectExpanded(page);
  await expect(row(first)).toBeVisible();
  await page.getByRole('button', {name:'新建对话',exact:true}).click();
  const draft = page.locator('.workspace-page:visible');
  const setup = draft.locator('.conversation-creation-setup');
  const editor = draft.locator('textarea.aui-composer-input');
  const header = draft.locator('.conversation-surface-header');
  const message = 'Verify the first reply [hold]';
  await expect(setup.getByRole('heading', {name:'想完成什么？'})).toBeVisible();
  await expect(draft.locator('.draft-project-row')).toHaveText('无项目');
  let rejectSend;
  const rejected = new Promise(resolve => {rejectSend = resolve;});
  await page.route('**/api/sessions/new', async route => {
    await rejected;
    await route.fulfill({status:503,json:{error:'Fixture rejected the first send'}});
  }, {times:1});
  await editor.fill(message);
  await expect(draft.locator('.aui-composer-send')).toBeEnabled();
  try {
    await expect(editor).toHaveValue(message);
    await draft.locator('.aui-composer-send').click();
    await expect(draft.getByText(message, {exact:true})).toBeVisible();
    await expect(draft.locator('.chat-run-status')).toContainText('正在发送…');
    await expect(header.getByText('发送中', {exact:true})).toHaveCount(0);
    await expect(setup).toBeHidden();
    await expect(header.getByRole('button', {name:'选择工作目录'})).toHaveCount(0);
    await screenshot('first-send');
  } finally {
    rejectSend();
  }
  await expect(draft.getByRole('alert').filter({hasText:'Fixture rejected the first send'})).toBeVisible();
  await expect(editor).toHaveValue(message);
  await expect(setup).toBeVisible();

  const sending = page.waitForResponse(response => response.ok() && response.url().endsWith('/api/sessions/new'));
  await editor.press('Enter');
  await sending;
  await expect(draft.getByText(message, {exact:true})).toBeVisible();
  await expect(setup).toBeHidden();
  await expect(draft.getByText('Reviewed the selected directory.', {exact:true})).toHaveCount(0);
  const waitingHeader = await header.boundingBox();
  await app.release();
  await expect(draft.getByText('Reviewed the selected directory.', {exact:true})).toBeVisible();
  assert.equal((await header.boundingBox()).y, waitingHeader.y);
  await row(first).click();
  const a = await pane(first);
  await a.locator('textarea.aui-composer-input').fill('Keep the first draft');
  await row(second).click();
  const b = await pane(second);
  await b.locator('textarea.aui-composer-input').fill('Keep the second draft');
  await row(first).click();
  const firstEditor = (await pane(first)).locator('textarea.aui-composer-input');
  await expect(firstEditor).toHaveValue('Keep the first draft');
  await firstEditor.hover();
  const projectHeading = nav.locator('[data-collection="project"] .session-collection-heading');
  const projectName = projectHeading.locator('.session-workspace-name');
  const count = projectHeading.locator('.session-collection-count');
  const projectGroup = nav.locator('[data-collection="project"]');
  const projectRow = id => projectGroup.locator(`[data-conversation-session="${id}"]`);
  const timestamp = projectRow(second).locator('time');
  const agent = projectRow(second).getByRole('img', {name:'Codex',exact:true});
  const title = projectRow(second).locator('.session-browser-item-title');
  const rightEdge = async locator => {
    const box = await locator.boundingBox();
    assert(box);
    return box.x + box.width;
  };
  await expect(projectHeading.locator('.session-collection-actions')).toBeHidden();
  await expect(projectRow(second).locator('.session-browser-item-meta')).toHaveCount(0);
  await expect(projectGroup.locator('.parallel-list-add')).toHaveCount(0);
  await expect(count).toBeHidden();
  const restingTime = await timestamp.boundingBox();
  assert(restingTime);
  const rowStart = (await projectRow(second).boundingBox()).x;
  const titleStart = (await title.boundingBox()).x;
  assert((await agent.boundingBox()).x >= rowStart && await rightEdge(agent) < titleStart);
  const restingEdges = {project:await rightEdge(projectName), time:await rightEdge(timestamp), agent:await rightEdge(agent), title:await rightEdge(title)};
  await projectHeading.hover();
  assert.equal(await rightEdge(projectName), restingEdges.project);
  await projectRow(second).hover();
  await expect(timestamp).toHaveCSS('opacity','1');
  assert(await timestamp.evaluate(el => {
    const style = getComputedStyle(el);
    const probe = document.createElement('span');
    probe.style.color = 'var(--nitra-muted-ink)';
    el.append(probe);
    const matches = getComputedStyle(probe).color === style.color;
    probe.remove();
    return matches;
  }));
  assert.equal(await rightEdge(agent), restingEdges.agent);
  assert.equal(await rightEdge(title), restingEdges.title);
  assert.equal(await rightEdge(timestamp), restingEdges.time);
  await projectRow(second).click({modifiers:['ControlOrMeta']});
  const split = await pane(second);
  await expect(page.locator('.workspace-page:visible')).toHaveCount(2);
  await expect(split.locator('textarea.aui-composer-input')).toHaveValue('Keep the second draft');
  const activeHeader = page.locator('.workspace-page:visible[data-focused="true"]').locator('.conversation-surface-header');
  await expect(activeHeader).toHaveCSS('background-image', /^linear-gradient\(/);
  const inactiveHeader = page.locator('.workspace-page:visible[data-focused="false"]').locator('.conversation-surface-header');
  await expect(inactiveHeader).toHaveCSS('background-image', /^linear-gradient\(/);
  assert.equal(await inactiveHeader.evaluate(header => getComputedStyle(header).getPropertyValue('--conversation-header-tint').trim()), '');
  const initialGradient = await activeHeader.evaluate(header => getComputedStyle(header).backgroundImage);
  // The active panel uses its border and elevation, while headers share a scroll fade.
  const activePanel = page.locator('.workspace-page:visible[data-focused="true"]');
  const inactivePanel = page.locator('.workspace-page:visible[data-focused="false"]');
  await expect(activePanel).toHaveAttribute('data-panel-active','');
  await expect(inactivePanel).not.toHaveCSS('border-color', await activePanel.evaluate(el => getComputedStyle(el).borderColor));
  const initialTheme = await page.evaluate(() => window.NitraTheme.current());
  await page.evaluate(() => window.NitraTheme.apply({...window.NitraTheme.current(), mode:'dark'}));
  await expect(activeHeader).toHaveCSS('background-image', /^linear-gradient\(/);
  await expect(activeHeader).not.toHaveCSS('background-image', initialGradient);
  await page.evaluate(theme => window.NitraTheme.apply(theme), initialTheme);
  await expect(activeHeader).toHaveCSS('background-image', initialGradient);
  const firstFrame = await page.locator(`.workspace-page[data-session-id="${first}"]`).elementHandle();
  const secondFrame = await page.locator(`.workspace-page[data-session-id="${second}"]`).elementHandle();
  await page.locator('.window-functions').click();
  await page.locator('.window-functions-menu [data-view="projects"]').click();
  await expect(page.locator('#workspaceMainView')).toBeVisible();
  await expect(page.locator('#workspaceMainView').getByText('Browser fixture', {exact:true}).first()).toBeVisible();
  await row(second).click();
  // Returning from a primary page restores both retained readers.
  assert(await firstFrame.evaluate(frame => frame.isConnected));
  assert(await secondFrame.evaluate(frame => frame.isConnected));
  await expect(reader(first).locator('textarea.aui-composer-input')).toHaveValue('Keep the first draft');
  await expect(reader(second).locator('textarea.aui-composer-input')).toHaveValue('Keep the second draft');
  await expect(page.locator('.workspace-page:visible')).toHaveCount(2);
  assert(await firstFrame.evaluate(frame => frame.isConnected && !frame.hidden));
  assert(await secondFrame.evaluate(frame => frame.isConnected && !frame.hidden));
  await expect((await pane(first)).locator('textarea.aui-composer-input')).toHaveValue('Keep the first draft');
  // The backend is unchanged while the browser connection disappears.
  const failedSave = page.waitForEvent('requestfailed', {predicate:request => request.method() === 'POST' && request.url().includes('/api/conversation-drafts')});
  await context.setOffline(true);
  await split.locator('textarea.aui-composer-input').fill('Draft kept while offline');
  await failedSave;
  const recoveredSave = page.waitForResponse(response => response.ok() && response.request().method() === 'POST'
    && response.url().includes('/api/conversation-drafts') && response.request().postData()?.includes('Draft kept while offline'));
  await context.setOffline(false);
  await recoveredSave;
  await expect(split.locator('textarea.aui-composer-input')).toHaveValue('Draft kept while offline');
  await expect((await pane(first)).getByRole('alert').filter({hasText:/连接中断|状态读取失败|Failed to fetch/})).toHaveCount(0);
  await expect(split.getByRole('alert').filter({hasText:/连接中断|状态读取失败|Failed to fetch/})).toHaveCount(0);
  // Approval ownership stays with the original conversation while panes switch.
  await app.request(`/api/sessions/${second}/chat`, 'POST', {text:'[request-directory]',request_id:'browser-approval'});
  await page.locator('.window-functions').click();
  await page.locator('.window-functions-menu [data-view="projects"]').click();
  await row(second).click();
  const approvalPane = await pane(second);
  await approvalPane.locator('button[type="submit"]').filter({hasText:/允许|Allow|Accept/}).first().click({timeout:20000});
  await expect.poll(async () => (await app.request(`/api/sessions/${second}/chat`)).busy, {timeout:15000}).toBe(false);
  await expect(approvalPane.getByText('Reviewed the selected directory.', {exact:true})).toHaveCount(2);
  await expect(approvalPane.locator('textarea.aui-composer-input')).toHaveValue('Draft kept while offline');
  await screenshot('wide');
  // Shared foundation components are exercised through both real host entries.
  for (const width of [1440, 760]) {
    await page.setViewportSize({width,height:1000});
    const currentPane = await pane(second);
    const conversationHeader = currentPane.locator('.conversation-surface-header');
    const workingDetails = currentPane.locator('.chat-panel-actions > .chat-workspace-context > summary[aria-label="工作详情"]');
    const filesButton = currentPane.locator('.chat-panel-actions button[aria-label="文件"]');
    const workingPopover = currentPane.locator('.conversation-context-popover');
    await expect(conversationHeader).toHaveCSS('border-bottom-width', '0px');
    const messageEdge = () => currentPane.locator('.chat-reading').evaluate(thread => {
      const viewport = thread.querySelector('[data-slot="aui_thread-viewport"]');
      const header = thread.previousElementSibling;
      const headerBox = header.getBoundingClientRect();
      const overlap = headerBox.bottom - viewport.getBoundingClientRect().top;
      return {
        headerGradient: getComputedStyle(header).backgroundImage.startsWith('linear-gradient('),
        headerFades: /transparent|rgba\(0, 0, 0, 0\)/.test(getComputedStyle(header).backgroundImage),
        startsAtHeaderTop: overlap > 0 && Math.abs(overlap - headerBox.height) < 1,
        compensatesForOverlap: Math.abs(overlap - Number.parseFloat(getComputedStyle(viewport).paddingTop)) < 1,
      };
    });
    const fullHeader = {headerGradient:true, headerFades:true, startsAtHeaderTop:true, compensatesForOverlap:true};
    await expect.poll(messageEdge).toEqual(fullHeader);
    await expect(workingDetails).toBeVisible();
    await expect(filesButton).toHaveCount(0);
    await expect(conversationHeader.locator(".pane-split-control")).toHaveCount(0);
    await expect(workingDetails).toContainText('Browser fixture');
    await workingDetails.press('Enter');
    await expect(workingPopover).toBeVisible();
    assert.equal(Math.round(await rightEdge(conversationHeader) - await rightEdge(workingPopover)), 12);
    await workingDetails.press('Escape');
    await expect(workingPopover).toBeHidden();
    await expect(workingDetails).toBeFocused();
    if (width === 1440) {
      await conversationHeader.getByRole('button', {name:'更多对话操作'}).click();
      await currentPane.getByRole('menuitem', {name:'查找消息'}).click();
      const messageSearch = conversationHeader.getByRole('searchbox', {name:'查找对话内容'});
      await expect(messageSearch).toBeVisible();
      await expect.poll(messageEdge).toEqual(fullHeader);
      await messageSearch.press('Escape');
      await expect(messageSearch).toBeHidden();
      await expect.poll(messageEdge).toEqual(fullHeader);
    }
    await expect(page.locator('.window-history,.window-search-trigger,.window-utilities')).toHaveCount(0);
    const toolbar = await page.locator('.workhub-window-drag').boundingBox();
    const canvas = await page.locator('#workspacePages').boundingBox();
    assert(toolbar && canvas);
    assert.equal(canvas.y, 0);
    const navigator = page.locator('#workspaceSharedList');
    const sidebarMode = await page.locator('body').getAttribute('data-sidebar-mode');
    if (sidebarMode !== 'docked') {
      await expect(page.locator('.floating-toolbar')).toBeVisible();
      assert.equal(canvas.x,0);
      await expect(page.locator('#workspacePages')).not.toHaveAttribute('inert','');
    } else {
      const card = await navigator.boundingBox();
      assert.equal(toolbar.x,card.x+1);
      assert.equal(toolbar.y,card.y+1);
      assert.equal(canvas.x,card.width);
    }
    await page.locator('.window-functions').click();
    await page.locator('.window-functions-menu [data-view="projects"]').click();
    const projectPage = page.locator('#workspaceMainView');
    await projectPage.getByRole('button', {name:'添加项目',exact:true}).click();
    const dialog = projectPage.locator('#projectDialog');
    await expect(dialog).toBeVisible();
    const pathInput = dialog.locator('#projectPath');
    await expect(pathInput).toHaveAttribute('aria-describedby', 'projectPath-help');
    await expect(pathInput).toHaveAttribute('required', '');
    await expect(dialog.locator('#projectCloneURL')).toBeDisabled();
    if (process.env.NITRA_TEST_ARTIFACT_DIR) await page.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR, `${entry}-project-form-${width}.png`)});
    await dialog.getByRole('button', {name:'关闭',exact:true}).click();
    await expect(dialog).not.toBeVisible();
    await page.getByRole('button', {name:'设置',exact:true}).click();
    const settings=page.locator('#workspaceMainView');
    await expect(settings.locator('#appearanceTitle')).toBeVisible();
    await expect(settings.locator('#languageSelect')).toBeVisible();
    if (process.env.NITRA_TEST_ARTIFACT_DIR) await page.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR, `${entry}-settings-${width}.png`)});
    await page.locator('.window-sidebar-settings').click();
    await expect((await pane(second)).locator('textarea.aui-composer-input')).toHaveValue('Draft kept while offline');
  }
  await page.setViewportSize({width:760,height:900});
  await expect(approvalPane.locator('textarea.aui-composer-input')).toBeVisible();
  await screenshot('narrow');

  await page.setViewportSize({width:1440,height:1000});
  // Assistant now has a persistent primary page. A round trip keeps the active split intact.
  await page.locator('.window-nav-item[data-view="assistant"]').click();
  await expect(page.locator('#workspaceMainView .nitra-assistant-shell textarea.aui-composer-input')).toBeVisible();
  await row(second).click();
  await expect((await pane(second)).locator('textarea.aui-composer-input')).toHaveValue('Draft kept while offline');
  assert.deepEqual(errors, []);
});

for (const entry of ['browser', 'desktop-chrome']) test(`${entry} Bot uses shared conversation controls`, {timeout:120000}, async t => {
  const binary = process.env.NITRA_TEST_BINARY;
  assert(binary, 'Build Go after npm run build and set NITRA_TEST_BINARY to the executable.');
  const app = await startBrowserApp(path.resolve(binary));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1440,height:1000},locale:'zh-CN'});
  if (entry === 'desktop-chrome') {
    const chrome = await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url), 'utf8');
    await context.addInitScript({content:chrome + '("windows");'});
  }
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const screenshot = async size => {
    if (!process.env.NITRA_TEST_ARTIFACT_DIR) return;
    await mkdir(process.env.NITRA_TEST_ARTIFACT_DIR, {recursive:true});
    await page.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR, `${entry}-${size}.png`)});
  };
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const nav = page.locator('#workspaceSharedList');
  const row = id => nav.locator(`[data-collection="project"] [data-conversation-session="${id}"]`);
  await app.openWithProjectExpanded(page);
  await row(app.sessions[0].id).click();
  await expect(page.locator('.workspace-page:visible .aui-composer-input')).toBeVisible();
  await page.locator('.window-nav-item[data-view="assistant"]').click();
  const bot = page.locator('#workspaceMainView .nitra-assistant-shell');
  const editor = bot.locator('.aui-composer-input');
  await expect(editor).toBeVisible();
  await bot.getByRole('button',{name:'新话题',exact:true}).last().click();
  await expect(bot.locator('.nitra-assistant-divider')).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(bot.getByText('有什么可以帮你？')).toBeVisible();
  await screenshot('empty');
  await page.route('**/api/assistant/messages', route => route.fulfill({status:409,json:{error:'Bot unavailable'}}));
  await editor.fill('Test draft');
  await editor.press('Shift+Enter');
  await editor.pressSequentially('second line');
  await editor.press('Enter');
  await expect(bot.getByRole('alert')).toContainText('Bot unavailable');
  await expect(editor).toHaveValue('Test draft\nsecond line');
  await page.route('**/api/assistant/messages', route => route.fulfill({status:202,json:{
    user_item:{id:9001,kind:'user_message',content:route.request().postDataJSON().text,payload:{}},
    reply_item:{id:9002,kind:'assistant_reply',content:'',payload:{}},
    live:{busy:true,active_item_id:9002,stream_text:'**Working** on [project](#/projects/fixture)'},
  }}));
  await bot.locator('.aui-composer-send').click();
  await expect(bot.locator('.aui-user-message-content')).toContainText('second line');
  await expect(bot.locator('.nitra-assistant-deep-link')).toHaveText('project');
  await expect(bot.locator('.aui-composer-cancel')).toBeVisible();
  for (const width of [1440,760]) {
    await page.setViewportSize({width,height:850});
    await expect(bot.locator('.aui-composer-cancel')).toBeInViewport();
    await expect(bot.locator('.aui-composer-root select')).toHaveCount(2);
    await screenshot('bot-'+width);
  }
  await row(app.sessions[0].id).click();
  await expect(page.locator('.workspace-page:visible .aui-composer-input')).toBeVisible();
  assert.deepEqual(errors, []);
});

test('Bot commits one topic on retry and keeps the composer while inspecting personal memory', {timeout:60000}, async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:1000},locale:'zh-CN'});
  await page.goto(app.url);
  await page.locator('.window-nav-item[data-view=assistant]').click();
  const bot = page.locator('.nitra-assistant-shell');
  const composer = bot.locator('.aui-composer-input');
  const provider = bot.locator('[data-agent-picker]');
  await provider.click();
  await page.keyboard.press('c');
  await page.keyboard.press('u');
  await page.keyboard.press('Enter');
  await expect(provider).toHaveValue('cursor');
  await expect(bot.getByRole('combobox',{name:'模型'}).locator('option[value="fixture-model"]')).toHaveCount(1);
  await composer.fill('Review progress');
  await composer.press('Enter');
  await expect(bot.getByText('Cursor fixture completed the request.')).toBeVisible();
  await composer.fill('Review tests');
  await bot.getByRole('button',{name:'更多操作'}).click();
  await page.getByRole('button',{name:'记忆管理'}).click();
  await expect(bot.locator('.nitra-assistant-drawer')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(composer).toHaveValue('Review tests');
  const topic = bot.locator('.nitra-assistant-controls').getByRole('button',{name:'新话题'});
  await topic.click();
  await topic.click();
  await expect(composer).toHaveValue('');
  await expect(bot.locator('.aui-user-message-content')).toHaveCount(0);
  await composer.fill('Review tests');
  const requestIds = [];
  page.on('request', request => {
    if (request.url().endsWith('/api/assistant/messages')) requestIds.push(request.postDataJSON().request_id);
  });
  await page.route('**/api/assistant/messages',r=>r.fulfill({status:409,json:{error:'busy'}}),{times:1});
  await composer.press('Enter');
  await expect(bot.getByRole('alert')).toContainText('busy');
  await expect(composer).toHaveValue('Review tests');

  await composer.press('Enter');
  await expect(bot.locator('.aui-user-message-content')).toHaveCount(1);
  await expect(bot.locator('.topic-pending')).toHaveCount(0);
  assert.ok(requestIds[0]);
  assert.deepEqual(requestIds, [requestIds[0], requestIds[0]]);
  await expect(bot.getByText('Cursor fixture completed the request.')).toBeVisible();
  assert.equal((await app.request('/api/assistant/topics')).items.length,2);
  await bot.getByRole('button',{name:'历史话题'}).click();
  const search=page.getByRole('searchbox',{name:'搜索话题'});
  await search.fill('progress');
  await expect(page.locator('.bot-history-row')).toHaveCount(1);
  await search.press('Enter');
  await expect(composer).toHaveValue('Review tests');
  await expect(bot.locator('.aui-user-message-content')).toHaveText('Review progress');
  const savedId=await page.evaluate(()=>localStorage.getItem('nitra.bot.last'));
  await expect.poll(async()=>(await app.request('/api/assistant/topics')).last).toBe(Number(savedId));
  await expect.poll(async()=>(await app.request('/api/conversation-drafts?key=nitra.bot.'+savedId))?.text).toBe('Review tests');
  await page.evaluate(()=>localStorage.clear());
  await page.reload();
  await page.locator('.window-nav-item[data-view=assistant]').click();
  await expect(composer).toHaveValue('Review tests');
});

for (const entry of ['browser', 'desktop-chrome']) test(entry + ' shows the root branch beneath the project name', async t => {
  assert(process.env.NITRA_TEST_BINARY, "Set NITRA_TEST_BINARY to the built Go executable.");
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY);
  t.after(() => app.close());
  const browser = await (process.env.NITRA_WEBKIT ? webkit : chromium).launch(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {});
  t.after(() => browser.close());
  const page = await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:1000}});
  if (entry === 'desktop-chrome') await page.addInitScript({content:(await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8'))+'("macos");'});
  const nowSec = Math.floor(Date.now() / 1000);
  const sessions = Array.from({length:14}, (_, i) => ({
    ...app.sessions[0], id:i ? 'indent-'+i : app.sessions[0].id,
    name:'A long conversation name that should truncate cleanly '+i,
    primary_project_id:app.project.id, provider:i===1?'codex-cloud':'codex', updated_at:nowSec-i,
  }));
  sessions.push({id:'independent-entry',name:'Unbound session',provider:'codex',cwd:'/tmp/independent-entry',updated_at:nowSec-20});
  await page.route('**/api/sessions?*', route => route.fulfill({json:{sessions}}));
  await page.goto(app.url);
  await page.locator('.floating-toolbar .sidebar-float-button').click();
  const nav = page.locator('#workspaceSharedList');
  const list = nav.locator('#sessionBrowserList');
  const project = list.locator('[data-collection="project"]').first();
  const toggle = project.locator('.session-collection-toggle');
  await expect(toggle).toBeVisible();
  const toggles = list.locator('.session-collection-toggle');
  await expect(toggles).toHaveCount(3);
  const divider = page.locator('.sidebar-list-divider');
  const expanded = list.locator('[aria-expanded="true"].session-collection-toggle');
  await expect(expanded).toHaveCount(0);
  const appsBox = await page.locator('.window-functions').boundingBox();
  const dividerBox = await divider.boundingBox();
  const listBox = await list.boundingBox();
  assert.equal(dividerBox.y, appsBox.y + appsBox.height);
  assert.equal(dividerBox.height, 16);
  assert.equal(listBox.y, dividerBox.y + dividerBox.height);
  const groupButton = divider.getByRole('button');
  await page.mouse.move(0, 0);
  await expect(groupButton).toHaveCSS('opacity','0');
  await divider.hover();
  await expect(groupButton).toHaveCSS('opacity','1');
  await expect(groupButton.locator('.lucide-chevron-right')).toBeVisible();
  await divider.getByRole('button',{name:'全部展开'}).click();
  await expect(expanded).toHaveCount(3);
  await expect(groupButton.locator('.lucide-chevron-down')).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(groupButton).toHaveCSS('opacity','0');
  await page.locator('.window-functions').focus();
  await page.keyboard.press(process.env.NITRA_WEBKIT ? 'Alt+Tab' : 'Tab');
  await expect(groupButton).toBeFocused();
  await expect(groupButton).toHaveCSS('opacity','1');
  await divider.getByRole('button',{name:'全部收起'}).press('Enter');
  await expect(expanded).toHaveCount(0);
  await toggle.click();
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-expanded','true');
  await expect(list.locator('[aria-expanded="true"].session-collection-toggle')).toHaveCount(1);
  const cloud = list.locator('[data-collection="cloud"] .session-collection-toggle');
  await cloud.click();
  await page.getByRole('button',{name:'全部收起'}).click();
  await page.reload();
  await expect(toggles).toHaveCount(3);
  await expect(list.locator('.session-browser-item')).toHaveCount(0);
  await toggle.click();
  if (process.env.NITRA_TEST_ARTIFACT_DIR) {
    await mkdir(process.env.NITRA_TEST_ARTIFACT_DIR, {recursive:true});
    await nav.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR, 'groups-'+entry+'.png')});
  }
  const branch = toggle.locator('.session-project-branch');
  await expect(branch).toHaveText('main');
  const icon = toggle.locator('.project-icon');
  await expect(icon).toHaveCSS('width', '20px');
  await expect(icon.locator('svg')).toHaveCSS('width', '16px');
  await expect(icon.locator('svg')).toHaveAttribute('stroke-width', '1.6');
  await expect(list.locator('[data-collection="cloud"] .lucide-cloud')).toBeVisible();
  await expect(list.locator('[data-collection="independent"] .lucide-inbox')).toBeVisible();
  const before = await icon.boundingBox();
  const navigationIcon = await page.locator('.window-destinations .window-nav-item :is(img,svg)').first().boundingBox();
  assert.equal(before.x + before.width / 2, navigationIcon.x + navigationIcon.width / 2);
  const name = await toggle.locator('.session-workspace-name').boundingBox();
  for (const kind of ['cloud', 'independent']) {
    const group = list.locator(`[data-collection="${kind}"]`).first();
    assert.equal((await group.locator('.project-icon').boundingBox()).x, before.x);
    assert.equal((await group.locator('.session-workspace-name').boundingBox()).x, name.x);
  }
  await expect(list.locator('[data-collection="cloud"]').first()).toHaveCSS('margin-top', '12px');
  const shape = await icon.locator('svg').getAttribute('class');
  await toggle.hover();
  await expect(toggle.locator('.project-icon svg')).toHaveAttribute('class', shape);
  assert.deepEqual(await icon.boundingBox(), before);
  await expect(project.locator('.lucide-panels-top-left')).toBeVisible();
  await expect(project.locator('.lucide-square-pen')).toBeVisible();
  const fontSize = locator => locator.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  assert(await fontSize(branch) < await fontSize(project.locator('.session-browser-item-title').first()));
  await toggle.click();
  await expect(branch).toBeVisible();
  await toggle.click();
  const rows = project.locator('.session-browser-item');
  await expect(rows).toHaveCount(5);
  await project.locator('[data-conversation-group-more]').click();
  await expect(rows).toHaveCount(10);
  await rows.first().click();
  await expect(rows.first()).toHaveAttribute('aria-pressed','true');
  await expect(branch).toHaveText('main');
  await expect(icon.locator('.lucide-folder-open')).toBeVisible();
  await toggle.click();
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-expanded','false');
  await expect(project.locator('.session-browser-item')).toHaveCount(0);
  await page.locator('.workspace-shared-list-resize').dblclick();
  await page.locator('.window-conversations-trigger').click();
  await expect(page.locator('.sidebar-conversation-popover .session-project-branch')).toHaveText('main');
});

for (const entry of ['browser', 'desktop-chrome']) test(entry + ' indents only child conversations', async t => {
  assert(process.env.NITRA_TEST_BINARY, "Set NITRA_TEST_BINARY to the built Go executable.");
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY);
  t.after(() => app.close());
  const browser = await (process.env.NITRA_WEBKIT ? webkit : chromium).launch(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {});
  t.after(() => browser.close());
  const page = await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:1000}});
  if (entry === 'desktop-chrome') await page.addInitScript({content:(await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8'))+'("macos");'});
  const nowSec = Math.floor(Date.now() / 1000);
  const sessions = Array.from({length:14}, (_, i) => ({
    ...app.sessions[0], id:i ? 'indent-'+i : app.sessions[0].id,
    name:'A long conversation name that should truncate cleanly '+i,
    primary_project_id:app.project.id, provider:i===1?'codex-cloud':'codex', updated_at:nowSec-i,
  }));
  sessions.push({id:'independent-entry',name:'Unbound session',provider:'codex',cwd:'/tmp/independent-entry',updated_at:nowSec-20});
  await page.route('**/api/sessions?*', route => route.fulfill({json:{sessions}}));
  let statuses = ['running','running','waiting','failed'];
  await page.route('**/api/runs?lifecycle=1', route => route.fulfill({json:statuses.map((status,index) => ({
    kind:'task', id:String(index), session:app.sessions[0].id, title:'Build', status, started:nowSec,
  }))}));
  await page.goto(app.url);
  await page.locator('.floating-toolbar .sidebar-float-button').click();
  const nav = page.locator('#workspaceSharedList');
  const list = nav.locator('#sessionBrowserList');
  const project = list.locator('[data-collection="project"]').first();
  const toggle = project.locator('.session-collection-toggle');
  await expect(toggle).toBeVisible();
  await toggle.click();
  await list.locator('[data-collection="cloud"] .session-collection-toggle').click();
  const grid = page.locator('.window-functions');
  const menu = page.locator('.window-functions-menu');
  const dock = page.locator('.run-dock .rc-dock');
  const compose = page.locator('.window-conversation-actions [aria-label="新建对话"]');
  await expect(dock.locator('[aria-hidden=true]:not(svg)')).toHaveText('2');
  await expect(dock).toHaveAttribute('data-status','failed');
  await expect(dock).toHaveAttribute('aria-label',/运行中心.*2.*待处理 2.*失败 1/);
  const composeBox = await compose.boundingBox();
  const runBox = await dock.boundingBox();
  assert.equal((await grid.boundingBox()).y,runBox.y + runBox.height);
  await expect(page.locator('.window-sidebar-toggle')).toHaveCount(0);
  await expect(page.locator('.sidebar-list-divider [aria-label="全部收起"]')).toBeVisible();
  const transparent = 'rgba(0, 0, 0, 0)';
  const heading = project.locator('.session-collection-heading');
  for (const target of [compose, heading, heading.locator('.session-collection-actions button').first(), project.locator('.session-browser-item:not([aria-pressed="true"])').first()]) {
    await target.hover();
    await expect(target).not.toHaveCSS('background-color', transparent);
  }
  const before = await nav.boundingBox();
  await grid.focus();
  await grid.hover();
  await expect(menu).toBeVisible();
  await expect(grid).toBeFocused();
  await menu.locator('[data-view="projects"]').hover();
  await page.mouse.move(900,175);
  await expect(menu).toBeHidden();
  await grid.click();
  await expect(menu.getByRole('menuitem')).toHaveCount(2);
  assert.deepEqual(await nav.boundingBox(), before);
  await page.mouse.click(900,175);
  await expect(menu).toBeHidden();
  await grid.press('ArrowDown');
  await expect(menu.locator('[data-view="projects"]')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.locator('[data-view="issues"]')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(grid).toBeFocused();
  for (const [next, status] of [[['waiting'],'waiting'],[[],null]]) {
    statuses = next;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect.poll(() => dock.getAttribute('data-status')).toBe(status);
    await expect(dock.locator('[aria-hidden=true]:not(svg)')).toHaveCount(0);
    assert.deepEqual(await compose.boundingBox(), composeBox);
  }
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded','false');
  const recent = list.locator('[data-collection="recent"]');
  await expect(list.locator('[data-sidebar-section]')).toHaveCount(0);
  await expect(recent).toHaveCount(0);
  await toggle.click();
  await expect(project.locator('.session-browser-item').first()).toBeVisible();
  if (process.env.NITRA_TEST_ARTIFACT_DIR) {
    await page.mouse.move(500,300);
    await nav.screenshot({path:process.env.NITRA_TEST_ARTIFACT_DIR+'/sidebar-'+entry+'.png'});
  }
  const left = locator => locator.first().evaluate(el => el.getBoundingClientRect().left);
  const start = await left(toggle.locator('.project-icon'));
  const titleStart = start + 4 + 12 + 6;
  assert.equal(await left(list.locator('[data-collection="cloud"] .project-icon')), start);
  for (const group of ['project','cloud']) {
    const section = list.locator(`[data-collection="${group}"]`).first();
    assert.equal(await left(section.locator('.session-browser-item-heading')), start + 4);
    assert.equal(await left(section.locator('.session-browser-item-title')), titleStart);
    if (group === 'project') {
      const more = section.locator('.session-workspace-preview button').first();
      assert.equal(await more.evaluate(el => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft)), titleStart);
    }
  }
  await page.setViewportSize({width:1100,height:500});
  const projectRow = project.locator('.session-browser-item').first();
  await expect(list.locator('[data-conversation-session="'+app.sessions[0].id+'"]')).toHaveCount(1);
  await projectRow.evaluate(row => row.scrollIntoView({block:'center'}));
  const top = await list.evaluate(node => node.scrollTop);
  await projectRow.click();
  await expect(project.locator('.session-browser-item').first()).toHaveAttribute('aria-pressed','true');
  await expect(projectRow).toBeInViewport();
  await expect(projectRow).not.toHaveCSS('background-color', transparent);
  const title = projectRow.locator('.session-browser-item-title');
  await expect(title).toHaveAttribute('title', sessions[0].name);
  await expect(title).toHaveCSS('text-overflow', 'ellipsis');
  assert.equal(await projectRow.evaluate(row => getComputedStyle(row).paddingRight), '4px');
  assert.equal(await list.evaluate(node => node.scrollTop), top);
  await page.setViewportSize({width:1440,height:1000});
  const assistant = page.locator('.window-destinations [data-view="assistant"]');
  await assistant.click();
  await page.mouse.move(500,300);
  await expect(assistant).toHaveAttribute('aria-current','page');
  await expect(assistant).not.toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  await page.getByRole('button', {name:'新建对话',exact:true}).click();
  await expect(page.locator('.workspace-page:visible').locator('.conversation-creation-setup')).toBeVisible();
  await projectRow.click();
  await expect(project.locator('.session-browser-item').first()).toHaveAttribute('aria-pressed','true');
  await page.locator('.workspace-shared-list-resize').dblclick();
  const checkList=async mode=>{
    await expect(page.locator('.rail-project')).toHaveCount(0);
    const trigger=page.locator('.window-conversations-trigger');
    await expect(trigger).toBeVisible();
    await trigger.click();
    const groups=page.locator('.sidebar-conversation-popover .session-browser-group');
    await expect(groups).toHaveCount(3);
    assert.deepEqual(await groups.evaluateAll(nodes=>nodes.map(n=>n.dataset.collection)),['project','cloud','independent']);
    await expect(groups.first().locator('.project-icon')).toBeVisible();
    await page.mouse.move(900,500);
    if(process.env.NITRA_TEST_ARTIFACT_DIR) await page.screenshot({animations:'disabled',path:process.env.NITRA_TEST_ARTIFACT_DIR+'/'+mode+'-'+entry+'.png'});
    await page.keyboard.press('Escape');
    await expect(groups).toHaveCount(0);
  };
  await checkList('floating');
  const bar=page.locator('.floating-toolbar');
  const bot=bar.locator('[data-view=assistant]');
  const conversations=bar.locator('.window-conversations-trigger');
  const moveFirst=async (from,to,cancel=false)=>{
    const a=await from.boundingBox(), b=await to.boundingBox();
    await page.mouse.move(a.x+18,a.y+18);
    await page.mouse.down();
    await page.mouse.move(b.x+18,b.y+3,{steps:8});
    await expect(page.locator('.toolbar-drop-line')).toBeVisible();
    if(cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(page.locator('.toolbar-drop-line')).toHaveCount(0);
    await expect(page.locator('.sidebar-conversation-popover')).toHaveCount(0);
  };
  const first=async()=>bar.locator('.window-utility-button').evaluateAll(nodes=>
    nodes.sort((a,b)=>a.getBoundingClientRect().top-b.getBoundingClientRect().top)[0].getAttribute('aria-label'));
  await moveFirst(conversations,bot,true);
  assert.equal(await first(),await bot.getAttribute('aria-label'));
  await moveFirst(conversations,bot);
  await expect.poll(first).toBe('对话列表');
  await page.locator('.sidebar-float-button').click();
  await page.locator('.sidebar-float-button').click();
  await expect.poll(first).toBe('对话列表');
  await checkList('restored');
  await moveFirst(bot,conversations);
  await page.reload();
  await expect(bot).toBeVisible();
  await expect.poll(first).toBe(await bot.getAttribute('aria-label'));
  assert.ok((await conversations.boundingBox()).y < (await bar.locator('.rc-dock').boundingBox()).y);
  await page.setViewportSize({width:1100,height:620});
  await checkList('short');
});

// Layout and scroll clamping are browser behavior; fixed-height jsdom fixtures
// cannot catch visible rows being evicted or windows oscillating in tall views.
test('sidebar scrolling retains visible rows through batch loading and window shifts', {timeout:90000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Set NITRA_TEST_BINARY to the built Go executable.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const browser = await (process.env.NITRA_WEBKIT ? webkit : chromium).launch({headless:true, ...(!process.env.NITRA_WEBKIT && process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const state = await app.request('/api/state');
  for (const scenario of [
    {mode:'grouped', height:1600, projects:1},
    {mode:'grouped', height:900, projects:24},
    {mode:'recent', height:900, projects:1},
  ]) {
    const page = await browser.newPage({viewport:{width:1440,height:scenario.height}});
    await page.addInitScript(({projectID, mode}) => {
      localStorage.setItem('workhub:conversation-list-mode:v1', mode);
      localStorage.setItem('workhub:conversation-view:v1:' + JSON.stringify(['local','all','','','']), JSON.stringify({groupLimits:{[JSON.stringify(['local','project',projectID])]:1000}}));
    }, {projectID:app.project.id, mode:scenario.mode});
    const projects = Array.from({length:scenario.projects}, (_, index) => index === 0 ? state.projects[0] : {
      ...state.projects[0], id:`project-${index}`, name:`Project ${index}`, path:`${app.repository}-${index}`,
      worktrees:[{path:`${app.repository}-${index}`, branch:'main', dirty:0}],
    });
    const sessions = Array.from({length:180}, (_, index) => {
      const project = projects[index % projects.length];
      return {...app.sessions[0], id:index ? `scroll-${index}` : app.sessions[0].id, name:`Scroll conversation ${index}`, primary_project_id:project.id,
        cwd:scenario.projects === 1 || index % 3 ? project.path : `${project.path}/worktree`, updated_at:1795900000 - index, chat_status:'idle'};
    });
    await page.addInitScript(ids => localStorage.setItem('workhub:sidebar-expanded-groups:v1',
      JSON.stringify(ids.map(id => JSON.stringify(['local','project',id])))), projects.map(project => project.id));
    await page.route('**/api/state', route => route.fulfill({json:{...state, projects}}));
    await page.route('**/api/sessions?*', route => route.fulfill({json:{sessions}}));
    await page.goto(app.url);
    await page.locator('.floating-toolbar .sidebar-float-button').click();
    const nav = page.locator('#workspaceSharedList');
    const list = nav.locator('#sessionBrowserList');
    await expect(list.locator('[data-conversation-session]').first()).toBeVisible();
    const samples = await list.evaluate(async list => {
      const frames = async count => {for(let i=0;i<count;i++) await new Promise(requestAnimationFrame);};
      const problems = [];
      for (const direction of [1, -1]) for (let step=0;step<130;step++) {
        list.scrollTop += direction * 55;
        const bounds = list.getBoundingClientRect();
        const visible = [...list.querySelectorAll('[data-conversation-list-row]')].filter(row => {const rect=row.getBoundingClientRect(); return rect.bottom > bounds.top && rect.top < bounds.bottom;});
        const anchors = [visible[0], visible.at(-1)].filter(Boolean).map(row => ({key:row.dataset.conversationListRow, top:row.getBoundingClientRect().top}));
        const start = list.dataset.windowStart;
        await frames(2);
        for (const {key, top} of anchors) {
          const next = [...list.querySelectorAll('[data-conversation-list-row]')].find(row => row.dataset.conversationListRow === key);
          if (!next || Math.abs(next.getBoundingClientRect().top - top) > 1) problems.push({direction,step,key,start,end:list.dataset.windowStart,shift:next ? next.getBoundingClientRect().top-top : 'removed'});
        }
      }
      return problems;
    });
    assert(Number(await list.getAttribute('data-loaded-count')) > 100, 'exercise multiple window shifts');
    assert.deepEqual(samples, [], `${JSON.stringify(scenario)}: batch changes must retain visible anchors`);
    await expect(list.locator('[data-conversation-session]').first()).toBeVisible();
    await expect.poll(() => list.evaluate(node => node.scrollTop)).toBe(0);
    await page.close();
  }
});

for (const entry of ['browser','desktop-chrome']) test(`${entry} composer activity follows pane focus and saved appearance`, {timeout:90000}, async t => {
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY);
  t.after(()=>app.close());
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE});
  t.after(()=>browser.close());
  const context = await browser.newContext({viewport:{width:1680,height:1050},locale:'zh-CN'});
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  if (entry==='desktop-chrome') await page.addInitScript({content:(await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8'))+'("macos");'});
  await page.goto(app.url);
  const open = async()=> {
    await page.locator('.window-sidebar-settings').click();
    await page.locator('[data-settings-section="settings-general"]').click();
  };
  await open();
  const settings = page.locator('.settings-activity');
  const previews = settings.locator('canvas');
  await expect(previews).toHaveCount(1);
  await previews.scrollIntoViewIfNeeded();
  await expect.poll(()=>previews.evaluateAll(nodes=>nodes.every(el=>el.getContext('2d').getImageData(0,0,el.width,el.height).data.some(x=>x)))).toBe(true);
  await page.locator('#colorThemeGroup label:has([value=dark])').click();
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme','dark');
  await expect(page.locator('#appearanceStatus')).toHaveText('已保存');
  await settings.locator('.activity-options label').last().click();
  await settings.locator('#activity-speed').press('ArrowRight');
  await settings.locator('#activity-brightness').press('ArrowLeft');
  const toggle = settings.getByRole('switch');
  await toggle.click();
  await expect(previews).toHaveCount(0);
  await toggle.click();
  await expect(settings.locator('[role=status]').first()).toHaveText('已保存');
  await page.goto(app.url);
  await open();
  await expect(settings.locator('input[value=wave]')).toBeChecked();
  await expect(settings.locator('#activity-speed')).toHaveValue('0.8');
  await expect(settings.locator('#activity-brightness')).toHaveValue('60');
  await settings.getByRole('button',{name:'恢复默认设置'}).click();
  await expect(settings.locator('[role=status]').first()).toHaveText('已保存');
  await app.openWithProjectExpanded(page);
  await page.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const panes = page.locator('.workspace-conversation-pane:visible');
  const active = page.locator('.workspace-conversation-pane[data-workspace-focused]:visible');
  for (let i=1;i<=3;i++) {
    if (i>1) await splitConversation(panes.first(),i===2?'向右分屏':'向下分屏');
    await expect(panes).toHaveCount(i);
    if(i>1) {
      await active.locator(".draft-project-row button").first().click();
      await page.locator(".draft-project-menu").getByText("无项目").click();
    }
    const editor = active.locator('textarea.aui-composer-input');
    await editor.fill('[hold] '+i);
    await active.locator(".aui-composer-send").click();
    await expect(active.locator(".chat-run-status[data-running]")).toHaveCount(1);
    await expect(panes.locator('.composer-activity')).toHaveCount(i);
    await expect(active.locator('.composer-activity > span')).toHaveCSS('opacity','1');
    await expect.poll(()=>panes.locator('.composer-activity > span').evaluateAll(nodes=>nodes.filter(el=>getComputedStyle(el).opacity==='0.5').length)).toBe(i-1);
  }
  await panes.first().locator('[data-role=user]').first().click();
  await expect(panes.first().locator('.composer-activity > span')).toHaveCSS('opacity','1');
  const canvas = await panes.first().locator('.composer-activity canvas').elementHandle();
  await panes.first().locator('textarea.aui-composer-input').fill('first\nsecond\nthird\nfourth');
  await expect.poll(()=>canvas.evaluate(el=>el.isConnected && el.height>130)).toBe(true);
  const other = await page.context().newPage();
  await other.goto(app.url);
  await other.locator('.window-sidebar-settings').click();
  await other.locator('[data-settings-section="settings-general"]').click();
  const live = other.locator('.settings-activity');
  await live.locator('.activity-options label').nth(1).click();
  await expect(page.locator('.workspace-conversation-pane .composer-activity[data-effect=breathe]')).toHaveCount(3);
  await live.getByRole('switch').click();
  await expect(page.locator('.composer-activity')).toHaveCount(0);
});

for (const entry of ['browser', 'desktop-chrome']) test(`${entry} composer previews pasted images`, {timeout:60000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Set NITRA_TEST_BINARY to the built Go executable.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const browser = await (process.env.NITRA_WEBKIT ? webkit : chromium).launch({headless:true, ...(!process.env.NITRA_WEBKIT && process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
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
  await editor.evaluate(async node => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    canvas.getContext('2d').fillRect(0, 0, 320, 180);
    const png = await new Promise(resolve => canvas.toBlob(resolve));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([png], 'image.png', {type:'image/png'}));
    node.dispatchEvent(new ClipboardEvent('paste', {bubbles:true, cancelable:true, clipboardData}));
  });
  const tile = reader.locator('.aui-attachment-tile');
  const preview = page.locator('.aui-attachment-preview img');
  const checkPreview = async () => {
    await expect(tile.locator('img')).toBeVisible();
    await tile.click({position:{x:10,y:30}});
    await expect(preview).toHaveJSProperty('naturalWidth', 320);
    await expect(preview).toHaveCSS('opacity', '1');
    await page.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
  };
  await checkPreview();
  await page.setViewportSize({width:900,height:700});
  await page.locator('.window-sidebar-settings').click();
  await expect(page.locator('#workspaceMainView')).toBeVisible();
  await page.locator('.window-sidebar-settings').click();
  await checkPreview();
});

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

test('composer discovery follows agent selection and keeps pane menus independent', {timeout:90000}, async t=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.NITRA_BROWSER_EXECUTABLE})
  t.after(()=>browser.close())
  for(const desktop of [false,true]){
    // Each host starts with its own saved provider preference.
    const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY))
    t.after(()=>app.close())
    const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}})
    page.setDefaultTimeout(8000)
    page.on("pageerror",error=>t.diagnostic(error.message))
    if(desktop) await page.addInitScript({content:await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8')+'("macos");'})
    await page.route(/\/api\/(agents|codex)\/chat-options/,route=>{
      const provider=new URL(route.request().url()).searchParams.get("provider")||"codex"
      return route.fulfill({json:{provider,models:[],composer:{skills:provider==="codex",modes:["default","inspect-"+provider],commands:[{name:"sample-"+provider,description:"Fixture"}]}}})
    })
    await page.route(/\/api\/codex\/composer-skills/,route=>route.fulfill({json:[{name:"fixture-skill",description:"Fixture"}]}))
    await app.openWithProjectExpanded(page)
    await page.getByRole("button",{name:"新建对话",exact:true}).click()
    const frame=page.locator(".workspace-page:visible")
    const input=frame.locator("textarea.aui-composer-input")
    const menu=frame.locator(".session-context-suggestion")
    const provider = frame.locator(".chat-provider-bar")
    const chooseAgent = async name => {
      await provider.locator("button").click()
      await page.getByRole("menuitem",{name,exact:true}).click()
      await expect(provider).toHaveText(name)
    }
    await chooseAgent("Codex")
    await input.fill("/inspect")
    await expect(menu).toContainText("/inspect-codex")
    await expect(menu).toHaveCSS("background-color",/^rgb\(/)
    await input.press("Escape")
    await expect(menu).toHaveCount(0)
    await input.fill("/inspect-codex")
    await input.press("Enter")
    await expect(input).toHaveValue("")
    await expect(frame.locator(".chat-settings-trigger")).toContainText("inspect-codex")
    await input.fill("mail@example.org")
    await expect(menu).toHaveCount(0)
    await input.fill("@fixture-skill")
    await expect(menu).toContainText("$fixture-skill")
    await expect(menu).toHaveCSS("background-color",/^rgb\(/)
    await input.press("Enter")
    await expect(input).toHaveValue("$fixture-skill ")
    await chooseAgent("Antigravity")
    await input.fill("/sample")
    await expect(menu).toContainText("/sample-agy")
    await expect(menu).not.toContainText("codex")
    await input.press("Tab")
    await expect(input).toHaveValue("/sample-agy ")
    await input.fill("@")
    await expect(menu).toContainText("项目与目录")
    const labelOffset=await menu.getByRole("option").first().evaluate(row=>row.querySelector("span").getBoundingClientRect().left-row.getBoundingClientRect().left)
    expect(labelOffset).toBeLessThan(48)
    expect(await menu.getByRole("option").count()).toBeLessThanOrEqual(7)
    expect((await menu.boundingBox()).width).toBeLessThanOrEqual(440)
    await expect(menu).not.toContainText("$fixture-skill")
    await expect(input).toHaveAttribute("aria-controls",await menu.getAttribute("id"))
    await input.press("ArrowDown")
    const second=menu.getByRole("option").nth(1)
    await expect(second).toHaveAttribute("aria-selected","true")
    await expect(input).toHaveAttribute("aria-activedescendant",await second.getAttribute("id"))
    await input.press("ArrowUp")
    await input.press("Tab")
    await expect(menu).toContainText("@Browser fixture")
    await input.press("Tab")
    await expect(input).toHaveValue("@Browser fixture ")
    await chooseAgent("Cursor")
    await input.fill("/sample")
    await expect(menu).toContainText("/sample-cursor")
    await expect(menu).not.toContainText("/sample-agy")
    await input.fill("/settings")
    await expect(menu).toBeVisible()
    const nav=await page.locator("#workspaceSharedList").count()?page.locator("#workspaceSharedList"):page
    await nav.locator('[data-conversation-session="'+app.sessions[0].id+'"]').first().click({modifiers:["Meta"]})
    await expect(page.locator('.workspace-page:visible')).toHaveCount(2)
    for(const pane of await page.locator('.workspace-page:visible').all()){
      await expect(pane.locator(".session-context-suggestion")).toHaveCount(0)
    }
    await page.close()
  }
})

test('saved Codex composer routes supported commands to RPCs and discovers references', {timeout:90000},async t=>{
  const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY))
  t.after(()=>app.close())
  const browser=await chromium.launch({headless:true,executablePath:process.env.NITRA_BROWSER_EXECUTABLE})
  t.after(()=>browser.close())
  for(let i=0;i<5;i++) await writeFile(path.join(app.repository,`changed-${i}.ts`),"export {}")
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}})
  await app.openWithProjectExpanded(page)
  const nav=await page.locator("#workspaceSharedList").count()?page.locator("#workspaceSharedList"):page
  const id=app.sessions[0].id
  await nav.locator('[data-conversation-session="'+id+'"]').first().click()
  const frame=page.locator('.workspace-page:visible')
  const input=frame.locator('textarea.aui-composer-input')
  const menu=frame.locator('.session-context-suggestion')
  await input.fill("@")
  await expect(menu).toContainText("输入关键词搜索更多引用")
  await menu.getByText("最近使用",{exact:true}).click()
  await expect(menu.getByRole("option").filter({hasText:"改动文件"})).toHaveCount(3)
  await expect(menu).not.toContainText(/DemoPlugin|DemoResource|README.md/)
  await menu.getByText("返回",{exact:true}).click()
  await expect(menu).toContainText("文件与改动")
  await input.fill("@changed-4.ts")
  await expect(menu.getByRole("option").first()).toContainText("changed-4.ts")
  await input.press("Tab")
  await expect(input).toHaveValue("`changed-4.ts` ")
  for(const [name,reference] of [['DemoPlugin','[@DemoPlugin](plugin://demo@local) '],['DemoResource','MCP `docs` · `docs://guide` ']]){
    await input.fill('@'+name)
    await expect(menu).toContainText(name)
    await menu.getByText(name,{exact:true}).click()
    if(name==='DemoResource') await frame.getByRole('button',{name:'仅插入引用'}).click()
    await expect(input).toHaveValue(reference)
  }
  const calls=async()=> (await app.providerLog()).trim().split('\n').map(line=>JSON.parse(line)).filter(c=>c.params?.threadId===id)
  expect((await calls()).some(c=>c.rpc==='mcpServer/resource/read')).toBe(false)
  await input.fill('Use @DemoTemplate')
  await menu.getByText('DemoTemplate',{exact:true}).click()
  const modal=frame.getByRole('dialog',{name:'DemoTemplate'})
  const read=modal.getByRole('button',{name:'读取并预览'})
  await modal.getByLabel('page').fill('fail')
  await read.click()
  await expect(modal.getByRole('alert')).toBeVisible()
  await modal.getByLabel('page').fill('a/b')
  await modal.getByLabel('lang').fill('zh CN')
  await read.click()
  await expect(modal.locator('pre')).toContainText('<script>example</script>')
  await expect(modal.locator('script')).toHaveCount(0)
  await expect(modal.locator('code')).toContainText('docs://guide/a%2Fb?lang=zh%20CN')
  await modal.getByLabel('page').fill('intro')
  await expect(modal.locator('pre')).toHaveCount(0)
  await read.click()
  await modal.getByRole('button',{name:'插入预览文字'}).click()
  await expect(input).toHaveValue(/docs:\/\/guide\/intro.*\n> Example content\n> <script>/)
  await input.fill('@DemoResource')
  await menu.getByText('DemoResource',{exact:true}).click()
  await frame.getByRole('button',{name:'读取并预览'}).click()
  await expect(frame.getByRole('dialog',{name:'DemoResource'}).locator('pre')).toContainText('Example content')
  await page.keyboard.press('Escape')
  await expect(input).toHaveValue('@DemoResource')
  const starts=async()=> (await calls()).filter(c=>c.rpc==='turn/start').length
  const before=await starts()
  for(const [name,method] of [['goal','thread/goal/get'],['compact','thread/compact/start'],['review','review/start']]){
    await input.fill('/'+name)
    await expect(menu).toContainText('/'+name)
    await input.press('Tab')
    await expect(input).toHaveValue('/'+name+' ')
    await input.press('Enter')
    await expect.poll(async()=> (await calls()).some(c=>c.rpc===method)).toBe(true)
    await expect.poll(async()=> (await app.request('/api/sessions/'+id+'/chat')).status).toBe('completed')
    await expect(input).toHaveValue('')
  }
  expect(await starts()).toBe(before)
})

test('assistant-ui recalls prompts and sends the selected quote as literal context', {timeout:60000},async t=>{
  const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY))
  t.after(()=>app.close())
  const browser=await chromium.launch({headless:true,executablePath:process.env.NITRA_BROWSER_EXECUTABLE})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1440,height:900}})
  page.setDefaultTimeout(8000)
  await app.openWithProjectExpanded(page)
  const id=app.sessions[0].id
  await page.locator('[data-conversation-session="'+id+'"]').first().click()
  const frame=page.locator('.workspace-page:visible')
  const input=frame.locator('textarea.aui-composer-input')
  const message=frame.locator(".aui-user-message-content").first()
  await expect(message).toContainText("First conversation")
  await input.press("ArrowUp")
  await expect(input).toHaveValue("First conversation")
  await input.press("ArrowDown")
  await expect(input).toHaveValue("")
  await message.evaluate(element=>{
    const range=document.createRange()
    range.selectNodeContents(element)
    window.getSelection().removeAllRanges()
    window.getSelection().addRange(range)
  })
  await page.locator(".nitra-quote-toolbar button").click()
  await expect(frame.locator(".nitra-composer-quote")).toContainText("First conversation")
  await input.fill("Explain")
  const sent=page.waitForRequest(r=>r.method()==="POST"&&new URL(r.url()).pathname.endsWith("/chat"))
  await input.press("Enter")
  expect((await sent).postDataJSON().text).toBe("> First conversation\n\nExplain")
  await expect(frame.locator(".nitra-message-quote").first()).toHaveText("First conversation")
})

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
  await app.openWithProjectExpanded(page);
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

for (const entry of ['browser', 'desktop-chrome']) test(`${entry} reuses unchanged project DOM and resource renders`, {timeout:60000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build frontend and Go before running this test.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const worktree = path.join(path.dirname(app.repository), 'retained-worktree');
  await promisify(execFile)('git', ['-C',app.repository,'worktree','add','-b','feature/retention',worktree]);
  await expect.poll(async () => (await app.request('/api/state?refresh=1')).projects.find(project => project.id === app.project.id)?.worktrees.length).toBe(2);
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1440,height:900}, locale:'zh-CN'});
  if (entry === 'desktop-chrome') {
    const chrome = await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url), 'utf8');
    await context.addInitScript({content:chrome + '("macos");'});
  }
  const page = await context.newPage();
  await app.openWithProjectExpanded(page);
  const nav = page.locator('#workspaceSharedList');
  await nav.locator(`[data-collection="project"] [data-conversation-session="${app.sessions[0].id}"]`).click();
  const conversation = page.locator('.workspace-conversation-pane').first();
  const editor = conversation.locator('textarea.aui-composer-input');
  await editor.fill('Retain this draft during project refreshes');
  await page.locator('.window-functions').click();
  await page.locator('.window-functions-menu [data-view="projects"]').click();
  const resource = page.locator('#workspaceMainView');
  const project = resource.locator(`[data-action="select-project"][data-id="${app.project.id}"]`);
  await expect(project).toBeVisible();
  await project.focus();
  const original = await project.elementHandle();
  const filters = await resource.locator('.project-filters').elementHandle();
  for (let index=0; index<5; index++) await page.evaluate(()=>new Promise(resolve=>{
    window.dispatchEvent(new Event("resize"));
    requestAnimationFrame(()=>requestAnimationFrame(resolve));
  }));
  assert(await original.evaluate(row=>row.isConnected && row.ownerDocument.activeElement===row));
  assert(await filters.evaluate(node=>node.isConnected));
  await project.click();
  await expect(resource.locator('#projectDetail')).toBeVisible();
  await expect(editor).toHaveValue('Retain this draft during project refreshes');
  const heading=await resource.locator('.project-detail-heading').elementHandle();
  const filePane=await resource.locator('#projectFilesPane').elementHandle();
  await writeFile(path.join(app.repository, 'README.md'), 'Changed primary checkout\n');
  await resource.locator(".project-more > summary").click();
  await resource.locator('[data-action="project-refresh"]:visible').first().click();
  await expect(resource.locator('.matrix-line[data-selected=true] [data-action=directory-changes]')).toContainText('1');
  for (const node of [heading,filePane]) assert(await node.evaluate(el=>el.isConnected));
  await resource.locator('.directory-table [data-action="project-directory-select"]').filter({hasText:'feature/retention'}).click();
  await expect(resource.locator('[data-directory-path]')).toHaveAttribute('data-directory-path',worktree);
  await nav.locator(`[data-collection="project"] [data-conversation-session="${app.sessions[0].id}"]`).click();
  await expect(editor).toBeVisible();
  await expect(editor).toHaveValue('Retain this draft during project refreshes');
  await conversation.locator('.chat-workspace-context > summary').click();
  await conversation.locator('.session-dir-quick-action').first().click();
  await expect(page.locator('#workspaceRightPanel')).toBeVisible();
  const resourceRenders = await page.evaluate(async () => {
    window.dispatchEvent(new Event('resize'));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const engine = window.WorkHubLayout.rightPanel, render = engine.render;
    let renders = 0;
    engine.render = (...args) => {renders++; return render(...args);};
    try {
      for (let index = 0; index < 5; index++) {
        window.dispatchEvent(new Event('resize'));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }
      return renders;
    } finally {engine.render = render;}
  });
  assert.equal(resourceRenders, 0, 'unchanged layout messages must not rerender the resource subtree');
  t.diagnostic(JSON.stringify({resourceRenders}));
});



for (const entry of ['browser', 'desktop-chrome']) test(entry + ' fits project paths and uses the theme send color', {timeout:60000}, async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:1000},locale:'zh-CN'});
  if (entry === 'desktop-chrome') {
    const chrome = await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url), 'utf8');
    await page.addInitScript({content:chrome + '("macos");'});
  }
  await app.openWithProjectExpanded(page);
  const open = id => page.locator(`#workspaceSharedList [data-collection="project"] [data-conversation-session="${id}"]`).click();
  const [first, second] = app.sessions;
  await open(first.id);
  const pane = page.locator(`.workspace-page[data-session-id="${first.id}"]`);
  const editor = pane.locator('textarea.aui-composer-input');
  await editor.fill('[path-table]');
  const send = pane.locator('.aui-composer-send');
  await expect(send).toBeEnabled();
  const primary = await send.evaluate(el => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--nitra-primary)';
    el.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  await expect(send).toHaveCSS('background-color', primary);
  await send.click();
  const code = pane.locator('.aui-md-table td code');
  await expect(code).toBeVisible();
  await open(second.id);
  await expect(editor).toBeHidden();
  await open(first.id);
  await expect(code).toBeVisible();
  const lines = () => code.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects().length;
  });
  await expect.poll(lines).toBe(1);
  const handle = pane.locator('.aui-md-column-resize').last();
  for (let i = 0; i < 20; i++) await handle.press('Shift+ArrowLeft');
  await expect.poll(lines).toBeGreaterThan(1);
  await handle.press('Home');
  await expect.poll(lines).toBe(1);
});

for (const entry of ['browser', 'desktop-chrome']) test(entry + ' loads relative Markdown images in tables after navigation', {timeout:60000}, async t => {
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY);
  t.after(() => app.close());
  await mkdir(path.join(app.repository, 'shots'), {recursive:true});
  await writeFile(path.join(app.repository, 'shots/browser-light.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1cAAAAASUVORK5CYII=', 'base64'));
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1680,height:1050},locale:'zh-CN'});
  if (entry === 'desktop-chrome') await page.addInitScript({content:await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url),'utf8')+'("macos");'});
  page.setDefaultTimeout(5000);
  const requests = [];
  page.on('request', r => { if (r.url().includes('/shots/')) requests.push(r.url()); });
  await app.openWithProjectExpanded(page);
  const [first, second] = app.sessions;
  const open = session => page.locator(`#workspaceSharedList [data-conversation-session="${session.id}"]`).first().click();
  await open(first);
  const pane = page.locator('.workspace-conversation-pane:visible').first();
  await pane.locator('textarea.aui-composer-input').fill('[image-table]');
  await pane.locator('.aui-composer-send').click();
  const image = pane.locator('td img[alt="Light"]');
  await expect(image).toHaveJSProperty('naturalWidth', 1);
  await open(second);
  await expect(image).toHaveCount(0);
  await open(first);
  await expect(image).toHaveJSProperty('naturalWidth', 1);
  await page.reload();
  await open(first);
  await splitConversation(pane);
  await expect(page.locator('.workspace-conversation-pane:visible')).toHaveCount(2);
  await expect(image).toHaveJSProperty('naturalWidth', 1);
  assert.deepEqual(requests, []);
});

for (const entry of ['browser','desktop-chrome']) test(`${entry} conversation checkout actions reuse project controls`, {timeout:60000}, async t=>{
  const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  const browser=await chromium.launch({headless:true,executablePath:process.env.NITRA_BROWSER_EXECUTABLE});
  t.after(async()=>{await browser.close(); await app.close()});
  execFileSync('git',['-C',app.repository,'branch','topic/test']);
  await writeFile(path.join(app.repository,'README.md'),'Conversation edits');
  const reference=path.join(path.dirname(app.repository),'read-only');
  execFileSync('git',['clone','--quiet',app.repository,reference]);
  const second=await app.request('/api/projects','POST',{name:'Reference',path:reference});
  await writeFile(path.join(reference,'README.md'),'Read only edits');
  await app.request('/api/sessions/'+app.sessions[0].id+'/bindings','POST',{project_id:second.id,directory:reference,access:'read'});
  await app.request('/api/state?refresh=1');
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
  if(entry==='desktop-chrome') await page.addInitScript({content:await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8')+'("macos");'});
  await app.openWithProjectExpanded(page);
  await page.locator(`#workspaceSharedList [data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const chat=page.locator('.workspace-conversation-pane').first();
  const draft=chat.locator('textarea.aui-composer-input');
  await draft.fill('keep this draft');
  const details=chat.locator('.chat-workspace-context');
  await details.locator('> summary').click();
  const readOnly=details.locator('.session-dir-item').filter({hasText:'Reference'});
  await expect(readOnly.locator('.session-dir-quick-action[title="查看改动"]')).toBeVisible();
  await expect(readOnly.locator('[data-git-section=branches]')).toHaveCount(0);
  const trigger=details.locator('[data-git-section=branches]');
  await expect(trigger).toHaveText('main',{timeout:10000});
  await trigger.click();
  const picker=details.locator('.branch-picker');
  await expect(picker.locator('[title=main]').first()).toBeVisible();
  if(process.env.NITRA_PICKER_SCREENSHOTS) await page.screenshot({path:path.join(process.env.NITRA_PICKER_SCREENSHOTS,entry+'-conversation.png')});
  await picker.locator('input').press('Escape');
  await expect(picker).toBeHidden();
  await expect(trigger).toBeVisible();
  await trigger.click();
  await picker.locator('input').fill('topic/test');
  await picker.locator('[title="topic/test"]').click();
  await picker.locator('[data-git-section=create]').click();
  const resource=page.locator('#workspaceRightPanel');
  await expect(resource.locator('#gitBranchSource')).toHaveValue('refs/heads/topic/test',{timeout:10000});
  await expect(resource.locator('.git-path')).toHaveText(app.repository);
  await resource.locator('#gitDialog .close-dialog').first().click();
  await resource.getByRole('tab').first().press('Escape');
  await expect(resource).toBeHidden();
  await page.setViewportSize({width:940,height:760});
  await details.locator('> summary').click();
  await details.locator('.session-dir-quick-action[title="查看改动"]').first().click();
  await expect(resource.locator('.commit-editor')).toBeVisible({timeout:10000});
  await expect(resource.locator('.commit-file')).toContainText('README.md');
  await expect(draft).toHaveValue('keep this draft');
});

for (const entry of ['browser', 'desktop-chrome']) test(entry+' Bot topic controls preserve drafts and isolate the reader', {timeout:90000}, async t=>{
  const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(()=>app.close());
  const browser=await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE||undefined});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1200,height:800},locale:'zh-CN'});
  if(entry==='desktop-chrome')await page.addInitScript({content:(await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8'))+'("windows");'});
  page.setDefaultTimeout(10000);
  await app.openWithProjectExpanded(page);
  await page.locator('.window-nav-item[data-view=assistant]').click();
  const bot=page.locator('#workspaceMainView .nitra-assistant-shell');
  const editor=bot.locator('textarea.aui-composer-input');
  const action=name=>page.getByRole('button',{name,exact:true});
  const shot=async label=>{
    if(process.env.NITRA_TEST_ARTIFACT_DIR)await page.screenshot({animations:'disabled',path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR,entry+'-'+label+'.png')});
  };
  await editor.fill('私有测试 A');
  await editor.dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true,keyCode:229});
  await expect(editor).toHaveValue('私有测试 A');
  await editor.press('Enter');
  await expect(bot.getByText('Reviewed the selected directory.')).toBeVisible();
  await bot.locator('.nitra-assistant-identity button').dblclick();
  const dialog=page.locator('dialog.bot-delegation-dialog');
  await dialog.locator('input').fill('重命名后的话题');
  await dialog.getByRole('button',{name:'确认'}).click();
  await expect(bot.locator('.nitra-assistant-identity')).toContainText('重命名后的话题');
  await bot.locator('.nitra-assistant-identity button').click();
  await action('固定话题').click();
  await editor.fill('A 的草稿');
  await bot.locator('.nitra-assistant-controls').getByRole('button',{name:'新话题'}).click();
  await expect(editor).toHaveValue('');
  await action('添加引用').click();
  await action('引用项目').click();
  await page.locator('.bot-references button').first().click();
  await expect(bot.locator('.bot-ref-tags button')).toHaveCount(1);
  await bot.locator('.bot-ref-tags button').click();
  await page.locator('.sidebar-float-button').first().click();
  await page.setViewportSize({width:760,height:640});
  await expect.poll(async()=> {
    const toolbar=await page.locator('.floating-toolbar').boundingBox();
    const plus=await action('添加引用').boundingBox();
    return plus.x>=toolbar.x+toolbar.width;
  }).toBe(true);
  await action('历史话题').click();
  await expect(page.locator('.bot-history-row')).toHaveCount(1);
  await expect(page.locator('.bot-history-list')).toContainText('已固定');
  for(const palette of ['mint','classic','light','dark','system']){
    await page.evaluate(p=>window.NitraTheme.apply(p),palette);
    await expect(page.locator('.bot-history')).toBeInViewport();
    await shot('history-'+palette);
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('.bot-history')).toHaveCount(0);
  await action('历史话题').click();
  await page.getByRole('searchbox',{name:'搜索话题'}).fill('私有测试');
  await expect(page.locator('.bot-history-row small')).toContainText('私有测试');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(editor).toHaveValue('A 的草稿');
  await bot.locator('.nitra-assistant-controls').getByRole('button',{name:'更多操作'}).click();
  await action('清空当前话题').click();
  await dialog.getByRole('button',{name:'确认'}).click();
  await expect(bot.locator('.aui-user-message-content')).toHaveCount(0);
  await expect(editor).toHaveValue('');
  await bot.locator('.nitra-assistant-identity button').click();
  await action('删除话题').click();
  await dialog.getByRole('button',{name:'确认'}).click();
  await expect.poll(async()=>(await app.request('/api/assistant/topics')).items.length).toBe(0);
});

test('Bot keeps long Markdown readable and exposes failed tool calls', {timeout:60000}, async t=>{
  const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(()=>app.close());
  const browser=await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE||undefined});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:760,height:720},locale:'zh-CN'});
  await page.route('**/api/assistant/state',async route=>{
    const response=await route.fetch();
    const state=await response.json();
    const reply=(id,content,tools)=>({id,kind:'assistant_reply',content,payload:{status:'completed',tools},created_at:Date.now(),updated_at:Date.now()});
    const text=['核对结果','```js','const value = "'+'x'.repeat(240)+'"','```','','```mermaid','graph LR',' A --> B','```'].join('\n');
    state.items=[
      reply(1,text,['list_projects','list_sessions','get_project'].map(name=>({name,status:'completed',summary:'tool detail'}))),
      reply(2,'请检查权限。',[{name:'get_project',status:'failed',summary:'permission denied'}]),
    ];
    await route.fulfill({response,json:state});
  });
  await app.openWithProjectExpanded(page);
  await page.locator('.window-nav-item[data-view=assistant]').click();
  const bot=page.locator('#workspaceMainView .nitra-assistant-shell');
  const group=bot.locator('.bot-tools').first();
  await expect(group.locator('summary').first()).toContainText('已完成 3 项操作');
  await expect(group.locator('details').first()).toBeHidden();
  await expect(bot.getByText(/permission denied/)).toBeVisible();
  await expect(bot.getByRole('img',{name:'Mermaid'}).first()).toBeVisible({timeout:10000});
  await expect.poll(()=>bot.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  if(process.env.NITRA_TEST_ARTIFACT_DIR)await page.screenshot({animations:'disabled',path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR,'bot-markdown.png')});
  await group.locator('summary').first().click();
  await group.locator('details summary').first().click();
  await expect(group.getByText(/tool detail/).first()).toBeVisible();
});
