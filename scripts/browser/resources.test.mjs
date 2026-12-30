// Browser regression suite: resources.test.mjs, resource-workspace.test.mjs, project-hub.test.mjs, project-icons.test.mjs, file-report.test.mjs, tasks.test.mjs, terminal.test.mjs
import {startBrowserApp} from "../fixtures/browser-app.mjs";
import {chromium, expect as playwrightExpect} from "@playwright/test";
import assert from "node:assert/strict";
import {execFile, execFileSync} from "node:child_process";
import {mkdir, readFile, rm, truncate, writeFile} from "node:fs/promises";
import path from "node:path";
import {test} from "node:test";
import {promisify} from "node:util";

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
  await f.locator('#projectFilesMode button').first().click();
  await f.locator('[data-change-file="README.md"]').click();
  const content = f.locator('#projectFilesText');
  const markdown = f.getByRole('group',{name:'Markdown 显示方式'});
  await expect(content.getByRole('heading',{name:'集训营'})).toBeVisible();
  const crumb=f.locator('.project-viewer .file-preview-path');
  await expect(crumb).toHaveText('README.md');
  await expect(crumb).toHaveAttribute('title',path.join(app.repository,'README.md'));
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
  await f.locator('#projectFilesMode button').last().click();
  await f.locator('[data-change-file="README.md"]').click();
  await expect(markdown).toHaveCount(0);
  await expect(content).toContainText('Updated **fixture** content');
  await expect(viewer.locator('pre')).toHaveAttribute('data-diff-type', 'split');
  await expect(f.locator('#projectFilesError')).toBeHidden();
  await f.locator('#projectFilesLayout').selectOption('unified');
  await expect(content).toContainText('Updated **fixture** content');
  await expect(viewer.locator('pre')).toHaveAttribute('data-diff-type', 'single');
  const mountedDiff = await viewer.elementHandle();
  await page.evaluate(()=>window.NitraTheme.apply({...window.NitraTheme.current(), mode:'dark'}));
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme','dark');
  await expect(viewer).toHaveCSS('color-scheme', 'dark');
  assert(await mountedDiff.evaluate(node => node.isConnected));
  if (process.env.NITRA_TEST_ARTIFACT_DIR) {
   await mkdir(process.env.NITRA_TEST_ARTIFACT_DIR,{recursive:true});
   await page.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR,entry+'-diff.png')});
  }
  await expect(content).toContainText('Updated **fixture** content');
  await f.locator('#projectFilesMode button').first().click();
  await f.locator('[data-change-file="README.md"]').click();
  const heading = content.getByRole('heading',{name:'集训营'});
  await expect(heading).toBeVisible();
  for(const width of [1440,760]) {
   await page.setViewportSize({width,height:900});
   await expect(heading).toBeVisible();
   await f.locator('.project-viewer button[aria-label="文件操作"]').click();
   await f.locator('.project-viewer [data-action="project-directory-files-expand"]:visible').click();
   await expect(heading).toBeVisible();
   await f.locator('#projectFilesPane [data-action="project-directory-files-close"]').click();
   const rect=await f.locator('#projectFilesPane').boundingBox();assert(rect&&rect.width>200&&rect.height>150, JSON.stringify(rect));
  }
  await expect(f.locator('[data-files-expanded]')).toHaveCount(0);
  await expect(f.locator('#projectFilesPane')).toBeVisible();
  await page.setViewportSize({width:1440,height:900});
  await f.locator('.matrix-line[data-selected=true] [data-action=directory-commit]').click();
  await expect(f.locator('.matrix-commit')).toContainText('Initial fixture');
  await page.keyboard.press('Escape');
  await f.locator('.matrix-tools > button').first().click();
  await expect(f.locator('.matrix-popup:not(.branch-picker)')).toBeVisible();
  await page.keyboard.press('Escape');
  await f.locator('.project-detail-heading > button[aria-expanded]').click();
  await expect(f.locator('.directory-table')).toBeHidden();
  const bar=f.locator('.project-detail-heading');
  await expect(bar.locator('.matrix-tools')).toBeVisible();
  await expect(bar.locator('input[type=search]')).toHaveCount(0);
  for(const width of [1440,760,385]) {
   await page.setViewportSize({width,height:900});
   await expect(heading).toBeVisible();
   await expect(bar).toHaveCSS('height','44px');
   if(process.env.NITRA_PICKER_SCREENSHOTS) await bar.screenshot({path:path.join(process.env.NITRA_PICKER_SCREENSHOTS,entry+'-'+width+'-fold.png')});
   assert(await bar.evaluate(node=>node.scrollWidth<=node.clientWidth), 'Merged toolbar fits '+width);
  }
  await page.setViewportSize({width:1440,height:900});
  await bar.locator('.matrix-tools > button').last().click();
  await expect(f.locator('.matrix-actions [data-action=project-refresh]')).toBeVisible();
  await expect(f.locator('.matrix-actions [data-action=copy-path]').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await f.locator('.project-detail-heading > button[aria-expanded]').click();
  await card.locator(':scope > [data-git-section=branches]').click();
  await f.locator('.branch-picker [data-git-section=sync]').click();
  await expect(f.locator('#gitDialog .git-section-navigation, #gitDialog #git-branches, #gitDialog #git-merge')).toHaveCount(0);
  await expect(f.locator('#gitDialog .git-path')).toHaveText(app.repository);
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
   const controls=f.locator('.project-detail-heading button[aria-expanded]:visible, [data-action="new-worktree"]:visible');
   const native=await page.locator('.workhub-window-actions').boundingBox();
   assert(native && await controls.count()>0);
   for (const button of await controls.all()) {
    const box=await button.boundingBox();
    assert(box && (box.x+box.width<=native.x || box.y>=native.y+native.height), 'Native window controls do not cover Project header actions');
   }
  }
  await expect(f.locator('.project-detail-heading [data-action=new-worktree], .matrix-popup:not(.branch-picker) [data-action=new-worktree]')).toHaveCount(0);
  await card.locator(':scope > [data-git-section=branches]').click();
  await f.locator('.branch-picker [data-action=new-worktree]').click();
  await f.locator('#worktreeSlug').fill('frontend-regression');
  await expect(f.locator('#worktreeBranch')).toHaveValue('codex/frontend-regression');
  await f.locator('#worktreeSubmit').click();
  await expect(f.locator('#worktreeDialog')).toBeHidden();
  await expect(f.locator('[data-directory-path]').filter({hasText:'frontend-regression'}).first()).toBeVisible();
  assert.deepEqual(errors,[]);
 }
});

for (const entry of ['browser','desktop-chrome']) test(`${entry} resources retain conversation drafts, independent tabs and restored views`, {timeout:120000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build frontend and Go before running this test.');
  const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY),path.resolve('bin'));
  t.after(()=>app.close());
  await writeFile(path.join(app.repository,'README.md'),'# Resource workspace\n\nChanged fixture content.\n');
  const browser=await chromium.launch({headless:true,...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
  if(entry==='desktop-chrome') await context.addInitScript({content:await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8')+'("windows");'});
  const page=await context.newPage();page.setDefaultTimeout(15000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await app.openWithProjectExpanded(page);
  const nav=page.locator('#workspaceSharedList');
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const conversation=page.locator('.workspace-page:visible');
  const editor=conversation.locator('textarea.aui-composer-input');
  await editor.fill('Keep this unsent resource workspace draft');
  const original=await page.locator('.workspace-page:visible').elementHandle();
  const openCompanionFiles = async () => {
    const details = conversation.locator('.chat-workspace-context');
    if ((await details.getAttribute('open')) === null) {
      await details.locator('> summary').click();
    }
    await conversation.locator('.session-dir-quick-action').first().click();
  };
  const pages=page.locator('#workspacePages');
  const canvasWidth=async()=>Math.round((await pages.boundingBox()).width);
  const fullWidth=await canvasWidth();
  const resource=page.locator('#workspaceRightPanel');
  const body=page.locator('body');
  await openCompanionFiles();
  await expect(body).toHaveAttribute('data-right-panel-overlay','');
  assert.equal(await canvasWidth(),fullWidth);
  await resource.getByRole('tab').press('Escape');
  await expect(resource).toBeHidden();
  await openCompanionFiles();
  await page.locator('.workspace-drawer-backdrop').click({position:{x:10,y:120}});
  await expect(resource).toBeHidden();
  await openCompanionFiles();
  await resource.getByRole('button',{name:'固定在右侧',exact:true}).click();
  await expect(body).not.toHaveAttribute('data-right-panel-overlay','');
  assert.equal(await canvasWidth(),fullWidth-Math.round((await resource.boundingBox()).width));
  await page.setViewportSize({width:760,height:900});
  await expect(body).toHaveAttribute('data-right-panel-overlay','');
  await page.setViewportSize({width:1440,height:900});
  await expect(body).not.toHaveAttribute('data-right-panel-overlay','');
  const tabs=page.locator('.right-panel-tab');
  await expect(tabs).toHaveCount(1);
  await expect(editor).toHaveValue('Keep this unsent resource workspace draft');
  assert(await original.evaluate(node=>node.isConnected&&!node.hidden));
  const explorer = resource.getByRole('complementary',{name:'文件与改动'});
  await explorer.getByRole('button',{name:'文件',exact:true}).click();
  const files = explorer.locator('.browser-files');
  const thumb = explorer.locator('.overlay-scrollbar > div');
  await expect(files.locator('[data-change-file="README.md"]')).toBeVisible();
  await files.evaluate(el => {el.firstElementChild.style.minHeight='150%'});
  await expect.poll(() => files.evaluate(el => el.scrollHeight-el.clientHeight)).toBeGreaterThan(0);
  await files.hover();
  await expect(thumb).toHaveCSS('opacity','0.55');
  await files.evaluate(el => {el.firstElementChild.style.minHeight=''});
  await expect(thumb).toHaveCSS('opacity','0');
  await explorer.locator('[data-change-file="README.md"]').click();
  await expect(resource.getByRole('heading',{name:'Resource workspace'})).toBeVisible();
  await explorer.getByRole('button',{name:/^变更/}).click();
  await resource.locator('[data-change-file="README.md"]').click();
  await expect(resource.locator('diffs-container')).toContainText('Changed fixture content.');
  const diff = await resource.locator('diffs-container').elementHandle();
  for (const mode of ['floating','docked']) {
    await page.locator('.sidebar-float-button').click();
    await expect(body).toHaveAttribute('data-sidebar-mode',mode);
    assert(await diff.evaluate(node=>node.isConnected));
    await expect(editor).toHaveValue('Keep this unsent resource workspace draft');
  }
  await resource.locator('summary[aria-label="标签页与最近访问"]').click();
  await resource.getByRole('button',{name:'固定标签页',exact:true}).click();
  await resource.locator('summary[aria-label="标签页与最近访问"]').press('Escape');
  // Open a companion task draft from the conversation menu alongside the pinned file tab.
  await conversation.locator('[data-chat-menu-trigger]').click();
  await conversation.getByRole('menuitem',{name:'从对话创建任务',exact:true}).click();
  await expect(tabs).toHaveCount(2);
  const resize=page.locator('.workspace-right-panel-resize');
  const handle=await resize.boundingBox();
  const initialWidth=(await resource.boundingBox()).width;
  const x=handle.x+handle.width/2, y=handle.y+handle.height/2;
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x-48,y);
  const measuredWidth=async()=> (await resource.boundingBox()).width;
  await expect.poll(measuredWidth).toBe(initialWidth+48);
  // Let an unrelated host layout pass finish while the pointer stays down.
  await page.evaluate(async()=>{
    window.dispatchEvent(new Event('resize'));
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  assert.equal(await measuredWidth(),initialWidth+48);
  await page.mouse.up();
  await expect.poll(measuredWidth).toBe(initialWidth+48);
  await expect.poll(async()=> (await app.request('/api/settings/pane-layout')).rightPanel?.width).toBe(initialWidth+48);
  await resize.focus();await resize.press('ArrowLeft');
  await resource.getByRole('button',{name:'扩展资源工作区',exact:true}).click();
  const width=await resource.boundingBox();
  await resource.getByRole('button',{name:'专注资源工作区',exact:true}).click();
  await expect(page.locator('body')).toHaveAttribute('data-resource-focus','');
  await resource.getByRole('button',{name:'退出专注模式',exact:true}).click();
  await expect(resource.getByRole('button',{name:'扩展资源工作区',exact:true})).toHaveAttribute('aria-pressed','true');
  assert.equal((await resource.boundingBox()).width,width.width);
  await resize.press('ArrowRight');
  await expect.poll(measuredWidth).toBe(width.width-10);
  await expect(resource.getByRole('button',{name:'扩展资源工作区',exact:true})).toHaveAttribute('aria-pressed','false');
  await expect(editor).toHaveValue('Keep this unsent resource workspace draft');
  await nav.locator(`[data-conversation-session="${app.sessions[1].id}"]`).first().click();
  await expect(tabs).toHaveCount(2);
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  await expect(page.locator('.workspace-page:visible').locator('textarea.aui-composer-input')).toHaveValue('Keep this unsent resource workspace draft');
  await expect.poll(async()=> (await app.request('/api/settings/pane-layout')).rightPanel?.tabs.length).toBe(2);
  // Switching to primary Projects hides the companion panel without discarding tabs; returning to Conversations restores it.
  await page.locator('.window-functions').click();
  await page.locator('.window-functions-menu [data-view="projects"]').click();
  await expect(resource).toBeHidden();
  await expect(page.locator('#workspaceMainView').locator(`[data-action="select-project"][data-id="${app.project.id}"]`)).toBeVisible();
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  await expect(resource).toBeVisible();
  await expect(tabs).toHaveCount(2);
  await page.reload();
  await expect(tabs).toHaveCount(2);
  for(const viewport of [{width:1440,height:900},{width:760,height:900}]) {
    await page.setViewportSize(viewport);
    await resource.getByRole('tab',{name:/Browser fixture/}).click();
    await expect(resource.locator('diffs-container')).toContainText('Changed fixture content.');
    await page.screenshot({path:path.resolve(`bin/resource-${entry}-${viewport.width}.png`)});
    const box=await resource.boundingBox();assert(box.x>=0&&box.width<=viewport.width);
  }
  await resource.getByRole('button',{name:'关闭全部标签页',exact:true}).click();
  await expect(resource).toBeHidden();
  await page.locator('.window-sidebar-footer [data-view="settings"]').click();
  const settings=page.locator('#workspaceMainView');
  await expect(settings.getByRole('radio',{name:'固定在右侧',exact:true})).toBeChecked();
  await settings.getByText('抽屉',{exact:true}).click();
  await expect.poll(async()=> (await app.request('/api/settings/pane-layout')).rightPanel?.docked ?? false).toBe(false);
  await page.setViewportSize({width:1440,height:900});
  await page.reload();
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  await openCompanionFiles();
  await expect(body).toHaveAttribute('data-right-panel-overlay','');
  await expect(resource.getByRole('button',{name:'固定在右侧',exact:true})).toBeVisible();
  const projects=await app.request('/api/state');
  assert(projects.projects.some(project=>project.id===app.project.id),'closing tabs preserves the registered project');
  assert.deepEqual(errors,[]);
});

const execute=promisify(execFile);
for (const entry of ['browser','desktop-chrome']) test(`${entry} project hub filters, selection and missing-directory navigation`,{timeout:90000},async t=>{
 assert(process.env.NITRA_TEST_BINARY);
 const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
 t.after(()=>app.close());
 const missing=app.repository+'-missing';
 await execute('/usr/bin/git',['-C',app.repository,'worktree','add','-b','missing-hub',missing]);
 await rm(missing,{recursive:true});
 const browser=await chromium.launch({headless:true,...(process.env.NITRA_BROWSER_EXECUTABLE?{executablePath:process.env.NITRA_BROWSER_EXECUTABLE}:{})});
 t.after(()=>browser.close());
 const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
 if(entry==='desktop-chrome') await context.addInitScript({content:await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8')+'("windows");'});
 const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(app.url+'#/projects');
 const f=page.locator('#workspaceMainView');
 await expect(f.getByRole('button',{name:'轻卡片',exact:true})).toBeVisible();
 await f.getByRole('button',{name:'轻卡片',exact:true}).click();
 await expect(f.locator('.project-list-group')).toHaveAttribute('data-view-mode','card');
 await f.locator('[data-action="project-filter"][data-filter="dirty"]').click();
 await expect(f.locator('.project-list-item')).toHaveCount(0);
 await f.locator('.project-filters [data-action="project-filter"][data-filter="all"]').click();
 await expect(f.locator('[data-action="project-missing-open"]')).toBeVisible({timeout:20000});
 await f.locator('[data-action="project-missing-open"]').click();
 await expect(f.locator('.directory-table')).toBeVisible();
 await expect(f.locator('.matrix-line').filter({hasText:'目录丢失'}).locator('[data-action=directory-changes]')).toBeDisabled();
 await f.locator('.directory-table [data-action="project-directory-select"]').filter({hasText:'目录丢失'}).click();
 await expect(f.locator('[data-directory-path]')).toHaveAttribute('data-directory-path',missing);
 await expect(f.getByRole('button',{name:'在此目录新建对话',exact:true}).first()).toBeDisabled();
 await f.locator('.directory-table [data-action="project-directory-select"]').filter({hasText:'主工作目录'}).click();
 await expect(f.locator('[data-directory-path]')).toHaveAttribute('data-directory-path',app.repository);
 for(const width of [1440,760]){
  await page.setViewportSize({width,height:900});
  await expect(f.locator('.matrix-tools')).toContainText('main');
  await expect(f.locator('.matrix-line[data-selected=true] [title="干净"]')).toHaveText('—');
  const more=f.locator('.project-more > summary');
  await more.click();
  const menu=f.locator('.workspace-project-details-body');
  await expect(menu).toBeInViewport({ratio:1});
  const items=await menu.locator('button').evaluateAll(buttons=>buttons.map(b=>b.getBoundingClientRect()));
  assert(items.length>1 && items.every((item,i)=>!i || item.top>=items[i-1].bottom));
  await more.click();
  assert(await f.locator('#projectDetail').evaluate(n=>n.scrollWidth<=n.clientWidth+1));
 }
 await f.getByRole('link',{name:'返回项目列表',exact:true}).click();
 await expect(f.locator('.project-list-group')).toHaveAttribute('data-view-mode','card');
 await f.locator('[data-action="select-project"]').first().click();
 const dialog=f.getByRole('dialog',{name:'移除项目登记'});
 for(const label of ['取消','移除登记']){
  await f.locator('.project-more > summary').click();
  await f.locator('[data-action="remove-project"]').click();
  await dialog.getByRole('button',{name:label,exact:true}).click();
  await expect(dialog).toBeHidden();
 }
 await expect(f.locator('.project-list-empty')).toBeVisible();
 await expect(f.locator('[data-action="select-project"]')).toHaveCount(0);
 assert.deepEqual(errors,[]);
});

for (const platform of ["browser", "macos"])
  test(platform + " project icons follow selection without editing controls", async (t) => {
    const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY))
    t.after(() => app.close())
    for (const name of [
      "gateway",
      "web",
      "backend",
      "mobile",
      "agent",
      "docs",
      "finance",
      "database",
      "cli",
    ]) {
      const dir = path.join(path.dirname(app.repository), name)
      execFileSync("/usr/bin/git", ["clone", "--quiet", app.repository, dir])
      await app.request("/api/projects", "POST", {name, path: dir})
    }
    const browser = await chromium.launch({executablePath: process.env.NITRA_BROWSER_EXECUTABLE})
    t.after(() => browser.close())
    const page = await browser.newPage({viewport: {width: 1120, height: 760}, locale: "zh-CN"})
    if (platform === "macos") {
      const script = await readFile("src-tauri/src/window-chrome.js", "utf8")
      await page.addInitScript({
        content: `window.__TAURI_INTERNALS__={invoke:()=>Promise.resolve(false)};${script}("macos");`,
      })
    }
    page.setDefaultTimeout(4500)
    page.on("pageerror", (e) => console.error(e.message))
    const shot = async (name) => {
      if (process.env.NITRA_TEST_ARTIFACT_DIR)
        await page.screenshot({
          path: path.join(process.env.NITRA_TEST_ARTIFACT_DIR, platform + "-" + name + ".png"),
        })
    }
    try {
      await page.goto(app.url)
      await page.locator(".window-functions").click()
      await page.locator(".window-functions-menu [data-view=projects]").click()
      const list = page.locator(".project-list-item")
      await expect(list).toHaveCount(10)
      await expect(list.locator(".project-icon svg")).toHaveCount(10)
      await expect(list.locator(".project-list-avatar button, .project-list-avatar img")).toHaveCount(0)
      await shot("projects")
      await page.locator(`.project-list-item[data-id="${app.project.id}"] .project-list-open`).click()
      const detail = page.locator(".project-detail-identity")
      await expect(detail.locator(".project-icon .lucide-folder-open")).toBeVisible()
      await shot("detail")
      const trigger = detail.locator(".project-switcher-trigger")
      const menu = page.locator(".project-switcher")
      const search = menu.getByRole("searchbox")
      await trigger.click()
      await expect(search).toBeFocused()
      await expect(menu.locator('[aria-current="true"] strong')).toHaveText("Browser fixture")
      await search.fill("no-such-project")
      await expect(menu.getByRole("status")).toBeVisible()
      await search.fill("/gateway")
      await search.press("ArrowDown")
      await page.keyboard.press("Enter")
      await expect(trigger).toHaveText("gateway")
      await page.setViewportSize({width: 385, height: 485})
      await trigger.click()
      await expect(search).toHaveValue("")
      await expect(menu).toBeInViewport({ratio: 0.99})
      await search.press("Escape")
      await expect(menu).toBeHidden()
      await expect(detail.locator(".project-icon")).toBeVisible()
    } catch (e) {
      await shot("error")
      throw e
    }
  })

for (const entry of ['browser','desktop-chrome']) test(`${entry} opens relative reports and external files from conversation links`, {timeout:60000}, async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY),entry === 'browser' ? path.resolve('bin') : process.platform === 'darwin' ? '/tmp' : undefined);
  t.after(() => app.close());
  const file = 'bin/qa/index.html';
  const external = path.resolve(app.repository,'..','verification.txt');
  await writeFile(external,'External verification passed');
  const target = path.join(app.repository,file);
  await mkdir(path.dirname(target),{recursive:true});
  await writeFile(target,'<!doctype html><style>h1{color:red}</style><h1>Report content</h1><script>document.body.remove()</script><!--'+'x'.repeat(750*1024)+'-->');
  const {session} = await app.request('/api/sessions/new','POST',{project_id:app.project.id,cwd:app.repository,text:'[preview-report]',request_id:'report',allow_shared:true});
  const browser = await chromium.launch({headless:true,...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
  if(entry==='desktop-chrome') await page.addInitScript({content:await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8')+'("windows");'});
  page.setDefaultTimeout(5000);
  const actions = [];
  await page.route('**/api/files/open',async route => {
    actions.push(route.request().postDataJSON());
    await route.fulfill({json:{ok:true}});
  });
  await app.openWithProjectExpanded(page);
  await page.locator('meta[name="host-file-actions"]').evaluate(meta => {meta.content='finder';});
  await page.locator(`[data-conversation-session="${session.id}"]`).first().click();
  const panel = page.locator('#workspaceRightPanel');
  await page.getByText('Report',{exact:true}).first().click();
  await expect(panel.locator(`[data-change-file="${file}"]`)).toHaveAttribute('aria-pressed','true');
  await expect(panel.frameLocator('iframe').locator('h1')).toHaveCSS('color','rgb(255, 0, 0)');
  await panel.getByRole('button',{name:'源码'}).click();
  await expect(panel.locator('.changes-text')).toContainText('<h1>Report content</h1>');
  await page.setViewportSize({width:760,height:900});
  await panel.getByRole('button',{name:'预览',exact:true}).click();
  await expect(panel.frameLocator('iframe').locator('h1')).toBeVisible();
  await truncate(target,10*1024*1024+1);
  await panel.locator('.changes-control-actions').getByRole('button',{name:'刷新'}).click();
  await expect(panel.getByRole('alert')).toContainText('10 MiB');
  await expect(panel.locator(`[data-change-file="${file}"]`)).toHaveAttribute('aria-pressed','true');
  await panel.getByRole('button',{name:'在访达中显示'}).click();
  await expect.poll(()=>actions.length).toBe(1);
  await panel.getByRole('button',{name:'用默认应用打开'}).click();
  await expect.poll(()=>actions.map(a=>[a.file,a.action])).toEqual([[file,'reveal'],[file,'open']]);
  await page.locator(".workspace-drawer-backdrop:visible").click({position:{x:2,y:2}});
  await page.setViewportSize({width:1440,height:900});
  await page.getByText('Verification',{exact:true}).first().click();
  await expect(panel.locator('.changes-text:visible')).toContainText('External verification passed');
  await expect(panel.locator(`[data-change-file="${external}"]`)).toHaveAttribute('aria-pressed','true');
});

// This uses the real application, SQLite, Git worktrees and local stdio provider.
// Codex is the existing deterministic protocol fixture; no model service is used.
for (const entry of ['browser', 'desktop-chrome']) test(`${entry} completes a task with immutable requirements and retained conversations`, {timeout:150000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build frontend assets and Go before running this test.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const sourcePath = path.join(app.repository, 'fixture-issues.json');
  const source = JSON.parse(await readFile(new URL('../../examples/issue-provider/issues.json', import.meta.url), 'utf8'));
  await writeFile(sourcePath, JSON.stringify(source));
  await app.request('/api/issue-plugins', 'POST', {manifest_path:path.resolve('examples/issue-provider/manifest.json'), trusted:true});
  const connection = await app.request('/api/issue-connections', 'POST', {provider_id:'community.json-file', name:'Browser JSON source', enabled:true, allow_write:false, sync_interval_seconds:0, config:{path:sourcePath, page_size:1}});
  await app.request('/api/issue-scopes', 'POST', {connection_id:connection.id, external_id:'all', name:'All fixture issues', kind:'file', enabled:true});
  await app.request(`/api/issue-connections/${connection.id}/sync`, 'POST');
  await expect.poll(async () => (await app.request('/api/issues')).issues.length).toBe(1);
  const issue = (await app.request('/api/issues')).issues[0];
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1440,height:950},locale:'zh-CN'});
  if (entry === 'desktop-chrome') await context.addInitScript({content:await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8') + '("windows");'});
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await app.openWithProjectExpanded(page);
  const nav = page.locator('#workspaceSharedList');
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const originalFrame = page.locator('.workspace-page:visible');
  const retained = await originalFrame.elementHandle();
  const editor = originalFrame.locator('textarea.aui-composer-input');
  const draft = 'Preserve this independent conversation while working on a task';
  await editor.fill(draft);
  await page.locator('.window-functions').click();
  await expect(page.locator('.window-functions-menu [data-view="tasks"]')).toHaveCount(0);
  await page.locator('.window-functions-menu [data-view="projects"]').click();
  const resource = page.locator('#workspaceRightPanel');
  const mainPage = () => page.locator('#workspaceMainView');
  const sidePage = () => page.locator('.resource-view:not([hidden])');
  await mainPage().locator(`.project-list-item[data-id="${app.project.id}"] .project-list-open`).click();
  await mainPage().locator('.project-more summary').click();
  await mainPage().getByRole('button',{name:'创建任务',exact:true}).first().click();
  const title = `Review fixture directory (${entry})`;
  await mainPage().locator('#taskCreateTitle').fill(title);
  await mainPage().locator('#taskCreateObjective').fill('Review the selected fixture directory and report completion.');
  await mainPage().locator('#taskCreateCriteria').fill('The agent reported the selected directory.\nThe existing conversation draft is preserved.');
  await mainPage().locator('#taskCreateProject').selectOption(app.project.id);
  const createdResponse = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/api/tasks'));
  await mainPage().locator('#taskCreateTitle').locator('xpath=ancestor::form').getByRole('button',{name:'创建任务',exact:true}).click();
  const created = await createdResponse;
  assert(created.ok(), await created.text());
  const task = await created.json();
  await expect(mainPage().getByRole('heading',{name:title,exact:true})).toBeVisible();
  assert.equal((await app.request(`/api/tasks/${task.id}/context`)).issues.length, 0, 'a standalone task requires no issue');
  assert(await retained.evaluate(node => node.isConnected));

  await mainPage().getByRole('tab',{name:'上下文',exact:true}).click();
  await mainPage().getByRole('textbox',{name:'本地 Issue ID',exact:true}).fill(issue.id);
  await mainPage().getByRole('button',{name:'关联 Issue',exact:true}).click();
  await expect.poll(async () => (await app.request(`/api/tasks/${task.id}/context`)).requirements.length).toBe(1);
  await expect(mainPage().locator('.task-snapshot')).toContainText(source.issues[0].description);
  const originalSnapshot = (await app.request(`/api/tasks/${task.id}/context`)).requirements[0];
  await mainPage().getByRole('tab',{name:'计划',exact:true}).click();
  await mainPage().locator('summary').filter({hasText:'创建独立 Worktree'}).click();
  await mainPage().locator('#taskWorktreeBranch').fill('task/browser-review');
  const worktreeResponse = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(`/api/tasks/${task.id}/worktree`));
  await mainPage().getByRole('button',{name:'创建独立 Worktree',exact:true}).click();
  const worktreeResult = await worktreeResponse;
  assert(worktreeResult.ok(), await worktreeResult.text());
  const worktree = await worktreeResult.json();
  assert.notEqual(worktree.path, app.repository);
  await expect(mainPage().locator('#taskAgentDirectory')).toHaveValue(worktree.path);
  await mainPage().getByRole('button',{name:'保存 Agent 分配',exact:true}).click();
  await expect.poll(async () => (await app.request(`/api/tasks/${task.id}/context`)).assignment?.worktree_path).toBe(worktree.path);
  await mainPage().getByRole('button',{name:'启动执行',exact:true}).click();
  await expect.poll(async () => ['succeeded','failed','interrupted','uncertain'].includes((await app.request(`/api/tasks/${task.id}/context`)).runs[0]?.status), {timeout:30000}).toBe(true);
  const executed = await app.request(`/api/tasks/${task.id}/context`);
  assert.equal(executed.runs[0].status, 'succeeded', JSON.stringify({status:executed.runs[0].status,error:executed.runs[0].error}));
  assert.equal(executed.task.status, 'waiting', 'a successful run does not complete the task');
  assert(executed.runs[0].requirements.includes(originalSnapshot.id), 'execution retains the requirement version it used');
  assert.equal(executed.runs[0].cwd, worktree.path);
  assert(await retained.evaluate(node => node.isConnected));

  // A source refresh does not silently replace the task's accepted requirement.
  source.issues[0].title = 'Updated provider requirement';
  source.issues[0].description = 'The issue changed after the agent execution.';
  source.issues[0].updated_at = new Date().toISOString();
  await writeFile(sourcePath, JSON.stringify(source));
  await app.request(`/api/issue-connections/${connection.id}/sync`, 'POST');
  await expect.poll(async () => (await app.request(`/api/issues/${issue.id}`)).title).toBe(source.issues[0].title);
  await mainPage().getByRole('tab',{name:'上下文',exact:true}).click();
  await mainPage().getByRole('button',{name:'刷新任务',exact:true}).click();
  await expect(mainPage().getByText('来源需求已更新。现有执行仍使用原快照。',{exact:true})).toBeVisible();
  await mainPage().getByText('查看当前需求变化',{exact:true}).click();
  await expect(mainPage().getByText(source.issues[0].description,{exact:true})).toBeVisible();
  const unchanged = await app.request(`/api/tasks/${task.id}/context`);
  assert.equal(unchanged.requirements[0].content_hash, originalSnapshot.content_hash);
  await mainPage().getByRole('button',{name:'明确更新需求快照',exact:true}).click();
  await expect.poll(async () => (await app.request(`/api/tasks/${task.id}/context`)).requirements[0]?.content_hash).not.toBe(originalSnapshot.content_hash);
  assert((await app.request(`/api/tasks/${task.id}/context`)).runs[0].requirements.includes(originalSnapshot.id));

  await mainPage().getByRole('tab',{name:'成果',exact:true}).click();
  await mainPage().getByText('添加成果引用',{exact:true}).click();
  await mainPage().locator('#taskArtifactKind').selectOption('file');
  await mainPage().locator('#taskArtifactTitle').fill('Reviewed fixture README');
  await mainPage().locator('#taskArtifactURI').fill(path.join(worktree.path, 'README.md'));
  await mainPage().locator('#taskArtifactSummary').fill('Reference to the file present in the selected Git worktree.');
  await mainPage().getByRole('button',{name:'保存成果',exact:true}).click();
  await expect.poll(async () => (await app.request(`/api/tasks/${task.id}/context`)).artifacts.length).toBe(1);
  assert.equal((await app.request(`/api/tasks/${task.id}/context`)).artifacts[0].verified, false, 'recording a reference does not claim verified tests');
  await mainPage().getByRole('tab',{name:'概览',exact:true}).click();
  await mainPage().locator('#taskAcceptanceSummary').fill('The deterministic agent reported the selected directory and the original draft is still present.');
  const accept = mainPage().getByRole('button',{name:'确认验收',exact:true});
  await expect(accept).toBeDisabled();
  await mainPage().getByRole('checkbox',{name:'我已核实验收条件及成果，确认完成此任务。',exact:true}).check();
  await expect(accept).toBeEnabled();
  await accept.click();
  await expect.poll(async () => (await app.request(`/api/tasks/${task.id}`)).status).toBe('completed');
  await mainPage().getByRole('tab',{name:'成果',exact:true}).click();
  await expect(mainPage().locator('.task-compact-list').filter({hasText:'已验收'})).toContainText('The deterministic agent');
  await expect(mainPage().locator('.task-delivery-issues input')).toBeDisabled();

  // Opening a task conversation from main workspace switches to conversations and docks the task as a companion monitor.
  await mainPage().getByRole('tab',{name:'概览',exact:true}).click();
  await mainPage().locator('.task-conversation-card').getByRole('button',{name:'打开',exact:true}).first().click();
  await expect(page.locator('.workspace-page:visible').getByText('Reviewed the selected directory.',{exact:true}).first()).toBeVisible();
  const tabs = page.locator('.right-panel-tab');
  await expect(tabs).toHaveCount(1);
  await expect(page.locator('[data-resource-kind="task"] [role="tab"]')).toContainText(title);
  await expect(sidePage().getByRole('heading',{name:title,exact:true})).toBeVisible();
  const conversationTask = page.locator('.workspace-page:visible').getByRole('navigation',{name:'关联任务',exact:true}).getByRole('button',{name:title,exact:true});
  await expect(conversationTask).toBeVisible();
  await conversationTask.click();
  await expect(sidePage().getByRole('heading',{name:title,exact:true})).toBeVisible();
  await expect(tabs).toHaveCount(1);
  assert(await retained.evaluate(node => node.isConnected));
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  await expect(page.locator('.workspace-page:visible').locator('textarea.aui-composer-input')).toHaveValue(draft);
  await resource.locator('[data-resource-kind="task"] [role="tab"]').click();

  // Read errors retain the already loaded task and provide explicit recovery.
  const failingContext = `**/api/tasks/${task.id}/context`;
  await page.route(failingContext, route => route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Fixture task context unavailable'})}));
  await sidePage().getByRole('button',{name:'刷新任务',exact:true}).click();
  await expect(sidePage().getByRole('alert').filter({hasText:'Fixture task context unavailable'})).toBeVisible();
  await expect(sidePage().getByRole('heading',{name:title,exact:true})).toBeVisible();
  await page.unroute(failingContext);
  await sidePage().getByRole('button',{name:'刷新任务',exact:true}).click();
  await expect(sidePage().getByRole('alert').filter({hasText:'Fixture task context unavailable'})).toHaveCount(0);

  const artifactDirectory = process.env.NITRA_TEST_ARTIFACT_DIR || path.resolve('bin');
  await mkdir(artifactDirectory, {recursive:true});
  for (const theme of ['light','dark']) for (const width of [1440,760]) {
    await page.setViewportSize({width,height:950});
    await page.evaluate(value => window.NitraTheme.apply({...window.NitraTheme.current(), mode:value}), theme);
    await expect(sidePage().getByRole('heading',{name:title,exact:true})).toBeVisible();
    await expect.poll(async () => {
      const box = await resource.boundingBox();
      return !!box && box.x >= 0 && box.x + box.width <= width + 1;
    }, {message:'the resource console fits the viewport'}).toBe(true);
    assert(await sidePage().locator('.resource-direct-host').evaluate(host => host.scrollWidth <= host.clientWidth + 1), 'task forms do not create horizontal page overflow');
    await page.screenshot({path:path.join(artifactDirectory, `tasks-${entry}-${theme}-${width}.png`)});
  }
  await page.setViewportSize({width:1440,height:950});
  await expect(editor).toHaveValue(draft);
  // Dual-mode toggle promotes the companion task back to full-width main workspace.
  await sidePage().getByRole('button',{name:'全屏打开',exact:true}).click();
  await expect(mainPage().getByRole('heading',{name:title,exact:true})).toBeVisible();
  await expect(resource).toBeHidden();
  await page.screenshot({path:path.join(artifactDirectory, `tasks-main-${entry}-1440.png`)});
  const providerLog = await app.providerLog();
  assert(providerLog.includes(originalSnapshot.content_hash) || providerLog.includes(originalSnapshot.id), 'the provider received traceable task context');
  assert.deepEqual(errors, []);
});

for (const entry of ['browser', 'desktop-chrome']) test(`${entry} terminal sends real PTY input before and after reconnect`, {timeout:90000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build frontend assets and Go, then set NITRA_TEST_BINARY.');
  // System temp directories are intentionally absent from creation inventories.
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
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let output = '';
  const sizes = [];
  page.on('websocket', socket => {
    socket.on('framereceived', ({payload}) => {
      const message = JSON.parse(String(payload));
      if (message.type === 'output') output += Buffer.from(message.data, 'base64').toString();
    });
    socket.on('framesent', ({payload}) => {
      const message = JSON.parse(String(payload));
      if (message.type === 'resize') sizes.push(message);
    });
  });
  await page.goto(app.url);
  await page.getByRole('button', {name:'新建对话',exact:true}).click();
  const frame = page.locator('.workspace-page:visible');
  await frame.getByRole('button', {name:'终端',exact:true}).click();
  await frame.locator('[data-terminal-profile="shell"]').click();
  const terminalPane = page.locator('.workspace-terminal-pane:visible');
  await expect(terminalPane.locator('.xterm')).toBeVisible();
  await expect(terminalPane.getByText('已连接', {exact:true})).toBeVisible();
  const input = terminalPane.locator('.xterm-helper-textarea');
  async function expectRendered(marker) {
    await terminalPane.getByRole('button', {name:'查找终端输出',exact:true}).click();
    const searchInput = terminalPane.getByRole('searchbox', {name:'搜索终端输出',exact:true});
    await searchInput.fill(marker);
    // Use the real search + copy integration to read the selected display
    // content. Received WS bytes alone cannot prove xterm parsed the output.
    // WebSocket receipt precedes xterm's queued parser. Search again on each
    // attempt so an initial miss does not leave us polling an empty selection.
    await expect.poll(async () => {
      await searchInput.press('Enter');
      return terminalPane.locator('.xterm').evaluate(node => {
        const clipboard = new DataTransfer();
        node.dispatchEvent(new ClipboardEvent('copy', {bubbles:true,clipboardData:clipboard}));
        return clipboard.getData('text/plain');
      });
    }).toBe(marker);
    await terminalPane.getByRole('button', {name:'关闭终端搜索',exact:true}).click();
  }
  // Octal input ensures observing the command echo cannot satisfy the output
  // assertion; only the shell executing printf produces the literal marker.
  const printMarker = marker => input.pressSequentially("printf '" +
    Array.from(Buffer.from(marker + "\n"), byte => "\\" + byte.toString(8).padStart(3, "0")).join("") + "'");
  await printMarker('NITRA_OK');
  await input.press('Enter');
  await expect.poll(() => output).toContain('NITRA_OK');
  await expectRendered('NITRA_OK');
  const terminal = await terminalPane.locator('.xterm').elementHandle();
  let newStreams = 0;
  page.on('websocket', socket => { if (socket.url().includes('/terminal-stream/')) newStreams++; });
  for (const mode of ['docked','floating']) {
    await page.locator('.sidebar-float-button').click();
    await expect(page.locator('body')).toHaveAttribute('data-sidebar-mode',mode);
    assert(await terminal.evaluate(node=>node.isConnected));
    assert.equal(newStreams,0,'switching navigation should preserve the PTY connection');
  }
  await page.evaluate(() => window.NitraTheme.apply({mode:'dark',accent:'violet',backgroundTint:true}));
  await expectRendered('NITRA_OK');
  assert(await terminal.evaluate(node => node.isConnected));
  assert.equal(newStreams,0,'changing appearance should preserve the PTY connection');
  const reconnected = page.waitForEvent('websocket', {predicate:socket => socket.url().includes('/terminal-stream/')});
  await terminalPane.getByRole('button', {name:'重连终端',exact:true}).click();
  await reconnected;
  await expect(terminalPane.getByText('已连接', {exact:true})).toBeVisible();
  await printMarker('NITRA_AFTER');
  await input.press('Enter');
  await expect.poll(() => output).toContain('NITRA_AFTER');
  await expectRendered('NITRA_AFTER');
  await expect.poll(() => sizes.length).toBeGreaterThan(0);
  const wideColumns = sizes.at(-1).cols;
  for (const width of [1440, 760]) {
    await page.setViewportSize({width,height:900});
    await expect(terminalPane.locator('.xterm')).toBeVisible();
    if (process.env.NITRA_TEST_ARTIFACT_DIR) {
      await mkdir(process.env.NITRA_TEST_ARTIFACT_DIR, {recursive:true});
      await page.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR, `${entry}-terminal-${width}.png`)});
    }
  }
  await expect.poll(() => sizes.at(-1)?.cols).toBeLessThan(wideColumns);
  assert.deepEqual(errors, []);
});



test('project directory selection, search and successive Git batches use the selected checkout', {timeout:90000}, async t=>{
 const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY),path.resolve('bin'));
 t.after(()=>app.close());
 const git=(...args)=>execFileSync('/usr/bin/git',['-C',app.repository,...args],{encoding:'utf8',stdio:'pipe'}).trim();
 for(let i=1;i<=6;i++)git('worktree','add','-b','other-'+i,app.repository+'-'+i);
 await writeFile(path.join(app.repository,'one.txt'),'one');
 await writeFile(path.join(app.repository,'two.txt'),'two');
 await app.request('/api/state?refresh=1');
 const browser=await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE});
 t.after(()=>browser.close());
 const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}});
 page.setDefaultTimeout(12000);
 page.on('dialog',d=>d.accept());
 await page.goto(app.url+'#/projects/'+app.project.id);
 const f=page.locator('.workspace-page:visible');
 const lines=f.locator('.matrix-line:not(.matrix-heading)');
 await expect(lines).toHaveCount(7);
 await expect(f.locator('.matrix-line[data-selected=true] [data-action=directory-changes]')).toContainText('2');
 await f.locator('.matrix-heading button').click();
 await expect(lines.first()).toHaveAttribute('data-selected','true');
 const bar=f.locator('.matrix-resize');
 const box=await bar.boundingBox();
 await page.mouse.move(box.x+100,box.y+2);
 await page.mouse.down();await page.mouse.move(box.x+100,box.y+32);await page.mouse.up();
 await expect(f.locator('.directory-table')).toHaveCSS('height','220px');
 const search=f.locator('.project-detail-heading input');
 await search.fill(app.repository+'-3');
 await expect(lines).toHaveCount(1);
 await expect(f.locator('.matrix-tools')).toContainText('main');
 await lines.first().locator('button').first().click();
 await expect(f.locator('.matrix-tools')).toContainText('other-3');
 await expect(f.locator('#projectFilesText')).toContainText('Browser regression fixture');
 await f.locator('[aria-label="查找文件"]').click();
 const fileSearch=f.locator('.file-tree-pane input');
 await fileSearch.fill('README');
 await expect(f.locator('.browser-tree-entry')).toHaveCount(1);
 await fileSearch.press('Escape');
 await expect(fileSearch).toHaveCount(0);
 const toggle=f.locator('[aria-label="显示或隐藏文件列表"]');
 await toggle.click();
 await expect(f.locator('.file-tree-pane')).toBeHidden();
 await toggle.click();
 await search.fill('');
 await f.locator('.project-detail-heading > [aria-pressed]').click();
 await expect(lines).toHaveCount(1);
 await lines.locator('[data-action=directory-changes]').click();
 await expect(f.locator('#projectFilesText')).toContainText('one');
 await f.locator('.project-detail-heading > [aria-pressed]').click();
 await expect(lines).toHaveCount(7);
 assert.equal(git('branch','--show-current'),'main');
 await f.locator('.matrix-tools [title="关联对话"]').click();
 await expect(f.locator('.matrix-popup .session-browser-item')).toHaveCount(2);
 await f.locator('.matrix-popup input').fill('unmatched text');
 await expect(f.locator('.matrix-popup .session-browser-item')).toHaveCount(0);
 await page.keyboard.press('Escape');
 const openAction=async section=>{
  await f.locator('.matrix-tools > [data-git-section=branches]').click();
  await f.locator('.branch-picker [data-git-section='+section+']').click();
 };
 const closeAction=()=>f.locator('#gitDialog .close-dialog').first().click();
 await openAction('commit');
 const panel=f.locator('.project-file-reader');
 await expect(f.locator('#gitDialog')).toBeHidden();
 for(const name of ['one.txt','two.txt']){
  const label=panel.locator('.commit-file').filter({hasText:name});
  await label.locator('input').check();
  if(name==='one.txt'){
   await panel.getByRole('button',{name:'暂存',exact:true}).click();
   await expect.poll(()=>git('diff','--cached','--name-only')).toBe(name);
   await panel.getByRole('button',{name:'取消暂存'}).click();
   await expect.poll(()=>git('diff','--cached','--name-only')).toBe('');
  }
  await panel.getByRole('button',{name:'生成提交说明'}).click();
  await panel.getByRole('button',{name:/提交所选文件/}).click();
  await expect.poll(()=>git('show','--format=','--name-only')).toBe(name);
  await expect(label).toHaveCount(0);
 }
 await expect(panel.locator('.commit-editor')).toHaveCount(0);
 await openAction('compare');
 await expect(f.locator('#branchPatch')).toContainText('one');
 await f.locator('#gitDialog [aria-label="交换分支"]').click();
 await expect(f.locator('#branchPatch')).toContainText('two');
 assert.equal(git('branch','--show-current'),'main');
 await closeAction();
 await openAction('create');
 await f.locator('#gitBranchName').fill('batch-test');
 await f.locator('#gitBranchSource').selectOption('HEAD');
 await f.locator('#gitCreateForm [type=submit]').click();
 await expect(f.locator('#gitResult')).toContainText('batch-test');
 await closeAction();
 await f.locator('.matrix-tools > [data-git-section=branches]').click();
 await f.locator('.branch-picker input').fill('batch-test');
 await f.locator('.branch-picker [title="batch-test"]').click();
 await f.locator('.branch-picker [data-git-section=switch]').click();
 await expect(f.locator('#gitSwitch')).toHaveValue('refs/heads/batch-test');
 await f.locator('[data-action=git-switch]').click();
 await expect(f.locator('#gitContext')).toContainText('batch-test');
 assert.equal(git('branch','--show-current'),'batch-test');
 await f.locator('#gitDialog .close-dialog').first().click();
 await expect(f.locator('.matrix-line[data-selected=true]')).toContainText(git('rev-parse','--short=7','HEAD'));
 await expect(f.locator('.matrix-line[data-selected=true] [title="干净"]')).toHaveText('—');
 await f.locator('.project-more summary').click();
 await expect(f.locator('.project-more [data-action=git-open]')).toHaveCount(0);
 await f.locator('.project-more summary').click();
 await page.goto(app.url+'#/projects/'+app.project.id+'/git?section=branches');
 await f.locator('.branch-picker input').fill('other-2');
 await f.locator('.branch-picker [title="other-2"]').click();
 await f.locator('.branch-picker [data-action=project-directory-select]').click();
 await expect(f.locator('#gitDialog')).toBeHidden();
 await expect(f.locator('.matrix-tools')).toContainText('other-2');
 assert.equal(git('branch','--show-current'),'batch-test');
 await page.goto(app.url+'#/projects/'+app.project.id+'?directory='+encodeURIComponent(app.repository+'-deleted'));
 await expect(f.locator('.project-detail-empty')).toContainText('此工作目录已不存在');
 await expect(f.locator('#projectFilesMode')).toHaveCount(0);
 await expect(f.locator('.matrix-tools')).toHaveCount(0);
});

test('project reader retains each checkout and isolates staged and working previews', {timeout:60000}, async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const other = app.repository + '-alternate';
  const git = (...args) => execFileSync('/usr/bin/git', ['-C', app.repository, ...args], {stdio:'pipe'});
  git('worktree', 'add', '-b', 'alternate', other);
  const readme = path.join(app.repository, 'README.md');
  await writeFile(readme, 'Staged content\n');
  git('add', 'README.md');
  await writeFile(readme, 'Unstaged version\n');
  await mkdir(path.join(other, 'src'));
  await writeFile(path.join(other, 'src', 'alternate.ts'), 'export const alternate = true;\n');
  await app.request('/api/state?refresh=1');
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE});
  t.after(() => browser.close());
  const page = await browser.newPage({locale:'zh-CN', viewport:{width:1024,height:768}});
  page.setDefaultTimeout(10000);
  await page.goto(app.url + '#/projects/' + app.project.id);
  const f = page.locator('.workspace-page:visible');
  const preview = f.locator('#projectFilesText');
  const modes = f.locator('#projectFilesMode button');
  await modes.last().click();
  await f.locator('[data-change-scope="index"][data-change-file="README.md"]').click();
  await expect(preview).toContainText('Staged content');
  await expect(preview).not.toContainText('Unstaged version');
  await f.locator('[data-change-scope="working"][data-change-file="README.md"]').click();
  await expect(preview).toContainText('Unstaged version');
  const row = dir => f.locator(`.directory-table [data-action="project-directory-select"][data-path="${dir}"]`).first();
  await row(other).click();
  await modes.first().click();
  await f.locator('.browser-tree-entry').filter({hasText:'src'}).click();
  await f.locator('[data-change-file="src/alternate.ts"]').click();
  await expect(preview).toContainText('export const alternate');
  const original = await preview.elementHandle();
  const explorer = f.locator('.project-explorer-toolbar');
  const viewer = f.locator('.project-viewer .file-preview-header');
  const tree = f.locator('.file-tree-pane');
  for (const [width, height] of [[1920,1080], [1512,982], [1440,900], [1280,800], [1024,768]]) {
    await page.setViewportSize({width, height});
    const left = await explorer.boundingBox();
    const right = await viewer.boundingBox();
    assert.equal(left.y, right.y);
    assert.equal(left.height, right.height);
    assert(right.width > 200);
    assert(await f.locator('.project-matrix, .matrix-tools, .directory-table, .project-detail-heading')
      .evaluateAll(elements => elements.every(e => e.scrollWidth <= e.clientWidth + 1)));
  }
  const splitter = f.locator('.file-split-layout > .reading-splitter');
  await splitter.press('ArrowLeft');
  await expect(tree).toHaveCSS('width','230px');
  await expect(explorer.locator('.project-explorer-more')).toBeVisible();
  const divider = f.locator('.matrix-resize');
  await divider.dblclick();
  await expect(f.locator('.directory-table')).toBeHidden();
  const toggle = f.locator('[aria-label="显示或隐藏文件列表"]');
  await toggle.click();
  await expect(f.locator('.file-tree-pane')).toBeHidden();
  await toggle.click();
  await expect(tree).toHaveCSS('width','230px');
  assert(await original.evaluate(element => element.isConnected));
  await f.locator('.matrix-tools > button').first().click();
  await f.locator(`.matrix-popup [data-path="${app.repository}"]`).click();
  await expect(preview).toContainText('Unstaged version');
  await f.locator('.project-detail-heading > button[aria-expanded]').click();
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  await page.route('**/changes?*', async route => {
    if (new URL(route.request().url()).searchParams.get('file') === 'README.md') await blocked;
    await route.continue();
  });
  const pending = page.waitForRequest(r => r.url().includes('/changes?') && r.url().includes('file=README.md'));
  await f.locator('[data-change-scope="index"][data-change-file="README.md"]').click();
  await pending;
  await row(other).click();
  await expect(preview).toContainText('export const alternate');
  release();
  await expect(f.locator('[data-change-file="src/alternate.ts"]')).toHaveAttribute('aria-pressed','true');
  await expect(f.locator('.matrix-tools')).toHaveAttribute('data-directory-path',other);
  await expect(preview).toContainText('export const alternate');
  await f.locator('.matrix-tools > [data-action="project-conversation-new"]').click();
  await expect(page.getByRole('region', {name:'新建对话'}).getByRole('button', {name:'alternate', exact:true})).toBeVisible();
  const editor = page.locator('textarea.aui-composer-input:visible');
  await editor.fill('Verify the selected worktree');
  const send = page.locator('.aui-composer-send:visible');
  await expect(send).toBeEnabled();
  const sending = page.waitForResponse(response => response.url().endsWith('/api/sessions/new'));
  await send.click();
  const response = await sending;
  assert(response.ok(), await response.text());
  assert.equal(response.request().postDataJSON().cwd, other);
  assert.equal(response.request().postDataJSON().project_id, app.project.id);
});

for (const entry of ['browser','desktop-chrome']) test(`${entry} project branch picker scopes Git actions to the checkout`, {timeout:90000}, async t => {
 const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve('bin'));

 const git=(...args)=>execFileSync('git',['-C',app.repository,...args],{encoding:'utf8'}).trim();
 git('branch','feature/picker');
 git('worktree','add','-b','taken',app.repository+'-taken');
 await app.request('/api/state?refresh=1');
 git('tag','release/v1');
 git('remote','add','origin',app.repository);
 git('update-ref','refs/remotes/origin/test',git('rev-parse','HEAD'));
 const browser=await chromium.launch({headless:true,...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
 t.after(async () => { await browser.close(); await app.close(); });
 const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
 page.setDefaultTimeout(6000);
 if(entry==='desktop-chrome') await page.addInitScript({content:await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8')+'("windows");'});
 await page.goto(app.url+'#/projects/'+app.project.id);
 const f=page.locator('.workspace-page:visible');
 const trigger=f.locator('.matrix-tools > [data-git-section=branches]');
 const picker=f.locator('.branch-picker');
 const search=picker.locator('input');
 const close=f.locator('#gitDialog .close-dialog').first();
 await trigger.click();
 await picker.getByText('本地',{exact:true}).click();
 await picker.getByText('feature',{exact:true}).click();
 await expect(picker.getByText('picker',{exact:true})).toBeVisible();
 if(process.env.NITRA_PICKER_SCREENSHOTS) await picker.screenshot({path:path.join(process.env.NITRA_PICKER_SCREENSHOTS,entry+'.png')});
 await picker.getByRole('button',{name:'全部折叠'}).click();
 await expect(picker.getByText('picker',{exact:true})).toBeHidden();
 await picker.getByRole('button',{name:'全部展开'}).click();
 await expect(picker.getByText('picker',{exact:true})).toBeVisible();
 git('branch','after-refresh');
 await picker.getByRole('button',{name:'刷新状态'}).click();
 await expect(picker.getByText('after-refresh',{exact:true})).toBeVisible();
 await search.fill('origin/test');
 await picker.getByText('origin/test',{exact:true}).click();
 await picker.locator('[data-git-section=switch]').click();
 await expect(f.locator('#gitSwitch')).toHaveValue('refs/remotes/origin/test');
 await expect(f.locator('#gitSwitchName')).toHaveValue('test');
 const dialog=await f.locator('#gitDialog').boundingBox();
 assert(Math.abs(dialog.x+dialog.width/2-720)<2);
 await expect(f.locator('#gitDialog .git-section')).toHaveCount(1);
 if(process.env.NITRA_PICKER_SCREENSHOTS) await f.locator('#gitDialog').screenshot({path:path.join(process.env.NITRA_PICKER_SCREENSHOTS,entry+'-switch.png')});
 await close.click();
 await page.setViewportSize({width:840,height:690});
 await trigger.click();
 await search.fill('release/v1');
 await picker.getByText('release/v1',{exact:true}).click();
 await expect(f.locator('#gitRevision')).toHaveValue('refs/tags/release/v1');
 await close.click();
 await trigger.click();
 await search.fill('新建分支');
 await search.press('Enter');
 await expect(f.locator('#gitBranchSource')).toHaveValue('HEAD');
 await close.click();
 await trigger.click();
 await search.fill('feature/picker');
 await picker.getByText('feature/picker',{exact:true}).click();
 await picker.locator('[data-git-section=switch]').click();
 await expect(f.locator('#gitSwitch')).toHaveValue('refs/heads/feature/picker');
 page.on('dialog', d=>d.accept());
 await f.locator('#gitDialog [data-action=git-switch]').click();
 await expect(trigger).toContainText('feature/picker');
 assert.equal(git('branch','--show-current'),'feature/picker');
 await close.click();
 await trigger.click();
 await search.fill('taken');
 await picker.getByText('taken',{exact:true}).click();
 await picker.locator('[data-action=project-directory-select]').click();
 await expect(trigger).toContainText('taken');
 await trigger.click();
 await picker.locator('[data-git-section=commit]').click();
 await expect(f.locator('#gitDialog')).toBeHidden();
 await expect(f.locator('#projectFilesMode button').last()).toHaveAttribute('aria-pressed','true');
 await expect(trigger).toContainText('taken');
});

for (const entry of ['browser','desktop-chrome']) test(`${entry} commits selected files in the Changes explorer`, {timeout:90000}, async t => {
 const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY),path.resolve('bin'));
 const browser=await chromium.launch({headless:true,executablePath:process.env.NITRA_BROWSER_EXECUTABLE});
 t.after(async()=>{await browser.close(); await app.close()});
 const git=(...args)=>execFileSync('git',['-C',app.repository,...args],{encoding:'utf8'}).trim();
 await writeFile(path.join(app.repository,'README.md'),'staged content');
 git('add','README.md');
 await writeFile(path.join(app.repository,'README.md'),'working content');
 await writeFile(path.join(app.repository,'one.txt'),'one');
 await app.request('/api/state?refresh=1');
 const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
 if(entry==='desktop-chrome') await page.addInitScript({content:await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8')+'("windows");'});
 page.on('dialog',d=>d.accept());
 await page.goto(app.url+'#/projects/'+app.project.id);
 const f=page.locator('.workspace-page:visible .project-file-reader');
 await f.locator('#projectFilesMode button').last().click();
 const group=f.locator('.commit-file');
 const readme=group.filter({hasText:'README.md'}).locator('input');
 await expect(readme).toHaveCount(2);
 await readme.first().check();
 await expect(readme.last()).toBeChecked();
 const editor=f.locator('.commit-editor');
 const commit=editor.getByRole('button',{name:/提交所选文件/});
 await expect(commit).toContainText('(1)');
 await readme.last().uncheck();
 const one=group.filter({hasText:'one.txt'});
 await one.locator('input').check();
 await f.locator('[data-change-scope=working][data-change-file="README.md"]').click();
 await expect(one.locator('input')).toBeChecked();
 await editor.getByRole('button',{name:'生成提交说明'}).click();
 await expect(editor.locator('textarea')).toHaveValue(/one.txt/);
 await editor.getByRole('button',{name:'暂存',exact:true}).click();
 await expect(one.locator('button')).toHaveAttribute('data-change-scope','index');
 await editor.getByRole('button',{name:'取消暂存'}).click();
 await expect(one.locator('button')).toHaveAttribute('data-change-scope','working');
 await f.locator('#projectFilesMode button').first().click();
 await expect(editor).toHaveCount(0);
 await f.locator('#projectFilesMode button').last().click();
 await expect(editor.locator('textarea')).toHaveValue(/one.txt/);
 if(process.env.NITRA_PICKER_SCREENSHOTS) await f.locator('.file-tree-pane').screenshot({path:path.join(process.env.NITRA_PICKER_SCREENSHOTS,entry+'-commit.png')});
 await f.locator('#projectFilesMode button').first().click();
 await page.locator('.workspace-page:visible .matrix-tools > [data-git-section=branches]').click();
 await page.locator('.branch-picker [data-git-section=commit]').click();
 await expect(editor.locator('textarea')).toHaveValue(/one.txt/);
 await expect(one.locator('input')).toBeChecked();
 await page.setViewportSize({width:820,height:720});
 await commit.click();
 await expect(one).toHaveCount(0);
 await expect(editor.locator('textarea')).toHaveValue('');
 assert.equal(git('show','--name-only','--format=','HEAD'),'one.txt');
 assert.equal(git('diff','--cached','--name-only'),'README.md');
 assert.equal(git('diff','--name-only'),'README.md');
});
