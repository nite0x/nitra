import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile, writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {chromium, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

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
  await page.goto(app.url);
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
  await resource.locator('[data-action="project-refresh"]:visible').first().click();
  await expect(resource.locator('.directory-changes-row')).toContainText('1');
  for (const node of [heading,filePane]) assert(await node.evaluate(el=>el.isConnected));
  await resource.locator('[data-action="project-directory-select"]').filter({hasText:'feature/retention'}).click();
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
