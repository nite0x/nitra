import assert from 'node:assert/strict';
import path from 'node:path';
import {test} from 'node:test';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {chromium,expect as playwrightExpect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';
const expect = playwrightExpect.configure({timeout:15000});
for (const entry of ['browser','desktop-chrome']) test(`${entry} preserves file rendering, Git selection and worktree creation`, {timeout:90000}, async t => {
 assert(process.env.NITRA_TEST_BINARY, 'Build frontend assets and Go, then set NITRA_TEST_BINARY.');
 await mkdir(path.resolve('bin'), {recursive:true});
 const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve('bin'));
 t.after(() => app.close());
 const browser=await chromium.launch({headless:true,...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
 t.after(() => browser.close());
 {
  await writeFile(path.join(app.repository,'README.md'), [
   '# 集训营', '', 'Updated **fixture** content', '', '- First step', '',
   '| Item | Status |', '| --- | --- |', '| Setup | Ready |', '',
   '```sh', 'npm run check', '```', '', '<h2>Raw HTML heading</h2>', '',
  ].join('\n'));
  await writeFile(path.join(app.repository,'open example.txt'), 'Open using the file context menu.\n');
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
  if(entry==='desktop-chrome') await context.addInitScript({content:await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url),'utf8')+'("windows");'});
  const page=await context.newPage(); page.setDefaultTimeout(15000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  const fileActions=[];
  await page.route('**/api/files/open', async route => {
   fileActions.push(route.request().postDataJSON());
   await route.fulfill({json:{ok:true}});
  });
  await page.goto(app.url+'#/projects/'+app.project.id);
  const f=page.locator('.workspace-page:visible');
  const card=f.locator(`[data-directory-path="${app.repository}"]`);
  await page.locator('meta[name="host-file-actions"]').evaluate(meta => {meta.content = 'finder';});
  await f.locator('#projectFilesMode').selectOption('all');
  await f.locator('[data-change-file="README.md"]').click();
  const content = f.locator('#projectFilesText');
  const markdown = f.getByRole('group',{name:'Markdown 显示方式'});
  await expect(content.getByRole('heading',{name:'集训营'})).toBeVisible();
  await expect(content.locator('strong')).toHaveText('fixture');
  await expect(content.getByRole('listitem')).toHaveText('First step');
  await expect(content.getByRole('cell',{name:'Ready'})).toBeVisible();
  await expect(content.locator('pre code')).toHaveText('npm run check');
  await expect(content.getByRole('heading',{name:'Raw HTML heading'})).toHaveCount(0);
  const actionRow = f.getByRole('button',{name:'open example.txt',exact:true});
  await actionRow.click({button:'right'});
  const fileMenu = page.getByRole('menu',{name:'文件操作'});
  await fileMenu.getByRole('menuitem',{name:'在访达中显示'}).click();
  await expect.poll(() => fileActions.length).toBe(1);
  await expect(actionRow).toHaveAttribute('aria-pressed','false');
  await expect(content.getByRole('heading',{name:'集训营'})).toBeVisible();
  await actionRow.press('Shift+F10');
  await expect(fileMenu.getByRole('menuitem',{name:'用默认应用打开'})).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(actionRow).toBeFocused();
  await actionRow.press('Shift+F10');
  await expect(fileMenu.getByRole('menuitem',{name:'在访达中显示'})).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(fileMenu.getByRole('menuitem',{name:'用默认应用打开'})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => fileActions.length).toBe(2);
  assert.deepEqual(fileActions, ['reveal','open'].map(action => ({
   project:app.project.id,path:app.repository,file:'open example.txt',action,
  })));
  await markdown.getByRole('button',{name:'源码'}).click();
  const viewer = content.locator('diffs-container');
  // A bounded plain-text fallback is valid product behavior, but must not
  // satisfy the regression that specifically verifies the lazy renderer.
  await expect(viewer).toHaveCount(1);
  await expect(viewer.locator('pre')).toContainText('Updated **fixture** content');
  await expect(viewer).toHaveCSS('color-scheme', 'light');
  await expect(f.locator('#projectFilesError')).toBeHidden();
  await markdown.getByRole('button',{name:'预览'}).click();
  await expect(content.getByRole('heading',{name:'集训营'})).toBeVisible();
  await f.locator('#projectFilesMode').selectOption('working');
  await f.locator('[data-change-file="README.md"]').click();
  await expect(markdown).toHaveCount(0);
  await expect(content).toContainText('Updated **fixture** content');
  await expect(viewer.locator('pre')).toHaveAttribute('data-diff-type', 'split');
  await expect(f.locator('#projectFilesError')).toBeHidden();
  await f.locator('#projectFilesLayout').selectOption('unified');
  await expect(content).toContainText('Updated **fixture** content');
  await expect(viewer.locator('pre')).toHaveAttribute('data-diff-type', 'single');
  await page.evaluate(()=>window.NitraTheme.apply('dark'));
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme','dark');
  await expect(viewer).toHaveCSS('color-scheme', 'dark');
  await expect(content).toContainText('Updated **fixture** content');
  await f.locator('#projectFilesMode').selectOption('all');
  await f.locator('[data-change-file="README.md"]').click();
  const heading = content.getByRole('heading',{name:'集训营'});
  await expect(heading).toBeVisible();
  for(const width of [1440,760]) {
   await page.setViewportSize({width,height:900});
   await expect(heading).toBeVisible();
   await f.locator('.working-directory-card [data-action="project-directory-files-expand"]').click();
   await expect(heading).toBeVisible();
   await f.locator('#projectFilesPane [data-action="project-directory-files-expand"]').click();
   const rect=await f.locator('#projectFilesPane').boundingBox();assert(rect&&rect.width>200&&rect.height>150, JSON.stringify(rect));
  }
  await expect(f.locator('[data-files-expanded]')).toHaveCount(0);
  await expect(f.locator('#projectFilesPane')).toBeVisible();
  await page.setViewportSize({width:1440,height:900});
  await card.locator('.directory-git-row [data-action="git-open"]').click();
  await expect(f.locator('#gitWorktree')).toHaveValue(app.repository);
  await expect(f.locator('#gitContext')).toContainText('main');
  await expect(f.locator('#gitError')).toBeHidden();
  if(entry==='desktop-chrome') {
   const close=await f.locator('#gitDialog .close-dialog').first().boundingBox();
   const native=await page.locator('.workhub-window-actions').boundingBox();
   assert(close&&native);
   assert(close.x+close.width<=native.x || close.y>=native.y+native.height, 'Native window controls do not cover the Git page close action');
  }
  await f.locator('#gitDialog .close-dialog').first().click();
  if(entry==='desktop-chrome') {
   const create=await f.locator('[data-action="new-worktree"]').boundingBox();
   const native=await page.locator('.workhub-window-actions').boundingBox();
   assert(create&&native);
   assert(create.x+create.width<=native.x || create.y>=native.y+native.height, 'Native window controls do not cover Project header actions');
  }
  await f.locator('[data-action="new-worktree"]').click();
  await f.locator('#worktreeSlug').fill('frontend-regression');
  await expect(f.locator('#worktreeBranch')).toHaveValue('codex/frontend-regression');
  await f.locator('#worktreeSubmit').click();
  await expect(f.locator('#worktreeDialog')).toBeHidden();
  await expect(f.locator('[data-directory-path]').filter({hasText:'frontend-regression'}).first()).toBeVisible();
  assert.deepEqual(errors,[]);
 }
});
