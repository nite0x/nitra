import {splitConversation} from '../fixtures/split-conversation.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile,mkdir} from 'node:fs/promises';
import {build} from 'esbuild';
import codexFixture from '../fixtures/desktop-codex.cjs';
import {chromium,expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

for (const platform of ['browser','macos','windows']) test(`${platform} docked sidebar and compact toolbar retain the same list, readers and drafts`, {timeout:90000}, async t => {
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
  await expect(page.locator('.window-destinations [data-view=assistant] .window-nav-label')).toHaveText('Nitra Bot');
  await expect(nav.locator('#sessionBrowserList')).toHaveAttribute('aria-busy','false');
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const reader=page.locator('[data-panel=conversation]:visible');
  const editor=reader.locator('textarea.aui-composer-input');
  const checkHeaderAlignment=async () => {
    const sidebarIcon=await page.locator('.window-header-leading .window-utility-button svg').first().boundingBox();
    const paneIcon=await reader.locator('.chat-panel-actions > .chat-workspace-context > summary svg').first().boundingBox();
    assert(sidebarIcon && paneIcon);
    assert.equal(sidebarIcon.y+sidebarIcon.height/2,23,'Sidebar controls include the canvas inset and panel border');
    assert.equal(paneIcon.y+paneIcon.height/2,23,'Conversation actions share the sidebar center line');
  };
  await checkHeaderAlignment();
  await editor.fill('Retain this sidebar ');
  await editor.press('End');
  await page.locator('.window-functions').hover();
  const projectItem=page.locator('.window-functions-menu [data-view=projects]');
  await projectItem.hover();
  await expect(editor).toBeFocused();
  await page.mouse.move(700,500);
  await expect(projectItem).toBeHidden();
  await page.keyboard.type('draft');
  await expect(editor).toHaveValue('Retain this sidebar draft');

  const resizeSidebar=async (width,expected) => {
    await page.setViewportSize({width,height:900});
    await expect(page.locator('body')).toHaveAttribute('data-sidebar-mode',expected);
  };
  const listPopover=page.locator('.sidebar-conversation-popover');
  await resizeSidebar(480,'compact');
  await page.locator('.window-conversations-trigger').click();
  const sessionRow=listPopover.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first();
  await expect(sessionRow).toBeVisible();
  const openList=await listPopover.elementHandle();
  for (const [width,expected] of [[400,'floating'],[480,'compact']]) {
    await resizeSidebar(width,expected);
    await expect(page.locator('.floating-toolbar-drag')).toHaveCount(expected==='floating'?1:0);
    await expect(sessionRow).toBeVisible();
    assert.ok(await openList.evaluate(node=>node.isConnected),'keep the open list mounted across toolbar modes');
  }
  await resizeSidebar(1440,'docked');
  await expect(listPopover).toBeHidden();
  await expect(nav).toBeVisible();
  await editor.focus();
  await resizeSidebar(480,'compact');
  await expect(page.locator('.window-conversations-trigger')).toHaveAttribute('aria-expanded','false');
  await expect(nav).toBeHidden();
  await expect(editor).toBeFocused();
  await resizeSidebar(1440,'docked');
  await expect(nav).toBeVisible();
  const retained=await editor.elementHandle();
  const screenshots=async name => {
    if (!process.env.NITRA_SCREENSHOTS || platform!=='macos') return;
    await mkdir(process.env.NITRA_SCREENSHOTS,{recursive:true});
    await page.screenshot({animations:'disabled',path:path.join(process.env.NITRA_SCREENSHOTS,name+'.png')});
  };
  await screenshots('01-docked');
  // Sample the actual transition without depending on host frame timing.
  await page.locator('#workspacePages').evaluate(async stage=>{
    const toggle=()=>document.querySelector('.workspace-shared-list-resize').dispatchEvent(new MouseEvent('dblclick'));
    const edge=document.querySelector('.workspace-shared-list-resize');
    const sample=ms=>{
      const [animation]=edge.getAnimations();
      animation.pause();
      animation.currentTime=ms;
      const {width,right}=stage.getBoundingClientRect();
      if(Math.abs(width-stage.clientWidth)>1 || getComputedStyle(stage).transform!=='none')
        throw Error('The transition should never stretch the conversation text');
      const offset=new DOMMatrixReadOnly(getComputedStyle(edge).transform).m41;
      return {left:stage.offsetLeft+offset,right,width:stage.clientWidth};
    };
    toggle();
    const start=sample(0), midway=sample(45);
    if(start.width!==midway.width || midway.left>=start.left || midway.left<=68)
      throw Error('Collapse should move the edge without reflowing the reader');
    toggle();
    const reverse=sample(0), expanding=sample(45);
    if(Math.abs(reverse.left-midway.left)>1 || expanding.left<=reverse.left ||
       reverse.width!==expanding.width || Math.abs(expanding.right-start.right)>1)
      throw Error('Reversing should continue from the visible edge and keep the right edge fixed');
    edge.getAnimations()[0].finish();
    await Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().duration===180).map(a=>a.finished));
  });
  const splitter=page.locator('.workspace-shared-list-resize');
  const dragWidth=async (target,release=true) => {
    await splitter.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
    const box=await splitter.boundingBox();
    await page.mouse.move(box.x+box.width/2,450); await page.mouse.down();
    await page.mouse.move(target,450,{steps:10});
    if (release) await page.mouse.up();
  };
  await dragWidth(650);
  await expect(page.locator('body')).toHaveAttribute('data-sidebar-mode','docked');
  await expect(nav).toHaveCSS('width','360px');
  await dragWidth(110,false);
  await expect(page.locator('body')).toHaveAttribute('data-sidebar-mode','compact');
  await expect(nav).toBeHidden();
  await expect(page.locator('.floating-toolbar')).toHaveCSS('width','60px');
  await page.mouse.move(286,450);
  await expect(nav).toBeVisible();
  await page.mouse.move(110,450);
  await expect(nav).toBeHidden();
  await page.keyboard.press('Escape'); await page.mouse.up();
  await expect(nav).toHaveCSS('width','360px');
  await dragWidth(110);
  const toolbar=page.locator('.floating-toolbar');
  await expect(toolbar).toBeVisible();
  await expect(toolbar).toHaveCSS('width','60px');
  await expect(nav).toBeHidden();
  await expect(splitter).toBeVisible();
  await expect.poll(async () => (await page.locator('#workspacePages').boundingBox()).x).toBe(68);
  await expect.poll(()=>toolbar.boundingBox()).toEqual({x:4,y:4,width:60,height:892});
  await expect(toolbar).toHaveCSS('border-radius','10px');
  await expect(reader).toHaveCSS('border-radius','10px');
  await expect(toolbar).not.toHaveCSS('box-shadow','none');
  const header=reader.locator('.chat-panel-header');
  assert.equal((await header.boundingBox()).x,69);
  assert.equal((await header.boundingBox()).y,5);
  assert.equal(await reader.evaluate(el=>el.hasAttribute('data-traffic-lights')),false);
  if (platform==='macos') {
    const actions=toolbar.locator('.toolbar-actions-scroll');
    assert.equal((await actions.boundingBox()).y,41);
  }
  const checkToolbar=async () => {
    const buttons=toolbar.locator('.window-utility-button');
    const compact=await toolbar.getAttribute('data-density')==='compact';
    await expect(buttons).toHaveCount(compact?11:8);
    await expect(toolbar.locator('.rail-project')).toHaveCount(0);
    await expect(toolbar.locator('.rail-destinations button')).toHaveCount(compact?3:0);
    await expect(toolbar.locator('.window-functions')).toHaveCount(compact?0:1);
    await expect(toolbar.locator('.rc-dock')).toBeVisible();
    await expect(toolbar.locator('[data-view=assistant]')).toBeVisible();
    await expect(buttons.nth(compact?10:7)).toHaveClass(/sidebar-float-button/);
    await expect(page.locator('.sidebar-mode-button')).toHaveCount(0);
    if (compact) {
      await expect(toolbar.locator('.window-conversations-trigger')).toHaveCount(1);
      await expect(buttons.nth(0)).toHaveAttribute('data-view','assistant');
      await expect(buttons.nth(1)).toHaveClass(/rc-dock/);
      for(const [i,view] of ['projects','issues','tasks'].entries()) await expect(buttons.nth(i+2)).toHaveAttribute('data-view',view);
    }
    await expect(buttons.last()).toHaveCSS('border-radius','8px');
    await toolbar.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
    const boxes=await buttons.evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().toJSON()).sort((a,b)=>a.y-b.y));
    boxes.forEach(({width,height,y},i)=>{
      assert.deepEqual([width,height],[36,36]);
      if(i && i!==(compact?8:6)) assert.equal(y-boxes[i-1].y,(compact?[2,5,10]:[2,7]).includes(i)?48:40);
    });
  };
  await checkToolbar();
  await screenshots('02-compact');
  const trigger=page.locator('.window-conversations-trigger');
  await trigger.click();
  const popover=page.locator('.sidebar-conversation-popover');
  await expect(popover).toBeVisible();
  await expect(nav).toHaveCount(1);
  await expect(nav).toBeVisible();
  await expect(popover).toHaveCSS('border-radius','10px');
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
  await page.reload();
  await expect(toolbar).toBeVisible(); await expect(nav).toBeHidden();
  await expect(toolbar).toHaveCSS('width','60px');
  const modeButton=page.locator('.sidebar-float-button');
  const mode=expected=>expect(page.locator('body')).toHaveAttribute('data-sidebar-mode',expected);
  const mod=await page.evaluate(()=>navigator.platform.startsWith('Mac')?'Meta':'Control');
  await dragWidth(185,false);
  await mode('docked');
  await expect(nav).toHaveCSS('width','360px');
  await page.mouse.move(100,450);
  await mode('compact');
  await page.mouse.move(280,450);
  await mode('docked');
  await page.keyboard.press('Escape'); await page.mouse.up();
  await mode('compact');
  await dragWidth(185);
  await mode('docked'); await expect(nav).toHaveCSS('width','360px');
  const floatButton=page.getByRole('button',{name:'切换为悬浮工具栏',exact:true});
  await floatButton.click(); await mode('floating');
  await expect(floatButton).toHaveCount(0);
  await checkToolbar();
  await modeButton.press(mod+'+b'); await mode('docked');
  const pin=page.getByRole('button',{name:'固定到左侧',exact:true});
  await floatButton.click(); await mode('floating');
  await pin.click(); await mode('compact');
  await floatButton.click(); await mode('floating');
  await pin.click(); await mode('compact');
  await modeButton.click({button:'right'});
  await page.getByRole('menuitemradio',{name:/悬浮工具栏/}).click();
  await mode('floating');
  await page.locator('.floating-toolbar-drag').dblclick(); await mode('compact');
  await modeButton.press(mod+'+b');
  await mode('docked');
  await splitter.focus();
  await page.keyboard.press(mod+'+Shift+b'); await mode('floating');
  await page.reload(); await mode('floating');
  await toolbar.click({position:{x:3,y:100}});
  await page.keyboard.press(mod+'+Shift+b'); await mode('docked');
  await page.emulateMedia({reducedMotion:'reduce'});
  await splitter.focus(); await page.keyboard.press(mod+'+b'); await mode('compact');
  assert.equal(await page.locator('#workspacePages').evaluate(el=>el.getAnimations().length),0);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.keyboard.press(mod+'+Shift+b'); await mode('floating');
  await pin.click(); await mode('compact');
  await modeButton.press(mod+'+b');
  await expect(nav).toBeVisible(); await expect(nav).toHaveCSS('width','360px');
  await expect(toolbar).toHaveCount(0);
  await expect(editor).toHaveValue('Retain this sidebar draft');
  await checkHeaderAlignment();
  await splitConversation(reader);
  await expect(page.locator('[data-panel=conversation]:visible')).toHaveCount(2);
  await splitter.dblclick();
  await expect(toolbar).toHaveCSS('width','60px');
  await expect.poll(()=>reader.evaluateAll(nodes=>nodes.map(el=>getComputedStyle(el).paddingLeft).sort())).toEqual(['0px','0px']);
  await screenshots('05-split-compact');
  await splitConversation(reader.first(), '向下分屏');
  await expect(reader).toHaveCount(3);
  await expect.poll(()=>reader.evaluateAll(nodes=>nodes.filter(el=>el.getBoundingClientRect().left===68).length)).toBe(2);
  await screenshots('06-stacked-compact');
  await page.setViewportSize({width:540,height:900});
  await expect(toolbar).toHaveCSS('width','52px');
  await expect(toolbar).toHaveCSS('overflow-x','hidden');
  await expect(toolbar).toHaveCSS('overflow-y','auto');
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
    const safeTop=48;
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
      await dragToolbar(side==='left'?100:480,y);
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
  await page.setViewportSize({width:540,height:700});
  await checkAnchor('right','middle');
  await expect(toolbar).toHaveCSS('width','52px');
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
  await expect(leaves.locator('.pane-split-control, [aria-label="文件"], [aria-label="关闭面板"]')).toHaveCount(0);
  await splitConversation(leaves.first());
  await expect(leaves.first().getByRole('button',{name:'关闭面板'})).toBeVisible();
  await splitConversation(leaves.first(), '向下分屏');
  await expect(leaves).toHaveCount(3);
  await expect(page.locator('[data-panel-active]:visible')).toHaveCount(1);
  const sidebar = page.locator('[data-panel=sidebar]');
  await expect(sidebar).toHaveCSS('border-radius','10px');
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
  await checkGap(4);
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
  await page.locator('.sidebar-float-button').click();
  const trigger=page.getByRole('button',{name:'对话列表',exact:true});
  await trigger.click();
  const list=nav.locator('#sessionBrowserList');
  await list.evaluate(node=>{node.scrollTop=160});
  await expect.poll(()=>list.evaluate(node=>node.scrollTop)).toBe(160);
  await trigger.click(); await trigger.click();
  await expect.poll(()=>list.evaluate(node=>node.scrollTop)).toBe(160);
  assert.equal(await nav.locator('[data-conversation-session]').count(),rows);
});

for (const platform of ['browser','macos']) test(platform+' conversation list, floating density and smart insets preserve the reader', async t => {
  const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY),path.resolve('bin'));
  t.after(()=>app.close());
  const browser=await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined});
  t.after(()=>browser.close());
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}});
  page.setDefaultTimeout(5000);
  if(platform==='macos') await page.addInitScript({content:(await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8'))+'("macos");'});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(app.url);
  await page.locator('#workspaceSharedList [data-conversation-session]').first().click();
  const editor=page.locator('textarea.aui-composer-input:visible');
  await editor.fill('rail draft');
  const toggle=page.locator('.sidebar-float-button');
  await page.locator('.workspace-shared-list-resize').dblclick();
  const conversations=page.locator('.window-conversations-trigger');
  await conversations.click();
  const panel=page.locator('.sidebar-conversation-popover');
  await expect(panel.locator('#workspaceSharedList #sessionBrowserList')).toBeVisible();
  await expect(page.locator('.rail-projects')).toHaveCount(0);
  await expect(panel.locator('.conversation-scrollbar')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await conversations.click();
  const row=panel.locator('[data-conversation-session][aria-pressed="false"]').first();
  await row.hover();
  await page.mouse.down();
  await page.mouse.move(1400,450,{steps:16});
  await expect(page.locator('.pane-layout-drop-preview')).toHaveAttribute('data-zone','right');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(panel).toBeHidden();
  await page.locator('.sidebar-float-button').click();
  const toolbar=page.locator('.floating-toolbar');
  await expect(toolbar).toHaveAttribute('data-density','standard');
  const content=page.locator('.aui-thread-viewport-footer:visible');
  const center=await content.boundingBox();
  assert.ok(Math.abs(center.x+center.width/2-720)<3);
  await page.setViewportSize({width:800,height:660});
  await expect(toolbar).toHaveAttribute('data-density','standard');
  await expect.poll(async()=> (await content.boundingBox()).x).toBeGreaterThanOrEqual(70);
  await expect.poll(async()=> (await toolbar.boundingBox()).y).toBeLessThan(200);
  const grip=await page.locator('.floating-toolbar-drag').boundingBox();
  await page.mouse.move(grip.x+18,grip.y+3);
  await page.mouse.down();
  await page.mouse.move(780,10,{steps:8});
  await page.mouse.up();
  const right=async()=>{const b=await content.boundingBox();return b.x+b.width};
  await expect.poll(right).toBeLessThanOrEqual(730);
  await expect.poll(async()=> (await toolbar.boundingBox()).y).toBe(48);
  const canvas=await page.locator('#workspacePages').boundingBox();
  await toggle.click({button:'right'});
  await page.getByRole('menuitemcheckbox',{name:/智能避让/}).click();
  await expect.poll(right).toBeGreaterThan(750);
  assert.deepEqual(await page.locator('#workspacePages').boundingBox(),canvas);
  await expect(editor).toHaveValue('rail draft');
  await page.reload();
  await expect.poll(right).toBeGreaterThan(750);
  await expect.poll(async()=> (await toolbar.boundingBox()).x).toBe(736);
  await page.setViewportSize({width:800,height:380});
  await expect(toolbar).toHaveAttribute('data-density','minimal');
  await expect(toolbar.locator('.window-utility-button')).toHaveCount(4);
  await page.locator('.window-functions').click();
  await page.getByRole('menuitemcheckbox',{name:/智能避让/}).click();
  await expect.poll(right).toBeLessThanOrEqual(730);
  await page.setViewportSize({width:1440,height:900});
  await expect(toolbar).toHaveAttribute('data-density','standard');
  await expect(conversations).toBeVisible();
  await page.locator('.window-functions').click();
  await page.getByRole('menuitemcheckbox',{name:/极简悬浮栏/}).click();
  await expect(toolbar).toHaveAttribute('data-density','minimal');
  await page.locator('.window-functions').click();
  await page.getByRole('menuitemcheckbox',{name:/极简悬浮栏/}).click();
  await expect(toolbar).toHaveAttribute('data-density','standard');
  // Only the top reader intersects a top-right toolbar in this stacked layout.
  await page.setViewportSize({width:800,height:1300});
  await splitConversation(page.locator('[data-panel=conversation]:visible').first(),'向下分屏');
  const readers=page.locator('[data-panel=conversation]:visible');
  await expect(readers).toHaveCount(2);
  await expect.poll(()=>readers.evaluateAll(nodes=>nodes
    .sort((a,b)=>a.getBoundingClientRect().top-b.getBoundingClientRect().top)
    .map(node=>parseFloat(getComputedStyle(node.querySelector('.chat-reading')).marginRight)>0)))
    .toEqual([true,false]);
  assert.deepEqual(errors,[]);
});
