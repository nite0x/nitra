import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {readFile, mkdir} from 'node:fs/promises';
import {chromium, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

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
  const listBar = nav.locator('.conversation-scrollbar');
  const row = id => nav.locator(`[data-conversation-session="${id}"]`);
  const viewports = '[data-slot="aui_thread-viewport"]';
  const frames = page.locator('.workspace-page:visible');
  await page.goto(app.url);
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
  await expect.poll(async () => (await selection(first))[0]).not.toBe('rgba(0, 0, 0, 0)');
  await expect.poll(async () => JSON.stringify(await selection(first)) === JSON.stringify(await selection(second))).toBe(true);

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
  const paneBars = [0, 1].map(index => frames.nth(index).locator('.chat-reading .conversation-scrollbar'));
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
  await expect(names).toHaveText(['Nitra','Browser fixture','Zeta']);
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
  const directory = surface.locator('.session-browser-new-directory');
  const worktree = surface.getByRole('checkbox', {name:'创建新 Worktree'});
  const editor = surface.locator('textarea.aui-composer-input');
  await expect(modes.getByRole('button')).toHaveText(['对话','终端','Codex Cloud']);
  await expect(chat).toHaveAttribute('aria-pressed','true');
  await expect(directory).toBeVisible();
  const providerBar = surface.getByRole('group', {name:'对话引擎',exact:true});
  const composerShell = surface.locator('[data-slot="aui_composer-shell"]');
  await expect(providerBar).toBeVisible();
  const [barBox, composerBox] = await Promise.all([providerBar.boundingBox(), composerShell.boundingBox()]);
  assert(barBox && composerBox && barBox.y + barBox.height <= composerBox.y + 1, 'provider bar sits directly above the composer');
  await directory.getByRole('button', {name:/Browser fixture/}).click();
  await worktree.check();
  await editor.fill('Keep this draft across creation modes');
  await providerBar.getByText('Cursor', {exact:true}).click();
  await expect(providerBar.getByRole('radio', {name:'Cursor',exact:true})).toBeChecked();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue('Keep this draft across creation modes');
  for (const next of ['OpenCode','Pi']) {
    await editor.press('Control+Shift+A');
    await expect(providerBar.getByRole('radio',{name:next,exact:true})).toBeChecked();
  }
  await editor.press('Control+Shift+A');
  await expect(providerBar.getByRole('radio', {name:'Codex',exact:true})).toBeChecked();
  await editor.press('Control+Shift+A');
  await expect(providerBar.getByRole('radio', {name:'Antigravity',exact:true})).toBeChecked();
  await cloud.focus();
  await cloud.press('Enter');
  await expect(cloud).toBeFocused();
  await expect(cloud).toHaveAttribute('aria-pressed','true');
  await expect(directory).toBeHidden();
  await expect(providerBar).toHaveCount(0);
  await environment.selectOption('cloud-fixture');
  await terminal.click();
  await expect(terminal).toHaveAttribute('aria-pressed','true');
  await expect(modes.getByRole('button')).toHaveText(['对话','终端','Codex Cloud']);
  await cloud.click();
  await expect(cloud).toHaveAttribute('aria-pressed','true');
  await expect(environment).toHaveValue('cloud-fixture');
  await expect(editor).toHaveValue('Keep this draft across creation modes');
  await terminal.click();
  await expect(terminal).toHaveAttribute('aria-pressed','true');
  await chat.click();
  await expect(chat).toHaveAttribute('aria-pressed','true');
  await expect(directory).toBeVisible();
  await expect(worktree).toBeChecked();
  await expect(environment).toBeHidden();
  await expect(providerBar.getByRole('radio', {name:'Antigravity',exact:true})).toBeChecked();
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
  const busy = app.sessions[0].id;
  await expect.poll(async () => (await app.request(`/api/sessions/${busy}/chat`)).busy).toBe(false);
  await app.request(`/api/sessions/${busy}/chat`, 'POST', {text:'[hold]',request_id:'occupy-directory'});
  await page.goto(app.url);
  const openDraft = () => page.getByRole('button', {name:'新建对话',exact:true}).click();
  const draft = page.locator('.workspace-page:visible');
  const setup = draft.locator('.conversation-creation-setup');
  const project = setup.getByRole('button', {name:/Browser fixture.*main/});
  const defaultDirectory = setup.getByRole('button', {name:'默认目录（无需项目）'});
  const worktree = draft.getByRole('checkbox', {name:'创建新 Worktree'});
  const notice = draft.locator('.session-creation-directory-conflict');
  const editor = draft.locator('textarea.aui-composer-input');
  const noModal = () => expect(draft.getByRole('dialog', {name:'共享工作目录'})).toHaveCount(0);

  await openDraft();
  await project.click();
  await expect(notice).toHaveCount(0);
  await expect(worktree).not.toBeChecked();
  await expect(notice.getByRole('checkbox')).toHaveCount(0);
  await noModal();
  for (const width of [1440, 760]) {
    await page.setViewportSize({width,height:900});
    await expect(worktree).toBeVisible();
    await expect(notice).toHaveCount(0);
    const artifacts = process.env.NITRA_TEST_ARTIFACT_DIR;
    if (artifacts) {
      await mkdir(artifacts, {recursive:true});
      await page.screenshot({path:path.join(artifacts, `${entry}-shared-directory-${width}.png`)});
    }
  }

  const firstDraft = 'Keep editing while choosing a worktree';
  await editor.fill(firstDraft);
  await defaultDirectory.click();
  await expect(notice).toHaveCount(0);
  await project.click();
  await expect(notice).toHaveCount(0);
  await expect(editor).toHaveValue(firstDraft);
  await worktree.check();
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
  const isolatedSend = page.waitForResponse(response => response.url().endsWith('/api/sessions/new'));
  await editor.press('Enter');
  const isolated = await isolatedSend.catch(async error => {
    t.diagnostic(JSON.stringify({creationTraffic, draft:await editor.inputValue(), worktree:await worktree.isChecked(), setup:await setup.innerText(), alerts:await draft.getByRole('alert').allTextContents()}));
    throw error;
  });
  assert(isolated.ok(), await isolated.text());
  assert.notEqual(isolated.request().postDataJSON().cwd, app.repository);
  assert.equal(isolated.request().postDataJSON().project_id, app.project.id);
  assert.equal(isolated.request().postDataJSON().allow_shared, undefined);
  await expect(draft.getByText('Reviewed the selected directory.', {exact:true})).toBeVisible();

  await openDraft();
  await project.click();
  await expect(notice).toHaveCount(0);
  await expect(worktree).not.toBeChecked();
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
  await page.goto(app.url);
  await expect(row(first)).toBeVisible();
  await page.getByRole('button', {name:'新建对话',exact:true}).click();
  const draft = page.locator('.workspace-page:visible');
  const setup = draft.locator('.conversation-creation-setup');
  const editor = draft.locator('textarea.aui-composer-input');
  const header = draft.locator('.conversation-surface-header');
  const message = 'Verify the first reply [hold]';
  await expect(setup.getByRole('heading', {name:'想完成什么？'})).toBeVisible();
  await expect(setup.getByRole("button", {name:/Browser fixture/})).toBeVisible();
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
  await expect(timestamp).toHaveCSS('opacity','0.75');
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
  await page.evaluate(() => window.NitraTheme.apply('dark'));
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
    await expect(workingDetails).toHaveText('');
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
      assert.equal(canvas.x,sidebarMode === 'compact' ? 68 : 0);
      await expect(page.locator('#workspacePages')).not.toHaveAttribute('inert','');
    } else {
      const card = await navigator.boundingBox();
      assert.equal(toolbar.x,card.x+1);
      assert.equal(toolbar.y,card.y+1);
      assert.equal(canvas.x,card.width);
    }
    if (sidebarMode === 'compact') await page.locator('.rail-destinations [data-view="projects"]').click();
    else {
      await page.locator('.window-functions').click();
      await page.locator('.window-functions-menu [data-view="projects"]').click();
    }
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
  await page.goto(app.url);
  await row(app.sessions[0].id).click();
  await expect(page.locator('.workspace-page:visible .aui-composer-input')).toBeVisible();
  await page.locator('.window-nav-item[data-view="assistant"]').click();
  const bot = page.locator('#workspaceMainView .nitra-assistant-shell');
  const editor = bot.locator('.aui-composer-input');
  await expect(editor).toBeVisible();
  await bot.locator('.conversation-surface-header').getByText('新话题').click();
  await expect(bot.locator('.nitra-assistant-divider')).toHaveCount(0);
  await expect(editor).toBeFocused();
  await bot.getByRole('button',{name:'项目进度'}).click();
  await expect(editor).not.toHaveValue('');
  const draft = await editor.inputValue();
  await bot.getByRole('button',{name:'记录偏好'}).click();
  await expect(editor).toHaveValue(draft);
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
  await composer.fill('Review progress');
  await composer.press('Enter');
  await expect(bot.getByText('Cursor fixture completed the request.')).toBeVisible();
  await composer.fill('Review tests');
  await bot.locator('.nitra-assistant-controls button[aria-pressed]').click();
  await expect(bot.locator('.nitra-assistant-drawer')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(composer).toHaveValue('Review tests');
  const topic = bot.getByRole('button',{name:'新话题',exact:true});
  await topic.click();
  await topic.click();
  await expect(bot.locator('.topic-pending')).toHaveCount(1);
  await page.route('**/api/assistant/messages',r=>r.fulfill({status:409,json:{error:'busy'}}),{times:1});
  await composer.press('Enter');
  await expect(bot.getByRole('alert')).toContainText('busy');
  await expect(composer).toHaveValue('Review tests');
  await expect(bot.locator('.topic-pending')).toBeVisible();
  await composer.press('Enter');
  await expect(bot.locator('.nitra-assistant-divider')).toHaveCount(1);
  await expect(bot.locator('.topic-pending')).toHaveCount(0);
  assert.equal((await app.request('/api/assistant/state')).items.filter(item=>item.kind==='topic_divider').length,1);
});
