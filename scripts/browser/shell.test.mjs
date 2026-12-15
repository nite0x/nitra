import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile,mkdir} from 'node:fs/promises';
import {build} from 'esbuild';
import codexFixture from '../fixtures/desktop-codex.cjs';
import {chromium,expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

for (const platform of ['browser','macos','windows']) test(`${platform} docked sidebar and floating toolbar retain the same list, readers and drafts`, {timeout:90000}, async t => {
  const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY),path.resolve('bin'));
  t.after(() => app.close());
  const browser=await chromium.launch({headless:true,...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
  if (platform!=='browser') {
    const script=await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8');
    await context.addInitScript({content:`window.__TAURI_INTERNALS__={invoke:()=>Promise.resolve(false)};${script}(${JSON.stringify(platform)});`});
  }
  const page=await context.newPage();
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(app.url);
  const nav=page.locator('#workspaceSharedList');
  await expect(nav.locator('#sessionBrowserList')).toHaveAttribute('aria-busy','false');
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const reader=page.locator('[data-panel=conversation]:visible');
  const editor=reader.locator('textarea.aui-composer-input');
  const checkHeaderAlignment=async () => {
    const sidebarIcon=await page.locator('.window-header-leading .window-utility-button svg').first().boundingBox();
    const paneIcon=await reader.locator('.chat-panel-actions > button svg').first().boundingBox();
    assert(sidebarIcon && paneIcon);
    assert.equal(sidebarIcon.y+sidebarIcon.height/2,25,'Sidebar controls include the canvas inset and panel border');
    assert.equal(paneIcon.y+paneIcon.height/2,25,'Conversation actions share the sidebar center line');
  };
  await checkHeaderAlignment();
  await editor.fill('Retain this sidebar draft');
  const retained=await editor.elementHandle();
  const screenshots=async name => {
    if (!process.env.NITRA_SCREENSHOTS || platform!=='macos') return;
    await mkdir(process.env.NITRA_SCREENSHOTS,{recursive:true});
    await page.screenshot({animations:'disabled',path:path.join(process.env.NITRA_SCREENSHOTS,name+'.png')});
  };
  await screenshots('01-docked');
  const splitter=page.locator('.workspace-shared-list-resize');
  const dragWidth=async (target,release=true) => {
    const box=await splitter.boundingBox();
    await page.mouse.move(box.x+box.width/2,450); await page.mouse.down();
    await page.mouse.move(target,450,{steps:10});
    if (release) await page.mouse.up();
  };
  await dragWidth(650);
  await expect(page.locator('body')).toHaveAttribute('data-sidebar-mode','docked');
  await expect(nav).toHaveCSS('width','360px');
  await dragWidth(110,false);
  await expect(nav).toBeVisible();
  await expect(splitter).toHaveAttribute('data-floating-preview','');
  await page.keyboard.press('Escape'); await page.mouse.up();
  await expect(nav).toHaveCSS('width','360px');
  await dragWidth(110);
  const toolbar=page.locator('.floating-toolbar');
  await expect(toolbar).toBeVisible();
  await expect(toolbar).toHaveCSS('width','52px');
  await expect(nav).toBeHidden();
  await expect(splitter).toBeHidden();
  assert.equal((await page.locator('#workspacePages').boundingBox()).x,0);
  assert((await toolbar.boundingBox()).height<600);
  await expect.poll(async()=>{const box=await toolbar.boundingBox();return Math.abs(box.y+box.height/2-450)}).toBeLessThanOrEqual(1);
  await screenshots('02-floating');
  const trigger=page.getByRole('button',{name:'对话列表',exact:true});
  await trigger.click();
  const popover=page.locator('.sidebar-conversation-popover');
  await expect(popover).toBeVisible();
  await expect(nav).toHaveCount(1);
  await expect(nav).toBeVisible();
  assert((await popover.boundingBox()).height<=630);
  await screenshots('03-conversation-popover');
  const group=nav.locator('.session-collection-toggle').first();
  if (await group.count()) {
    await group.click(); await expect(popover).toBeVisible();
    await group.click(); await expect(popover).toBeVisible();
  }
  await page.mouse.move(1200,700); await expect(popover).toBeVisible();
  await page.keyboard.press('Escape'); await expect(popover).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click(); await trigger.click(); await expect(popover).toBeHidden();
  await trigger.click();
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  await expect(popover).toBeHidden();
  assert(await retained.evaluate(node=>node.isConnected && node.value==='Retain this sidebar draft'));
  await trigger.click(); await editor.click(); await expect(popover).toBeHidden(); await expect(editor).toBeFocused();
  // Existing enhancement roots must portal into their owning list overlay.
  await trigger.click();
  const enhancement=await build({stdin:{contents:'import {setupWorkspaceInteractions} from "./frontend/app/interactions"; setupWorkspaceInteractions();',resolveDir:process.cwd()},bundle:true,write:false,format:'iife',jsx:'automatic',minify:true,define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'omit-unused-notifications',setup(b){b.onResolve({filter:/^sonner$/},()=>({path:'notifications',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const Toaster=()=>null; export const toast=()=>{};'}));}}]});
  await page.route('**/sidebar-overlay-fixture.js',route=>route.fulfill({contentType:'text/javascript',body:enhancement.outputFiles[0].text}));
  await page.addScriptTag({url:app.url+'/sidebar-overlay-fixture.js'});
  await nav.evaluate(node=>{
    const details=document.createElement('details'); details.className='session-item-menu';
    details.innerHTML='<summary aria-label="List test actions">Actions</summary><button>Rename fixture</button>';
    details.querySelector('button').onclick=()=>{
      const dialog=document.createElement('dialog'); dialog.id='sidebarTestDialog';
      dialog.innerHTML='<input aria-label="Fixture name" value="Retained"><button>Cancel rename</button>';
      dialog.querySelector('button').onclick=()=>{dialog.close(); dialog.remove();};
      document.body.append(dialog); dialog.showModal();
    };
    node.querySelector('#sessionBrowserListPane').prepend(details);
  });
  await page.getByRole('button',{name:'List test actions'}).click();
  await page.getByRole('menuitem',{name:'Rename fixture'}).focus();
  await expect(popover).toBeVisible();
  await page.keyboard.press('Escape'); await expect(popover).toBeVisible();
  await page.getByRole('button',{name:'List test actions'}).click();
  await page.getByRole('menuitem',{name:'Rename fixture'}).click();
  await expect(page.locator('#sidebarTestDialog')).toBeVisible(); await expect(popover).toBeVisible();
  await page.getByRole('button',{name:'Cancel rename'}).click(); await expect(popover).toBeVisible();
  await page.keyboard.press('Escape');
  // Move only the toolbar, dismiss the list, and flip the list near the right edge.
  await trigger.click();
  const handle=page.locator('.floating-toolbar-drag');
  const dragToolbar=async (x,y,cancel=false) => {
    const box=await handle.boundingBox();
    await page.mouse.move(box.x+20,box.y+3); await page.mouse.down();
    await page.mouse.move(x,y,{steps:6});
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
  };
  const checkAnchor=async (side,band) => {
    const {width,height}=page.viewportSize();
    const safeTop=platform==='macos' && side==='left' ? 44 : platform==='windows' && side==='right' ? 40 : 12;
    await expect.poll(async () => {
      const box=await toolbar.boundingBox();
      const space=height-box.height;
      const top=band==='top'?safeTop:band==='middle'?Math.round(space/2):space-12;
      return [box.x-(side==='left'?12:width-64),box.y-top];
    }).toEqual([0,0]);
    await expect(page.locator('body')).toHaveAttribute('data-sidebar-mode','floating');
    await expect(nav).toBeHidden();
  };
  for (const side of ['left','right']) {
    for (const [band,y] of [['top',100],['bottom',810],['middle',450]]) {
      await dragToolbar(side==='left'?180:1260,y);
      await expect(popover).toBeHidden();
      await checkAnchor(side,band);
    }
  }
  await dragToolbar(50,70,true);
  await checkAnchor('right','middle');
  await handle.click();
  await checkAnchor('right','middle');
  await trigger.click(); await expect(popover).toHaveAttribute('data-side','left');
  await screenshots('04-popover-left');
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(toolbar).toBeVisible(); await expect(nav).toBeHidden();
  await checkAnchor('right','middle');
  await page.getByRole('button',{name:'固定到左侧',exact:true}).click();
  await expect(nav).toBeVisible(); await expect(nav).toHaveCSS('width','360px');
  await expect(toolbar).toHaveCount(0);
  await expect(editor).toHaveValue('Retain this sidebar draft');
  await checkHeaderAlignment();
  await reader.locator('[data-pane-action=split-right]').click();
  await expect(page.locator('[data-panel=conversation]:visible')).toHaveCount(2);
  await splitter.dblclick();
  await screenshots('05-split-floating');
  await page.setViewportSize({width:540,height:700});
  await checkAnchor('right','middle');
  await expect.poll(async()=>{const box=await toolbar.boundingBox();return box.x+box.width}).toBeLessThanOrEqual(532);
  await page.evaluate(()=>window.NitraTheme.apply('dark'));
  await trigger.click(); await expect(popover).toBeVisible();
  assert.deepEqual(errors,[]);
});

test('panel overrides preserve nested gutters, active leaf and composer identity', async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve('bin'));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
  await page.goto(app.url);
  await page.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const leaves = page.locator('[data-panel=conversation]:visible');
  const input = leaves.first().locator('textarea.aui-composer-input');
  await input.fill('Retained draft');
  const original = await input.elementHandle();
  await leaves.first().locator('[data-pane-action=split-right]').click();
  await leaves.first().locator('.pane-split-directions').click();
  await page.getByRole('menuitem',{name:'向下分屏'}).click();
  await expect(leaves).toHaveCount(3);
  await expect(page.locator('[data-panel-active]:visible')).toHaveCount(1);
  const sidebar = page.locator('[data-panel=sidebar]');
  await expect(sidebar).toHaveCSS('border-radius','14px');
  const checkGap = async gap => {
    const [left,right,bottom] = await leaves.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect())
      .sort((a,b) => a.y-b.y || a.x-b.x));
    const nav = await sidebar.boundingBox();
    assert.equal(left.x - nav.x - nav.width,gap);
    assert.equal(right.x - left.right,gap);
    assert.equal(bottom.y - left.bottom,gap);
    assert.equal(bottom.x,left.x);
    assert.equal(bottom.bottom,right.bottom);
  };
  await checkGap(6);
  await page.evaluate(() => {
    const style = document.documentElement.style;
    style.setProperty('--sidebar-panel-radius','0px');
    style.setProperty('--panel-radius','19px');
    style.setProperty('--layout-gap','12px');
    style.setProperty('--conversation-panel-background','rgb(235, 236, 237)');
  });
  await checkGap(12);
  await expect(sidebar).toHaveCSS('border-radius','0px');
  for (const leaf of await leaves.all()) {
    await expect(leaf).toHaveCSS('border-radius','19px');
    await expect(leaf).toHaveCSS('background-color','rgb(235, 236, 237)');
  }
  await expect(leaves.first().locator('.aui-thread-root')).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  await page.evaluate(() => document.documentElement.style.setProperty('--layout-gap','0px'));
  await checkGap(0);
  await expect(page.locator('.pane-layout-divider[data-direction=horizontal]')).toHaveCSS('width','8px');
  assert(await original.evaluate(node => node.isConnected && node.value === 'Retained draft'));
  await expect(page.locator('#panel-inspector')).toHaveCount(0);
});


test('floating list retains real expanded groups and its scroll position between openings', {timeout:45000}, async t => {
  const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY),path.resolve('bin'));
  t.after(()=>app.close());
  const fixtureFile=path.join(path.dirname(app.repository),'provider.json');
  const data=JSON.parse(await readFile(fixtureFile,'utf8'));
  data.sessions.push(...Array.from({length:35},(_,i)=>({...data.sessions[0],id:`scroll-fixture-${i}`,name:`Scroll fixture ${i}`,preview:`Scroll fixture ${i}`})));
  codexFixture.writeSnapshot(fixtureFile,data);
  await app.request('/api/sessions?refresh=1');
  const browser=await chromium.launch({headless:true,...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
  await page.goto(app.url);
  const nav=page.locator('#workspaceSharedList');
  await expect(nav.locator('#sessionBrowserList')).toHaveAttribute('aria-busy','false');
  for(let i=0;i<4;i++) await nav.locator('[data-conversation-group-more]').click();
  const rows=await nav.locator('[data-conversation-session]').count();
  assert(rows>=20);
  await page.locator('.workspace-shared-list-resize').dblclick();
  const trigger=page.getByRole('button',{name:'对话列表',exact:true});
  await trigger.click();
  const list=nav.locator('#sessionBrowserList');
  await list.evaluate(node=>{node.scrollTop=160});
  await expect.poll(()=>list.evaluate(node=>node.scrollTop)).toBe(160);
  await trigger.click(); await trigger.click();
  await expect.poll(()=>list.evaluate(node=>node.scrollTop)).toBe(160);
  assert.equal(await nav.locator('[data-conversation-session]').count(),rows);
});
