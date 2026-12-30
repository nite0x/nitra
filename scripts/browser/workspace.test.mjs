// Browser regression suite: shell.test.mjs, panes.test.mjs, layout-persistence.test.mjs, startup.test.mjs, background.test.mjs, navigation-history.test.mjs, window-drag.test.mjs, settings-navigation.test.mjs
import {startBrowserApp} from "../fixtures/browser-app.mjs";
import codexFixture from "../fixtures/desktop-codex.cjs";
import {splitConversation} from "../fixtures/split-conversation.mjs";
import {chromium, expect} from "@playwright/test";
import {build} from "esbuild";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdir, open, readFile} from "node:fs/promises";
import path from "node:path";
import {test} from "node:test";

test('fresh floating navigation keeps the composer centered and shares both previews', {timeout:60000}, async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY),path.resolve('bin'));
  t.after(() => app.close());
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
  const screenshots = process.env.NITRA_SCREENSHOTS;
  const capture = async name => {
    if (!screenshots) return;
    await mkdir(screenshots,{recursive:true});
    await page.screenshot({path:path.join(screenshots,name+'.png')});
  };
  await page.route(/\/api\/runs(\?|$)/,route => route.fulfill({json:app.sessions.map((item,index)=>({
    kind:'agent',session:item.id,id:String(index),started:Math.floor(Date.now()/1000)-60,
    project:'Browser fixture',title:index?'Review navigation':'Verify project changes',status:index?'running':'waiting',request_kind:index?'':'approval',
  }))}));
  await page.goto(app.url);
  const toolbar = page.locator('.floating-toolbar');
  const editor = page.locator('textarea.aui-composer-input:visible');
  await expect(toolbar).toHaveAttribute('data-density','standard');
  await expect(editor).toBeVisible();
  await expect(toolbar.locator('.rc-dock')).toBeVisible();
  await expect.poll(async () => (await toolbar.boundingBox()).y).toBe(48);
  for (const [width,height] of [[1024,700],[1280,800],[1440,900],[1728,1117],[1920,1080]]) {
    await page.setViewportSize({width,height});
    await expect.poll(async () => {
      const box = await page.locator('.aui-thread-viewport-footer:visible').boundingBox();
      return Math.abs(box.x+box.width/2-width/2);
    }).toBeLessThan(1);
    assert.equal((await page.locator('#workspacePages').boundingBox()).x,0);
    const box = await toolbar.boundingBox();
    assert.equal(box.x,12);
    assert.ok(box.y+box.height<height);
    if (width===1024) await capture('small');
  }
  await page.setViewportSize({width:1440,height:900});
  for (const [mode,accent] of [['light','blue'],['dark','graphite'],['light','graphite']]) {
    await page.evaluate(choice=>window.NitraTheme.apply({...window.NitraTheme.current(),...choice}),{mode,accent});
    await capture(mode+'-'+accent);
  }
  await editor.fill('保留对话草稿');
  const dock = toolbar.locator('.rc-dock');
  await dock.hover();
  const runs = page.locator('.rc-preview-body');
  await expect(runs.locator('.rc-card')).toHaveCount(2);
  await capture('runs');
  await toolbar.locator('.window-conversations-trigger').hover();
  const list = page.locator('.sidebar-conversation-popover');
  await expect(list).toBeVisible();
  await expect(runs).toBeHidden();
  await list.hover();
  await list.locator('.session-collection-toggle').first().click();
  await expect(list.locator('[data-conversation-session]')).toHaveCount(2);
  await capture('list');
  await list.getByRole('searchbox').focus();
  await page.mouse.move(700,500);
  await page.waitForTimeout(400);
  await expect(list).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await editor.focus();
  for (let i=0;i<3;i++) {
    await page.locator('.sidebar-float-button').click();
    await expect(page.locator('#workspaceSharedList')).toBeVisible();
    if (!i) await capture('wide');
    await page.locator('.sidebar-float-button').click();
    await expect(toolbar).toBeVisible();
    await expect(editor).toHaveValue('保留对话草稿');
    await expect(editor).toBeFocused();
  }
  await toolbar.locator('[data-tool=search]').click();
  await expect(page.locator('#globalSearch')).toBeVisible();
  await page.keyboard.press('Escape');
  await toolbar.locator('.window-sidebar-settings').click();
  await expect(page.locator('#appearanceTitle')).toBeVisible();
  await toolbar.locator('.window-sidebar-settings').click();
  await expect(editor).toHaveValue('保留对话草稿');
  await toolbar.locator('.window-conversations-trigger').click();
  await list.locator('[data-conversation-session]').first().click();
  await expect(list).toBeHidden();
  await expect(page).toHaveURL(new RegExp(app.sessions.map(session=>session.id).join('|')));
  await toolbar.locator('[data-tool=new]').click();
  await expect(page.getByRole('heading',{name:'想完成什么？'})).toBeVisible();
});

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
  await app.openWithProjectExpanded(page);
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
  await resizeSidebar(480,'floating');
  await page.locator('.window-conversations-trigger').click();
  const sessionRow=listPopover.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first();
  await expect(sessionRow).toBeVisible();
  const openList=await listPopover.elementHandle();
  for (const [width,expected] of [[400,'floating'],[480,'floating']]) {
    await resizeSidebar(width,expected);
    await expect(page.locator('.floating-toolbar-drag')).toHaveCount(1);
    await expect(sessionRow).toBeVisible();
    assert.ok(await openList.evaluate(node=>node.isConnected),'keep the open list mounted across toolbar modes');
  }
  await resizeSidebar(1440,'docked');
  await expect(listPopover).toBeHidden();
  await expect(nav).toBeVisible();
  await editor.focus();
  await resizeSidebar(480,'floating');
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
      const mask=stage.querySelector('.workspace-sidebar-mask');
      const [animation]=[...edge.getAnimations(),...mask.getAnimations()];
      animation.pause();
      animation.currentTime=ms;
      const {width,right}=stage.getBoundingClientRect();
      if(Math.abs(width-stage.clientWidth)>1 || getComputedStyle(stage).transform!=='none')
        throw Error('The transition should never stretch the conversation text');
      const offset=stage.offsetLeft ? new DOMMatrixReadOnly(getComputedStyle(edge).transform).m41 : mask.getBoundingClientRect().width;
      return {left:stage.offsetLeft+offset,right,width:stage.clientWidth};
    };
    toggle();
    const start=sample(0), midway=sample(45);
    if(start.width!==midway.width || midway.left>=start.left || midway.left<=0)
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
  await expect(page.locator('body')).toHaveAttribute('data-sidebar-mode','floating');
  await expect(nav).toBeHidden();
  await expect(page.locator('.floating-toolbar')).toHaveCSS('width','52px');
  await page.mouse.move(286,450);
  await expect(nav).toBeVisible();
  await page.mouse.move(110,450);
  await expect(nav).toBeHidden();
  await page.keyboard.press('Escape'); await page.mouse.up();
  await expect(nav).toHaveCSS('width','360px');
  await dragWidth(110);
  const toolbar=page.locator('.floating-toolbar');
  await expect(toolbar).toBeVisible();
  await expect(toolbar).toHaveCSS('width','52px');
  await expect(nav).toBeHidden();
  await expect(splitter).toBeHidden();
  await expect.poll(async () => (await page.locator('#workspacePages').boundingBox()).x).toBe(0);
  await expect(toolbar).toHaveCSS('border-radius','14px');
  await expect(toolbar).not.toHaveCSS('box-shadow','none');
  assert.equal(await reader.evaluate(el=>el.hasAttribute('data-traffic-lights')),platform==='macos');
  const checkToolbar=async () => {
    const buttons=toolbar.locator('.window-utility-button');
    await expect(buttons).toHaveCount(8);
    await expect(toolbar.locator('.rail-project')).toHaveCount(0);
    await expect(toolbar.locator('.rail-destinations button')).toHaveCount(0);
    await expect(toolbar.locator('.window-functions')).toHaveCount(1);
    await expect(toolbar.locator('.rc-dock')).toBeVisible();
    await expect(toolbar.locator('[data-view=assistant]')).toBeVisible();
    await expect(buttons.nth(7)).toHaveClass(/sidebar-float-button/);
    await expect(page.locator('.sidebar-mode-button')).toHaveCount(0);
    await expect(toolbar.locator('.window-conversations-trigger')).toHaveCount(1);
    await expect.poll(()=>buttons.evaluateAll(nodes=>nodes.sort((a,b)=>a.getBoundingClientRect().y-b.getBoundingClientRect().y).slice(0,2).map(el=>el.dataset.view))).toEqual(["assistant","runs"]);
    await expect(toolbar.locator('.floating-toolbar-drag')).toBeVisible();
    await expect(buttons.last()).toHaveCSS('border-radius','8px');
    await toolbar.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
    const boxes=await buttons.evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().toJSON()).sort((a,b)=>a.y-b.y));
    boxes.forEach(({width,height,y},i)=>{
      assert.deepEqual([width,height],[36,36]);
      if(i) assert.equal(y-boxes[i-1].y,[2,6].includes(i)?48:40);
    });
  };
  await checkToolbar();
  await screenshots('02-floating');
  const trigger=page.locator('.window-conversations-trigger');
  await trigger.click();
  const popover=page.locator('.sidebar-conversation-popover');
  await expect(popover).toBeVisible();
  await expect(nav).toHaveCount(1);
  await expect(nav).toBeVisible();
  await expect(popover).toHaveCSS('border-radius','12px');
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
  await expect(toolbar).toHaveCSS('width','52px');
  const modeButton=page.locator('.sidebar-float-button');
  const mode=expected=>expect(page.locator('body')).toHaveAttribute('data-sidebar-mode',expected);
  const mod=await page.evaluate(()=>navigator.platform.startsWith('Mac')?'Meta':'Control');
  const pin=page.getByRole('button',{name:'固定侧边栏',exact:true});
  await pin.click();
  await mode('docked'); await expect(nav).toHaveCSS('width','360px');
  const floatButton=page.getByRole('button',{name:'切换为悬浮工具栏',exact:true});
  await floatButton.click(); await mode('floating');
  await expect(floatButton).toHaveCount(0);
  await checkToolbar();
  await modeButton.press(mod+'+b'); await mode('docked');
  await floatButton.click(); await mode('floating');
  await pin.click(); await mode('docked');
  await floatButton.click(); await mode('floating');
  await pin.click(); await mode('docked');
  await modeButton.click({button:'right'});
  await page.getByRole('menuitemradio',{name:/悬浮工具栏/}).click();
  await mode('floating');
  await page.locator('.floating-toolbar-drag').dblclick();
  await mode('docked');
  await splitter.focus();
  await page.keyboard.press(mod+'+Shift+b'); await mode('floating');
  await page.reload(); await mode('floating');
  await toolbar.click({position:{x:3,y:100}});
  await page.keyboard.press(mod+'+Shift+b'); await mode('docked');
  await page.emulateMedia({reducedMotion:'reduce'});
  await splitter.focus(); await page.keyboard.press(mod+'+b'); await mode('floating');
  assert.equal(await page.locator('#workspacePages').evaluate(el=>el.getAnimations().length),0);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.keyboard.press(mod+'+Shift+b'); await mode('docked');
  await expect(nav).toBeVisible(); await expect(nav).toHaveCSS('width','360px');
  await expect(toolbar).toHaveCount(0);
  await expect(editor).toHaveValue('Retain this sidebar draft');
  await checkHeaderAlignment();
  await splitConversation(reader);
  await expect(page.locator('[data-panel=conversation]:visible')).toHaveCount(2);
  await splitter.dblclick();
  await expect(toolbar).toHaveCSS('width','52px');
  await expect.poll(()=>reader.evaluateAll(nodes=>nodes.map(el=>getComputedStyle(el).paddingLeft).sort())).toEqual(['0px','0px']);
  await screenshots('05-split-floating');
  await splitConversation(reader.first(), '向下分屏');
  await expect(reader).toHaveCount(3);
  await expect.poll(()=>reader.evaluateAll(nodes=>nodes.filter(el=>el.getBoundingClientRect().left===4).length)).toBe(2);
  const checkSplitTitles = async () => {
    await expect.poll(() => reader.evaluateAll(nodes => nodes.map(node => {
      const header = node.querySelector('.chat-panel-header');
      const box = header.getBoundingClientRect();
      return [box.height, box.x + parseFloat(getComputedStyle(header).paddingLeft) - (box.x < 76 && box.y < 36 && document.documentElement.dataset.workhubPlatform === 'macos' ? 82 : box.x + 12)];
    }))).toEqual([[36,0],[36,0],[36,0]]);
  };
  await checkSplitTitles();
  const grip=toolbar.locator('.floating-toolbar-drag');
  const pull=async (x,cancel=false) => {
    const box=await grip.boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+4);
    await page.mouse.down();
    await page.mouse.move(x,340,{steps:8});
    if(cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
  };
  const savedPlacement=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('workhub:sidebar-layout:v2')));
  await pull(340,true); await mode('floating');
  await pull(1100); await mode('floating');
  await expect(toolbar).toHaveAttribute('data-edge','right');
  await checkSplitTitles();
  const detached=await savedPlacement();
  assert.equal(detached.mode,'floating');
  assert.equal(detached.toolbarPosition.anchor,'middle-right');
  await pull(2,true); await mode('floating');
  assert.deepEqual(await savedPlacement(),detached);
  await pull(2); await mode('floating');
  assert.equal((await savedPlacement()).mode,'floating');
  assert.equal((await savedPlacement()).toolbarPosition.anchor,'middle-left');
  await expect(reader).toHaveCount(3);
  await expect.poll(()=>reader.evaluateAll(nodes=>nodes.filter(el=>el.getBoundingClientRect().left===4).length)).toBe(2);
  await expect(page.locator('.floating-toolbar')).toHaveCount(1);
  await screenshots('06-stacked-floating');
  await page.setViewportSize({width:540,height:900});
  await expect(toolbar).toHaveCSS('width','52px');
  await expect(toolbar).toHaveCSS('overflow-x','hidden');
  await expect(toolbar).toHaveCSS('overflow-y','auto');
  await trigger.click();
  const handle=page.locator('.floating-toolbar-drag');
  const dragToolbar=async (x,y,cancel=false) => {
    const box=await handle.boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2); await page.mouse.down();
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
  for (const [edge,y,side] of [['top',40,'bottom'],['bottom',860,'top']]) {
    await dragToolbar(270,y);
    await expect(toolbar).toHaveAttribute('data-edge',edge);
    await expect(toolbar).toHaveCSS('height','52px');
    await trigger.click();
    await expect(popover).toHaveAttribute('data-side',side);
    await page.keyboard.press('Escape');
  }
  await dragToolbar(480,450);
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
  await page.evaluate(()=>window.NitraTheme.apply({...window.NitraTheme.current(), mode:'dark'}));
  await trigger.click(); await expect(popover).toBeVisible();
  assert.deepEqual(errors,[]);
});

test('panel overrides preserve nested gutters, active leaf and composer identity', async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve('bin'));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
  await app.openWithProjectExpanded(page);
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
  await expect(sidebar).toHaveCSS('border-radius','12px');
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
  await app.openWithProjectExpanded(page);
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
  await app.openWithProjectExpanded(page);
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
  await expect(panel.locator('.overlay-scrollbar > div')).toHaveCSS('opacity','0');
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

for (const entry of ['browser','desktop-chrome']) test(`${entry} project title drag creates a project conversation and preserves drafts through narrow pane mode`, {timeout:90000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build the embedded frontend and backend first.');
  const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY),path.resolve('bin'));
  t.after(()=>app.close());
  const browser=await chromium.launch({headless:true,...(process.env.NITRA_BROWSER_EXECUTABLE?{executablePath:process.env.NITRA_BROWSER_EXECUTABLE}:{})});
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:1800,height:1000},locale:'zh-CN'});
  if(entry==='desktop-chrome') {
    const chrome=await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8');
    await context.addInitScript({content:chrome+'("windows");'});
  }
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(12000);
  const nav=page.locator('#workspaceSharedList');
  await app.openWithProjectExpanded(page);
  await expect(nav.locator('#sessionBrowserList')).toHaveAttribute('aria-busy','false');
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const frames=page.locator('.workspace-page:visible');
  await expect(frames).toHaveCount(1);
  const initialFrame=await frames.first().elementHandle();
  const drag=async(zone,{cancel=false,rail=false}={})=>{
    if(rail && !await nav.isVisible()) await page.locator('.window-conversations-trigger').click();
    const title=nav.locator('[data-project-drag]').first();
    await expect(title).toBeVisible();
    const source=await title.boundingBox();
    const box=await page.locator('#workspacePages').boundingBox();
    assert(source&&box);
    const x=zone==='right'?box.x+box.width-12:box.x+box.width*0.75;
    const y=box.y+box.height*0.5;
    await page.mouse.move(source.x+source.width/2,source.y+source.height/2);
    await page.mouse.down();
    await page.mouse.move(source.x+source.width/2+10,source.y+source.height/2,{steps:2});
    await page.mouse.move(x,y,{steps:12});
    const preview=page.locator('.pane-layout-drop-preview');
    await expect(preview).toHaveAttribute('data-zone',zone);
    await expect(preview).toContainText('Browser fixture');
    if(cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(preview).toHaveCount(0);
  };
  // Escape cancels the same gesture without sorting or creating a draft.
  await drag('right',{cancel:true});
  await expect(frames).toHaveCount(1);
  await drag('right');
  await expect(frames).toHaveCount(2);
  const draft=frames.nth(1);
  const editor=draft.locator('textarea.aui-composer-input');
  await expect(editor).toBeVisible();
  await editor.fill('preserved project draft');
  const draftElement=await frames.nth(1).elementHandle();
  await page.locator('.workspace-shared-list-resize').dblclick();
  await drag('right',{rail:true,cancel:true});
  await expect(editor).toHaveValue('preserved project draft');
  await drag('center',{rail:true});
  await expect(page.locator('.sidebar-conversation-popover')).toHaveCount(0);
  await page.locator('.sidebar-float-button').click();
  await expect(frames).toHaveCount(2);
  assert(await initialFrame.evaluate(node=>node.isConnected));
  assert(await draftElement.evaluate(node=>node.isConnected&&node.hidden));
  const newDraft=frames.nth(1);
  const newEditor=newDraft.locator('textarea.aui-composer-input');
  await expect(newEditor).toHaveValue('');
  await newEditor.fill('Project drop end-to-end');
  await expect(newDraft.locator('.aui-composer-send')).toBeEnabled();
  const created=page.waitForResponse(response=>response.url().endsWith('/api/sessions/new'));
  await newEditor.press('Enter');
  const response=await created;
  assert(response.ok(),await response.text());
  const request=response.request().postDataJSON();
  assert.equal(request.project_id,app.project.id);
  assert.equal(request.cwd,app.repository);
  assert.equal(request.text,'Project drop end-to-end');
  const result=await response.json();
  const bindings=await app.request(`/api/sessions/${result.session.id}/bindings`);
  const primary=bindings.bindings.find(binding=>binding.role==='primary');
  assert.equal(primary.project_id,app.project.id);
  assert.equal(primary.directory,app.repository);
  await expect(newDraft.getByText('Reviewed the selected directory.',{exact:true})).toBeVisible();
  // Unequal split pane widths across the 48rem breakpoint must keep composer position and height aligned.
  const divider=await page.locator('.pane-layout-divider').first().boundingBox();
  assert(divider);
  await page.mouse.move(divider.x+divider.width/2,divider.y+divider.height/2);
  await page.mouse.down();
  await page.mouse.move(divider.x+divider.width/2-350,divider.y+divider.height/2,{steps:8});
  await page.mouse.up();
  const paneBoxes=await frames.evaluateAll(list=>list.map(el=>el.getBoundingClientRect()).sort((a,b)=>a.x-b.x));
  assert(paneBoxes[0].width<600 && paneBoxes[1].width>850,`expected unequal split widths, got ${paneBoxes.map(b=>b.width).join(', ')}`);
  const composers=await Promise.all([0,1].map(i=>frames.nth(i).locator('[data-slot="aui_composer-shell"]').boundingBox()));
  assert(composers[0] && composers[1]);
  assert(Math.abs(composers[0].y-composers[1].y)<=1,`composer top misaligned: ${composers[0].y} vs ${composers[1].y}`);
  assert(Math.abs(composers[0].height-composers[1].height)<=1,`composer height mismatch: ${composers[0].height} vs ${composers[1].height}`);
  assert(Math.abs((composers[0].y+composers[0].height)-(composers[1].y+composers[1].height))<=1,`composer bottom misaligned`);
  await page.setViewportSize({width:900,height:1000});
  await expect(page.locator('#workspaceNarrowPanes')).toBeVisible();
  await expect(frames).toHaveCount(1);
  const stack=page.locator('#workspaceNarrowPanes');
  await stack.click();
  const cards=page.locator('.pane-stack-card');
  await expect(cards).toHaveCount(2);
  await expect(cards.last()).toContainText('Reviewed the selected directory.');
  if(process.env.NITRA_TEST_ARTIFACT_DIR) {
    await mkdir(process.env.NITRA_TEST_ARTIFACT_DIR,{recursive:true});
    await page.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR,`${entry}-stack.png`)});
  }
  await page.setViewportSize({width:900,height:190});
  const list=page.locator('#pane-stack-list');
  await list.hover({position:{x:50,y:55}});
  await expect.poll(()=>list.evaluate(node=>node.scrollHeight>node.clientHeight)).toBe(true);
  await page.mouse.wheel(0,300);
  await expect.poll(()=>list.evaluate(node=>node.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(cards).toHaveCount(0);
  await page.setViewportSize({width:900,height:1000});
  await stack.click();
  await cards.first().click();
  assert(await initialFrame.isVisible());
  await page.setViewportSize({width:1800,height:1000});
  await expect(frames).toHaveCount(2);
  if(process.env.NITRA_TEST_ARTIFACT_DIR) {
    await mkdir(process.env.NITRA_TEST_ARTIFACT_DIR,{recursive:true});
    await page.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR,`${entry}-project-drop.png`)});
  }
  assert.deepEqual(errors,[]);
});

for (const entry of ['browser','desktop-chrome']) test(`${entry} run center stays beside conversations across navigation and reload`, {timeout:90000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build the embedded frontend and backend first.');
  const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY),path.resolve('bin'));
  t.after(()=>app.close());
  const browser=await chromium.launch({headless:true,...(process.env.NITRA_BROWSER_EXECUTABLE?{executablePath:process.env.NITRA_BROWSER_EXECUTABLE}:{})});
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:1800,height:1000},locale:'zh-CN'});
  if(entry==='desktop-chrome') {
    const chrome=await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8');
    await context.addInitScript({content:chrome+'("windows");'});
  }
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(12000);
  const nav=page.locator('#workspaceSharedList');
  const chatPath='/api/sessions/'+app.sessions[1].id+'/chat';
  await app.request(chatPath,'POST',{request_id:'monitor-second',text:'[run-center]',allow_shared:true});
  await expect.poll(async()=>(await app.request(chatPath)).status).toBe('completed');
  await app.openWithProjectExpanded(page);
  await expect(nav.locator('#sessionBrowserList')).toHaveAttribute('aria-busy','false');
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const frames=page.locator('.workspace-page:visible');
  await expect(frames).toHaveCount(1);
  const pane=page.locator('[data-pane-type="runs"]');
  const drag=async(source,zone,cancel=false)=>{
    const start=await source.boundingBox();
    const box=await page.locator('#workspacePages').boundingBox();
    assert(start&&box);
    await page.mouse.move(start.x+start.width/2,start.y+start.height/2);
    await page.mouse.down();
    await page.mouse.move(box.x+box.width*(zone==='right'?0.95:0.5),box.y+box.height*(zone==='bottom'?0.95:0.5),{steps:16});
    await expect(page.locator('.pane-layout-drop-preview')).toHaveAttribute('data-zone',zone);
    if(cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
  };
  const dock=page.locator('.rc-dock');
  await expect(dock).toBeVisible();
  const preview=page.locator('.rc-preview');
  await dock.hover();
  await expect(preview).toBeVisible();
  await drag(dock,'right',true);
  await expect(preview).toHaveCount(0);
  await expect(pane).toHaveCount(0);
  await drag(dock,'right');
  await expect(pane.locator('.rc-center')).toBeVisible();
  await expect(frames).toHaveCount(1);
  await dock.hover();
  await page.waitForTimeout(400);
  await expect(preview).toHaveCount(0);
  const initial=await pane.boundingBox();
  assert(initial.x > (await frames.boundingBox()).x);
  const divider=page.locator('.pane-layout-divider');
  await divider.press('ArrowRight');
  await expect.poll(async()=> (await pane.boundingBox()).width).toBeLessThan(initial.width);
  await pane.getByRole('button',{name:'关闭面板'}).click({trial:true});
  const card=pane.locator('.rc-card').filter({hasText:'Second conversation'}).first();
  await card.hover();
  await card.getByRole('button',{name:'打开原对话'}).click();
  await expect(frames).toHaveCount(2);
  await expect(page.locator('.workspace-page[data-session-id="'+app.sessions[1].id+'"]')).toContainText('Second conversation');
  await expect(pane.locator('.rc-center')).toBeVisible();
  await nav.locator(`[data-conversation-session="${app.sessions[1].id}"]`).first().click();
  await expect(frames).toHaveCount(2);
  await page.locator('.workspace-page[data-session-id="'+app.sessions[0].id+'"]').getByRole('button',{name:'关闭面板'}).click();
  await expect(frames).toHaveCount(1);
  await expect(pane.locator('.rc-center')).toBeVisible();
  const title=pane.locator('.pane-layout-header-title');
  await title.dblclick();
  await expect(frames).toHaveCount(0);
  await title.dblclick();
  await expect(frames).toHaveCount(1);
  // The old 260px sidebar leaves too little room for two readers. Once
  // collapsed, both the run center and the conversation must fit again.
  await page.setViewportSize({width:910,height:1000});
  await expect(page.locator('body')).toHaveAttribute('data-sidebar-mode','floating');
  await expect(pane).toBeVisible();
  const reader=await frames.boundingBox();
  const runs=await pane.boundingBox();
  assert(reader.x+reader.width <= runs.x, 'run center overlaps the conversation after sidebar collapse');
  await page.setViewportSize({width:1800,height:1000});
  await expect(page.locator('body')).toHaveAttribute('data-sidebar-mode','docked');
  await drag(title,'bottom');
  await page.reload();
  await expect(pane.locator('.rc-center')).toBeVisible();
  assert((await pane.boundingBox()).y > (await frames.boundingBox()).y);
  await page.setViewportSize({width:760,height:480});
  await expect(page.locator('#workspaceNarrowPanes')).toBeVisible();
  await expect(pane).toBeHidden();
  await dock.hover();
  await expect(preview).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#workspaceNarrowPanes').click();
  await page.locator('.pane-stack-card').filter({hasText:'运行中心'}).click();
  await expect(pane.locator('.rc-center')).toBeVisible();
  await page.setViewportSize({width:1800,height:1000});
  await expect(pane.locator('.rc-center')).toBeVisible();
  await dock.click();
  await expect(page.locator('#runsPage .rc-center')).toBeVisible();
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  await expect(pane.locator('.rc-center')).toBeVisible();
  await pane.getByRole('button',{name:'关闭面板'}).click();
  await expect(pane).toHaveCount(0);
  await expect(frames).toHaveCount(1);
  assert.deepEqual(errors,[]);
});

for (const entry of ['browser', 'desktop-chrome']) test(`${entry} reports layout storage failures and recovers both copies`, {timeout:60000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build frontend and Go before running this test.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve('bin'));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1440,height:900}, locale:'zh-CN'});
  if (entry === 'desktop-chrome') {
    await context.addInitScript({content:await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url), 'utf8') + '("windows");'});
  }
  // Exercise the production localStorage adapter, including a real DOMException.
  await context.addInitScript(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (window.fixtureQuotaExceeded && key.startsWith('workhub:pane-layout:')) throw new DOMException('Quota exceeded', 'QuotaExceededError');
      return write.call(this, key, value);
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  let offline = false;
  await page.route('**/api/settings/pane-layout?context=*', route => offline && route.request().method() === 'PUT'
    ? route.fulfill({status:503,json:{error:'Fixture offline'}}) : route.continue());
  await app.openWithProjectExpanded(page);
  const nav = page.locator('#workspaceSharedList');
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const editor = page.locator('.workspace-page:visible').locator('textarea.aui-composer-input');
  await editor.fill('Draft retained through layout save failures');
  const status = page.locator('.workspace-layout-save-status');
  for (const width of [1440,760]) {
    await page.setViewportSize({width,height:900});
    await expect(status).toBeHidden();
    await page.evaluate(() => {window.fixtureQuotaExceeded = true;});
    offline = true;
    const readerFrame = page.locator('.workspace-page:visible');
    if (width === 1440) {
      await readerFrame.locator('.chat-workspace-context > summary').click();
      await readerFrame.locator('.session-dir-quick-action').first().click();
    } else {
      await page.getByRole('button', {name:'收起右侧面板',exact:true}).click();
    }
    await expect(status).toContainText('布局尚未保存，正在重试');
    await expect(status).not.toContainText('保存在本机');
    // Exhaust automatic attempts to expose the actual user retry control.
    await status.getByRole('button', {name:'重试',exact:true}).waitFor({state:'visible'});
    await expect(status).toContainText('布局保存失败，请重试');
    offline = false;
    await status.getByRole('button', {name:'重试',exact:true}).click();
    await expect(status).toContainText('布局已同步，正在重试本机保存');
    await page.evaluate(() => {window.fixtureQuotaExceeded = false; window.dispatchEvent(new Event('online'));});
    await expect(status).toBeHidden();
    const local = await page.evaluate(() => JSON.parse(localStorage.getItem('workhub:pane-layout:v1:default')));
    const remote = await app.request('/api/settings/pane-layout');
    assert.deepEqual(local.rightPanel, remote.rightPanel);
    await expect(editor).toHaveValue('Draft retained through layout save failures');
  }
});

for (const entry of ['browser', 'desktop-chrome']) {
  test(`${entry} opens saved conversations while provider discovery is pending`, {timeout:45000}, async t => {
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
    const refresh = Promise.withResolvers();
    await page.route(url => url.pathname === '/api/sessions' && !url.searchParams.has('cached'), async route => {
      await refresh.promise;
      await route.continue();
    });
    try {
      await app.openWithProjectExpanded(page);
      const nav = page.locator('#workspaceSharedList');
      const first = nav.locator(`[data-collection="project"] [data-conversation-session="${app.sessions[0].id}"]`);
      const reader = page.locator('.workspace-page:visible');
      await expect(first).toBeVisible();
      await expect(page.locator('#workspaceMainView')).toBeHidden();
      await expect(nav.locator('#sessionBrowserList')).toHaveAttribute('aria-busy', 'true');
      await first.click();
      await expect(reader.getByRole('heading', {name:'First conversation', exact:true})).toBeVisible();
      const editor = reader.locator('textarea.aui-composer-input');
      await editor.fill('Draft kept while discovery is pending');
      const retained = await page.locator('.workspace-page:visible').elementHandle();
      await page.locator('.window-functions').click();
      await page.locator('.window-functions-menu [data-view="projects"]').click();
      const resource = page.locator('#workspaceMainView');
      await expect(resource.getByText('Browser fixture', {exact:true}).first()).toBeVisible();
      assert(await retained.evaluate(node => node.isConnected && node.hidden));
      await first.click();
      await expect(editor).toHaveValue('Draft kept while discovery is pending');
      refresh.resolve();
      await expect(nav.locator('#sessionBrowserList')).toHaveAttribute('aria-busy', 'false');
      assert(await retained.evaluate(node => node.isConnected && !node.hidden));
    } finally {
      refresh.resolve();
    }
  });
}

for (const entry of ['browser','desktop-chrome']) test(entry+' background process stays separate from conversation turns', {timeout:60000,skip:!['linux','darwin'].includes(process.platform)}, async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const log = await open(path.join(app.repository,'test.log'),'w');
  const child = spawn('/bin/sleep',['90'],{stdio:['ignore',log.fd,'ignore']});
  t.after(async () => {child.kill(); await log.close()});
  await log.write('{"advanced":12,"batch_size":40}\n');
  const browser = await chromium.launch({headless:true,executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
  if (entry==='desktop-chrome') {
    const chrome = await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8');
    await page.addInitScript({content:chrome+'("windows");'});
  }
  await app.openWithProjectExpanded(page);
  const select = index => page.locator('#workspaceSharedList [data-conversation-session="'+app.sessions[index].id+'"]').first().click();
  await select(0);
  const tray = page.locator('.background-tray:visible');
  const toggle = tray.getByRole('button',{name:/后台任务/});
  await page.getByRole('button',{name:'更多对话操作'}).click();
  await expect(toggle).toHaveCount(0);
  await page.getByRole('menuitem',{name:'跟踪进程'}).click();
  await tray.getByLabel('PID').fill(String(child.pid));
  await tray.getByLabel('任务名称（可选）').fill('Fixture batch');
  await tray.getByText('跟踪进程',{exact:true}).click();
  await expect(tray.getByRole('progressbar')).toHaveAttribute('value','12');
  await log.write('{"advanced":13,"batch_size":40}\n');
  await expect(tray.getByRole('progressbar')).toHaveAttribute('value','13',{timeout:9000});
  await select(1);
  await expect(tray).toHaveCount(0);
  await select(0);
  await expect(toggle).toContainText('1 个运行中');
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  await tray.getByText('取消跟踪',{exact:true}).click();
  await expect(tray).toHaveCount(0);
  process.kill(child.pid,0);
  const session = app.sessions[0].id;
  const job = spawn('/bin/sleep',['90'],{cwd:app.repository,stdio:['ignore',log.fd,'ignore']});
  t.after(() => {job.kill()});
  await app.request(`/api/sessions/${session}/chat`,'POST',{request_id:'auto-track',text:`[background-pid:${job.pid}]`,allow_shared:true});
  await toggle.click({timeout:9000});
  await expect(tray.getByText('sleep · test.log',{exact:true})).toBeVisible({timeout:9000});
  await tray.getByRole('button',{name:'日志',exact:true}).click();
  await expect(tray.getByRole('progressbar')).toHaveAttribute('value','13');
  await tray.getByText('取消跟踪',{exact:true}).click();
  await expect(tray).toHaveCount(0);
  process.kill(job.pid,0);
  const {bindings} = await app.request(`/api/sessions/${session}/bindings`);
  await app.request('/api/terminals','POST',{profile_id:'shell',session_id:session,binding_id:bindings[0].id});
  await toggle.click({timeout:20000});
  await tray.getByRole('button',{name:'打开终端',exact:true}).click({timeout:10000});
  await expect(page.locator('.workspace-terminal-pane:visible .xterm')).toBeVisible();
  await expect(tray.getByText('已连接',{exact:true})).toBeVisible({timeout:8000});
});

for (const platform of ["browser","macos"]) test(platform+" navigation menus and conversation preview", {timeout:60000}, async t => {
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY)
  t.after(()=>app.close())
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined})
  t.after(()=>browser.close())
  const page = await browser.newPage({locale:"zh-CN",viewport:{width:1280,height:800},colorScheme:platform==="browser"?"light":"dark"})
  if (platform==="macos") await page.addInitScript({content:'window.__TAURI_INTERNALS__={invoke:()=>Promise.resolve(false)};'+(await readFile(new URL("../../src-tauri/src/window-chrome.js",import.meta.url),"utf8"))+'("macos");'})
  page.setDefaultTimeout(5000)
  const capture = async name => {
    if (process.env.NITRA_SCREENSHOTS) await page.screenshot({path:process.env.NITRA_SCREENSHOTS+"/"+platform+name+".png",clip:{x:0,y:0,width:550,height:580}})
  }
  await app.openWithProjectExpanded(page)
  if (platform === "macos") {
    await page.evaluate(()=>{window.dragCalls=[];window.__TAURI_INTERNALS__.invoke=async name=>{window.dragCalls.push(name);return false}})
    await page.locator(".sidebar-drag-space").click()
    expect(await page.evaluate(()=>window.dragCalls.filter(name=>name.includes("start_dragging")).length)).toBe(1)
  }
  const row = id=>page.locator('#workspaceSharedList [data-conversation-session="'+id+'"]').first()
  const [first,second]=app.sessions
  await row(first.id).click()
  const editor=page.locator("textarea.aui-composer-input:visible").first()
  await editor.fill("draft")
  await row(second.id).click()
  await page.locator(".window-destinations .rc-dock").click()
  await expect(page).toHaveURL(/#\/runs/)
  const buttons=page.locator(".navigation-history button")
  const back=buttons.first(),forward=buttons.last()
  await back.click({button:"right"})
  const menu=page.locator(".navigation-history-menu")
  await expect(menu).toBeVisible()
  await capture("history")
  await page.keyboard.press("Escape")
  await expect(menu).toBeHidden()
  await back.hover()
  await page.mouse.down()
  await expect(menu).toBeVisible()
  await page.mouse.up()
  await expect(page).toHaveURL(/#\/runs/)
  await menu.getByRole("menuitem").nth(1).click()
  await expect(editor).toHaveValue("draft")
  await forward.click()
  await expect(page).toHaveURL(new RegExp(second.id))
  await back.click()
  await expect(editor).toHaveValue("draft")
  await page.locator(".window-sidebar-settings").click()
  await expect(forward).toBeDisabled()
  await capture("wide")
  await page.locator(".window-functions").click()
  await page.locator(".window-functions-menu [data-view=projects]").click()
  await expect(page).toHaveURL(/#\/projects/)
  await back.click()
  await expect(page).toHaveURL(/#\/settings/)
  await page.evaluate(()=>window.NitraTheme.apply({...window.NitraTheme.current(), mode:"dark"}))
  await capture("dark")
  await page.setViewportSize({width:480,height:800})
  const trigger=page.locator(".window-conversations-trigger")
  const panel=page.locator(".sidebar-conversation-popover")
  await trigger.hover()
  await expect(panel).toBeVisible()
  await panel.hover()
  await page.waitForTimeout(300)
  await expect(panel).toBeVisible()
  await page.mouse.move(470,700)
  await expect(panel).toBeHidden()
  await trigger.hover()
  await expect(panel).toBeVisible()
  await trigger.click()
  await page.mouse.move(470,700)
  await page.waitForTimeout(300)
  await expect(panel).toBeVisible()
  await panel.getByRole("searchbox").fill("First conversation")
  await expect(row(second.id)).toBeHidden()
  await expect(row(first.id)).toBeVisible()
  await row(first.id).click()
  await expect(panel).toBeHidden()
  await expect(editor).toHaveValue("draft")
})

async function clickTitleText(title) {
  await expect(title).toBeVisible();
  const hit = await title.evaluate(element => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent.search(/\S/);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + 1);
      const glyph = range.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      if (!glyph.width || !glyph.height) continue;
      const point = {x:glyph.left + glyph.width / 2, y:glyph.top + glyph.height / 2};
      const target = document.elementFromPoint(point.x,point.y);
      return {position:{x:point.x - box.left,y:point.y - box.top},point,insideTitle:element.contains(target)};
    }
    throw new Error('The title has no visible text range');
  });
  assert(hit.insideTitle && hit.position.x > 0 && hit.position.y > 0, JSON.stringify(hit));
  await title.click({position:hit.position});
  return hit;
}

for (const platform of ['browser', 'macos', 'windows']) test(`${platform} separates window dragging from conversation pane dragging`, {timeout:60000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build frontend assets and Go first.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve('bin'));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
  if (platform !== 'browser') {
    const script = await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url), 'utf8');
    await context.addInitScript({content:`window.windowCommands = []; window.__TAURI_INTERNALS__ = {invoke:command => {window.windowCommands.push(command); return Promise.resolve(false);}};${script}(${JSON.stringify(platform)});`});
  }
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  await app.openWithProjectExpanded(page);
  const nav = page.locator('#workspaceSharedList');
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const readers = page.locator('.workspace-page:visible');
  await expect(readers).toHaveCount(1);
  await splitConversation(readers.first());
  await expect(readers).toHaveCount(2);
  const newDraftComposer = readers.nth(1).locator('textarea.aui-composer-input');
  await expect(newDraftComposer).toBeVisible();
  await expect(newDraftComposer).toBeFocused();
  const first = readers.first();
  await expect(first).toHaveAttribute('data-workspace-pane', '');
  const beforeFocus = await page.evaluate(() => window.windowCommands?.filter(command => command === 'plugin:window|start_dragging').length || 0);
  const focusHit = await clickTitleText(first.locator('.chat-panel-title'));
  assert.equal(await page.evaluate(() => window.windowCommands?.filter(command => command === 'plugin:window|start_dragging').length || 0), beforeFocus, 'A click on actual title text never starts native dragging');
  await expect(first).toHaveAttribute('data-workspace-focused', '');
  await expect(page.locator('.workhub-drag-hotspots')).toHaveCount(0);
  if (platform !== 'browser') {
    await page.keyboard.press(platform === 'macos' ? 'Meta+Alt+h' : 'Control+Alt+h');
    await expect(page.locator('.workhub-drag-hotspots-legend')).toBeVisible();
    await expect(page.locator('.workhub-drag-hotspots [data-drag-kind="pane"]')).not.toHaveCount(0);
    await expect(page.locator('.workhub-drag-hotspots [data-drag-kind="window"]')).not.toHaveCount(0);
    await expect(page.locator('.workhub-drag-hotspots')).toHaveCSS('pointer-events', 'none');
    await page.screenshot({path:path.resolve(`bin/drag-hotspots-${platform}.png`)});
  }
  const commands = () => page.evaluate(() => window.windowCommands?.filter(command => command === 'plugin:window|start_dragging').length || 0);
  // Drag the title across the canvas and cancel: the pane preview proves that
  // real pointer events still reach the existing conversation drag owner.
  const title = await first.locator('.chat-panel-title').boundingBox();
  const canvas = await page.locator('#workspacePages').boundingBox();
  const beforeTitle = await commands();
  // This point lies on visible title text within the top 20px. It must move
  // the pane even though neighboring blank space starts native dragging.
  await page.mouse.move(title.x + focusHit.position.x, title.y + focusHit.position.y);
  await expect(first.locator('.chat-panel-title')).toHaveCSS('cursor', 'grab');
  await page.mouse.down();
  await page.mouse.move(title.x + focusHit.position.x + 12, title.y + focusHit.position.y, {steps:3});
  await page.mouse.move(canvas.x + canvas.width - 20, canvas.y + canvas.height / 2, {steps:15});
  await expect(page.locator('.pane-layout-drop-preview')).toBeVisible();
  assert.equal(await commands(), beforeTitle);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.pane-layout-drop-preview')).toHaveCount(0);

  if (platform !== 'browser') {
    const localTextRight = await first.locator('.chat-panel-title').evaluate(title => {
      const range = document.createRange(); range.selectNodeContents(title);
      return range.getBoundingClientRect().right;
    });
    const textRight = localTextRight;
    assert(textRight < title.x + title.width - 12, 'Fixture title leaves real blank space within its element');
    const beforeEmptyTitle = await commands();
    const dragY = Math.min(19, title.y + 6);
    assert(dragY >= title.y, 'The title intersects the native top 20px band');
    await page.mouse.move((textRight + title.x + title.width) / 2, dragY);
    await expect(first.locator('.chat-panel-title')).toHaveCSS('cursor', 'default');
    await page.mouse.click((textRight + title.x + title.width) / 2, dragY);
    assert.equal(await commands(), beforeEmptyTitle + 1, 'Blank space inside the title element can drag the window');
    await page.mouse.move((textRight + title.x + title.width) / 2, title.y + title.height - 2);
    await expect(first.locator('.chat-panel-title')).toHaveCSS('cursor', 'grab');
    await page.mouse.move(title.x + focusHit.position.x, title.y + focusHit.position.y);
    await expect(first.locator('.chat-panel-title')).toHaveCSS('cursor', 'grab');
    const split = first.getByRole('button', {name:'更多对话操作',exact:true});
    await split.hover();
    await expect(first.locator('[data-workhub-window-drag-hover]')).toHaveCount(0);
    await expect(split).toHaveCSS('cursor', 'pointer');
  }

  const firstHeader = await first.locator('.conversation-surface-header').boundingBox();
  const beforeLower = await commands();
  await page.mouse.move(firstHeader.x + 9, firstHeader.y + firstHeader.height - 2);
  await page.mouse.down();
  await page.mouse.move(firstHeader.x + 21, firstHeader.y + firstHeader.height - 2, {steps:3});
  await page.mouse.move(canvas.x + canvas.width - 20, canvas.y + canvas.height / 2, {steps:15});
  await expect(page.locator('.pane-layout-drop-preview')).toBeVisible();
  assert.equal(await commands(), beforeLower, 'Remaining lower-header blank space moves the pane, not the window');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.pane-layout-drop-preview')).toHaveCount(0);

  for (const width of [1440, 760]) {
    await page.setViewportSize({width,height:900});
    const active = readers.last();
    const heading = await active.locator('.chat-panel-heading').boundingBox();
    const actions = await active.locator('.chat-panel-actions').boundingBox();
    const header = await active.locator('.conversation-surface-header').boundingBox();
    assert.equal(Math.round(header.height), 36, 'Native drag targets do not add a header row');
    assert.equal(Math.round(actions.y - header.y), 4, 'Buttons retain their original vertical position');
    assert.equal(Math.round(actions.x - heading.x - heading.width), 8);
    await expect(active.locator('.window-drag-region,[data-window-drag-region]')).toHaveCount(0);
    const beforeBlank = await commands();
    const point = {x:header.x + 9,y:header.y + 18};
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.move(point.x + 20, point.y + 30, {steps:4});
    const inGlobalBand = platform !== 'browser' && point.y < 20;
    if (!inGlobalBand) await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(page.locator('.pane-layout-drop-preview')).toHaveCount(0);
    assert.equal(await commands(), beforeBlank + Number(inGlobalBand));
    if (platform !== 'browser') {
      await expect.poll(async () => {
        const outside = [];
        for (const frame of page.frames()) {
          let offset = {x:0,y:0};
          if (frame.parentFrame()) {
            const owner = await frame.frameElement();
            const box = await owner.boundingBox();
            if (!box) continue;
            const border = await owner.evaluate(element => ({x:element.clientLeft,y:element.clientTop}));
            offset = {x:box.x + border.x,y:box.y + border.y};
          }
          // The diagnostic layer is replaced when geometry changes. Sample its
          // regions atomically instead of waiting on stale individual indexes.
          const regions = await frame.locator('.workhub-drag-hotspots > [data-drag-kind="window"]').evaluateAll(nodes => nodes.filter(node => node.getClientRects().length).map(node => {
            const box = node.getBoundingClientRect();
            return {x:box.x,y:box.y,width:box.width,height:box.height};
          }));
          for (const region of regions) {
            const area = {...region,x:region.x + offset.x,y:region.y + offset.y};
            if (area.y < -0.5 || area.y + area.height > 20.5) outside.push({frame:frame.url(),area});
          }
        }
        return outside;
      }, {message:'Every window hotspot stays inside the global top 20px after resizing'}).toEqual([]);
    }
    // Resource header blank space uses the same top-20px rule. Tabs retain
    // their controls, and no additional strip changes their position.
    const companionSource = readers.first();
    const details = companionSource.locator('.chat-workspace-context');
    if ((await details.getAttribute('open')) === null) {
      await details.locator('> summary').click();
    }
    await companionSource.locator('.session-dir-quick-action').first().click();
    const tabs = page.locator('.right-panel-tabs');
    await expect(tabs).toBeVisible();
    await expect.poll(async () => {
      const box = await page.locator('#workspaceRightPanel').boundingBox();
      return !!box && box.x >= 0 && box.x + box.width <= width + 1;
    }).toBe(true);
    assert.equal(Math.round((await page.locator('.right-panel-header').boundingBox()).height), 36);
    const strip = await tabs.boundingBox();
    const beforeResource = await commands();
    await page.mouse.click(strip.x + strip.width - 2, strip.y + 1);
    assert.equal(await commands(), beforeResource + Number(platform !== 'browser'));
    await page.locator('.right-panel-tab-trigger').first().click();
    if (platform !== 'browser' && width === 1440) {
      await page.evaluate(() => window.NitraTheme.apply({...window.NitraTheme.current(), mode:'dark'}));
      await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'dark');
      await page.screenshot({path:path.resolve(`bin/drag-hotspots-${platform}-dark.png`)});
      await page.evaluate(() => window.NitraTheme.apply(window.NitraTheme.defaults()));
      await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'light');
    }
    await page.screenshot({path:path.resolve(`bin/window-drag-${platform}-${width}.png`)});
    await page.getByRole('button', {name:'收起右侧面板',exact:true}).click();
  }
  if (platform !== 'browser') {
    await page.keyboard.press(platform === 'macos' ? 'Meta+Alt+h' : 'Control+Alt+h');
    await expect(page.locator('.workhub-drag-hotspots')).toHaveCount(0);
    for (const frame of page.frames()) await expect(frame.locator('.workhub-drag-hotspots')).toHaveCount(0);
    await page.keyboard.press(platform === 'macos' ? 'Meta+Alt+h' : 'Control+Alt+h');
    await expect(page.locator('.workhub-drag-hotspots-legend')).toBeVisible();
    await page.reload();
    await expect(page.locator('.floating-toolbar')).toBeVisible();
    await page.setViewportSize({width:1440,height:900});
    await expect(page.locator('.workspace-shared-list-resize')).toBeVisible();
    await expect(page.locator('.workhub-drag-hotspots')).toHaveCount(0);
  }
});

for (const platform of ['macos', 'windows']) test(`${platform} lower panes never receive a copy of the global window drag band`, {timeout:60000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build frontend assets and Go first.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve('bin'));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1600,height:1000},locale:'zh-CN'});
  const script = await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url), 'utf8');
  await context.addInitScript({content:`window.windowCommands = []; window.__TAURI_INTERNALS__ = {invoke:command => {window.windowCommands.push(command); return Promise.resolve(false);}};${script}(${JSON.stringify(platform)});`});
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  await app.openWithProjectExpanded(page);
  await page.locator('#workspaceSharedList').locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const readers = page.locator('.workspace-page:visible');
  await expect(readers).toHaveCount(1);
  await splitConversation(readers.first());
  await expect(readers).toHaveCount(2);
  const newDraftComposer = readers.nth(1).locator('textarea.aui-composer-input');
  await expect(newDraftComposer).toBeVisible();
  await expect(newDraftComposer).toBeFocused();
  const first = readers.first();
  const beforeFocus = await page.evaluate(() => window.windowCommands?.filter(command => command === 'plugin:window|start_dragging').length || 0);
  const focusHit = await clickTitleText(first.locator('.chat-panel-title'));
  assert.equal(await page.evaluate(() => window.windowCommands?.filter(command => command === 'plugin:window|start_dragging').length || 0), beforeFocus, 'A click on actual title text never starts native dragging');
  await expect(first).toHaveAttribute('data-workspace-focused', '');
  await splitConversation(first, '向下分屏');
  await expect(readers).toHaveCount(3);
  let lowerIndex = -1;
  for (let index = 0; index < 3; index++) if ((await readers.nth(index).boundingBox()).y > 100) lowerIndex = index;
  assert(lowerIndex >= 0, 'Fixture has a real lower pane');
  const lower = readers.nth(lowerIndex);
  await lower.locator('.chat-panel-title').hover();
  await expect(lower.locator('.chat-panel-title')).toHaveCSS('cursor', 'grab');
  await expect(lower.locator('[data-workhub-window-drag-hover]')).toHaveCount(0);
  await clickTitleText(lower.locator('.chat-panel-title'));
  await expect(lower).toHaveAttribute('data-workspace-focused', '');
  await page.keyboard.press(platform === 'macos' ? 'Meta+Alt+h' : 'Control+Alt+h');
  const lowerId = await lower.getAttribute('id');
  await expect(page.locator(`.workhub-drag-hotspots > [data-drag-kind="pane"][data-pane-id="${lowerId}"]`)).not.toHaveCount(0);
  const lowerTop = (await lower.boundingBox()).y;
  assert(await page.locator('.workhub-drag-hotspots > [data-drag-kind="window"]').evaluateAll((nodes, top) => nodes.every(node => node.getBoundingClientRect().bottom <= top), lowerTop));
  await expect(page.locator('.workhub-drag-hotspots > [data-drag-kind="window"]')).not.toHaveCount(0);
  await page.screenshot({path:path.resolve(`bin/global-drag-${platform}-three-panes.png`)});
  const commands = () => page.evaluate(() => window.windowCommands.filter(command => command === 'plugin:window|start_dragging').length);
  const before = await commands();
  const header = await lower.locator('.conversation-surface-header').boundingBox();
  const canvas = await page.locator('#workspacePages').boundingBox();
  await page.mouse.move(header.x + 9, header.y + 10);
  await page.mouse.down();
  await page.mouse.move(header.x + 21, header.y + 10, {steps:3});
  await page.mouse.move(canvas.x + canvas.width * 0.8, canvas.y + canvas.height * 0.25, {steps:15});
  await expect(page.locator('.pane-layout-drop-preview')).toBeVisible();
  assert.equal(await commands(), before, 'Lower-header blank space moves the conversation, never the window');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.pane-layout-drop-preview')).toHaveCount(0);
});

for (const platform of ['browser', 'macos']) test(`${platform} settings links scroll content without displacing the header or navigator`, {timeout:90000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build frontend assets and Go first.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:2293,height:1262},locale:'zh-CN'});
  if (platform === 'macos') {
    const script = await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8');
    await context.addInitScript({content:`window.__TAURI_INTERNALS__ = {invoke:() => Promise.resolve(false)};${script}("macos");`});
  }
  const page = await context.newPage();
  await app.openWithProjectExpanded(page);
  const nav = page.locator('#workspaceSharedList');
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const reader = page.locator('.workspace-page:visible');
  const editor = reader.locator('textarea.aui-composer-input');
  await editor.fill('Retain my conversation while configuring issue sources');
  const retained = await reader.elementHandle();
  const features = page.locator('.window-functions');
  const menu = page.locator('.window-functions-menu');
  await features.press('ArrowDown');
  await expect(menu.locator('[data-view="projects"]')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.locator('[data-view="issues"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(menu).toBeHidden();
  const issues = page.locator('#workspaceMainView');
  await expect(issues.locator('#issueListSearch')).toBeVisible();
  assert(await issues.locator('#issueListSearch').evaluate(input => {
    const bounds = input.getBoundingClientRect();
    const icon = input.parentElement.querySelector('svg').getBoundingClientRect();
    return bounds.left + Number.parseFloat(getComputedStyle(input).paddingLeft) >= icon.right + 6;
  }), 'Issue search text must clear its search icon');
  await issues.getByRole('button',{name:'来源设置',exact:true}).click();
  const settings = page.locator('#workspaceMainView');
  const checkSection = async id => {
    const heading = settings.locator(`#${id}-title`);
    await expect(heading).toBeInViewport();
    await expect(settings.getByRole('heading',{name:'设置',exact:true})).toBeInViewport();
    if (await settings.locator('#categoryToggle').isHidden()) await expect(settings.locator(`[data-settings-section="${id}"]`)).toBeInViewport();
    const geometry = await page.evaluate(() => ({
      rootScroll:[scrollX,scrollY],
      clippedScroll:['body','#workspaceMainView','#settingsPage','.settings-shell','.settings-layout'].map(selector => {
        const node = document.querySelector(selector);
        return [node.scrollLeft,node.scrollTop];
      }),
      cardTop:document.querySelector('#workspaceMainView').getBoundingClientRect().top + document.querySelector('#workspaceMainView').clientTop,
      header:document.querySelector('#settingsPage .desktop-pane-header').getBoundingClientRect().top,
      overflow:document.documentElement.scrollWidth > innerWidth,
    }));
    assert.deepEqual(geometry.rootScroll,[0,0]);
    assert(geometry.clippedScroll.every(([left,top]) => left === 0 && top === 0),JSON.stringify(geometry));
    assert.equal(geometry.header,geometry.cardTop);
    assert.equal(geometry.overflow,false);
    assert.equal(await page.evaluate(() => scrollX || scrollY),0);
  };
  const usage = page.getByRole('button', {name:'Agent 使用量', exact:true});
  const popup = page.getByRole('dialog', {name:'Agent 使用量'});
  let quotaFails = false;
  let agyHang = false;
  await page.route('**/api/codex/rate-limits*', route => route.fulfill(quotaFails
    ? {status:503,json:{error:'Quota temporarily unavailable'}}
    : {json:{rateLimits:{primary:{windowDurationMins:300,usedPercent:25}}}}));
  await page.route('**/api/agy/rate-limits*', route => agyHang ? undefined : route.fulfill({json:{groups:[{name:'Gemini',buckets:[
    {id:'weekly',window:'weekly',remaining_fraction:0,reset_time:''},
    {id:'5h',window:'5h',remaining_fraction:null,reset_time:''},
  ]}]}}));
  await page.route('**/api/cursor/usage*', route => route.fulfill({json:{windows:[{id:'auto',used_percent:22},{id:'api',used_percent:null},{id:'on_demand',used_percent:10,used_cents:100,limit_cents:1000}],unlimited:false,checked_at:1}}));
  await usage.hover();
  await expect(popup).toBeVisible();
  await expect(popup.getByText('剩余 75%')).toBeVisible();
  await expect(popup.getByText('剩余 0%')).toBeVisible();
  await expect(popup.getByText('未提供比例').first()).toBeVisible();
  await expect(popup.getByText('Cursor 模型')).toBeVisible();
  await expect(popup.getByText('剩余 78%')).toBeVisible();
  await expect(popup.getByText(/已用 .*1\.00 \/ .*10\.00/)).toBeVisible();
  await expect(popup.getByText('已收录对话')).toHaveCount(0);
  await expect(popup.getByRole('link')).toHaveCount(0);
  if (process.env.NITRA_TEST_ARTIFACT_DIR) {
    await mkdir(process.env.NITRA_TEST_ARTIFACT_DIR,{recursive:true});
    await page.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR,`${platform}-agent-usage.png`)});
  }
  await popup.hover();
  await page.locator('.window-sidebar-settings').hover();
  await expect(popup).toBeHidden();
  await usage.hover();
  await expect(popup).toBeVisible();
  await usage.click();
  await page.locator('.window-sidebar-settings').hover();
  quotaFails = true;
  await popup.getByRole('button',{name:'刷新使用量'}).click();
  await expect(popup.getByRole('alert')).toContainText('Quota temporarily unavailable');
  await expect(popup.getByText('剩余 75%')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden();
  await expect(usage).toBeFocused();
  quotaFails = false;
  await usage.click();
  await page.clock.install();
  agyHang = true;
  await popup.getByRole('button',{name:'刷新使用量'}).click();
  const agySection = popup.getByRole('region',{name:'Antigravity',exact:true});
  await expect(agySection.getByRole('status')).toBeVisible();
  await expect(popup.getByRole('region',{name:'Cursor',exact:true}).getByRole('status')).toHaveCount(0);
  await page.clock.fastForward(28001);
  await expect(agySection.getByRole('alert')).toContainText('额度查询超时');
  await expect(agySection.getByText('剩余 0%')).toBeVisible();
  agyHang = false;
  await popup.getByRole('button',{name:'刷新使用量'}).click();
  await expect(agySection.getByRole('status')).toHaveCount(0);
  await expect(agySection.getByRole('alert')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.clock.resume();
  await checkSection('settings-issue-sources');
  for (const viewport of [{width:2293,height:1262},{width:1440,height:900},{width:760,height:900}]) {
    await page.setViewportSize(viewport);
    await usage.focus();
    await usage.press('Enter');
    await expect(popup).toBeInViewport();
    if (process.env.NITRA_TEST_ARTIFACT_DIR) await page.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR,`${platform}-agent-usage-${viewport.width}.png`)});
    const bounds = await popup.boundingBox();
    assert(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width && bounds.y + bounds.height <= viewport.height);
    await usage.press('Escape');
    await expect(popup).toBeHidden();
    for (const id of ['settings-general','settings-conversation','settings-defaults','settings-instructions','settings-keys','settings-environment','settings-access','settings-issue-sources','settings-diagnostics','settings-general']) {
      if (await settings.locator('#categoryToggle').isVisible()) await settings.locator('#categoryToggle').click();
      await settings.locator(`[data-settings-section="${id}"]`).click();
      await checkSection(id);
      await expect(settings.locator(`[data-settings-section="${id}"]`)).toHaveAttribute('aria-current','location');
    }
    await expect(settings.locator('.settings-section:visible')).toHaveCount(1);
    await expect(settings.locator('#languageSelect')).toHaveCSS('height','32px');
    const directory = process.env.NITRA_TEST_ARTIFACT_DIR;
    if (directory) {
      await mkdir(directory,{recursive:true});
      await page.screenshot({path:path.join(directory,`settings-${platform}-${viewport.width}.png`)});
    }
  }
  await page.locator('.window-sidebar-footer [data-view="settings"]').click();
  await expect(editor).toHaveValue('Retain my conversation while configuring issue sources');
  assert(await retained.evaluate(node => node.isConnected && !node.hidden));
  await page.setViewportSize({width:1440,height:900});
  await page.locator('.window-sidebar-footer [data-view="settings"]').click();
  await expect(settings.getByRole('heading',{name:'设置',exact:true})).toBeInViewport();
  await settings.locator('[data-settings-section="settings-general"]').click();
  const sidebarList = nav.locator('#sessionBrowserList');
  await expect(nav.locator('#sessionBrowserScopeBar')).toBeHidden();
  await expect(settings.locator('#sidebarProjectDisplayOptions')).toBeVisible();
  await settings.locator('#sidebarProjectDisplayOptions input[name="counts"]').click();
  await expect(sidebarList).not.toHaveAttribute('data-hide-project-counts');
  await expect(settings.locator('#sidebarProjectDisplayOptions input[name="recent"]')).toHaveCount(0);
  await expect(nav.locator('[data-collection="recent"]')).toHaveCount(0);
  await settings.locator('#sidebarListModeGroup label', {hasText:'按时间'}).click();
  await expect(settings.locator('#sidebarProjectDisplayOptions')).toHaveCount(0);
  await expect(nav.locator('.session-browser-items-flat')).toBeVisible();
  await settings.locator('#sidebarListModeGroup label', {hasText:'分组'}).click();
  await expect(settings.locator('#sidebarProjectDisplayOptions')).toBeVisible();
  await page.setViewportSize({width:1380,height:900});
  await page.locator('.sidebar-float-button').click();
  await page.locator('.floating-toolbar-drag').hover();
  await page.mouse.down();
  await page.mouse.move(1350,80,{steps:8});
  await page.mouse.up();
  const toolbar = page.locator('.floating-toolbar');
  await expect(toolbar).toHaveAttribute('data-edge','right');
  for (const width of [1380,920,700]) {
    await page.setViewportSize({width,height:900});
    const scroll = settings.locator('.settings-sections');
    await expect.poll(() => scroll.evaluate(el => Math.round(el.getBoundingClientRect().right - el.closest('.settings-shell').getBoundingClientRect().right))).toBe(0);
    await expect.poll(() => settings.locator('.settings-sections-inner').evaluate(el => el.getBoundingClientRect().right)).toBeLessThan((await toolbar.boundingBox()).x);
    const thumb = settings.locator('.settings-layout > .overlay-scrollbar > div');
    await expect(thumb).toHaveCSS('opacity','0');
    const before = await scroll.evaluate(el => [el.clientWidth,el.offsetWidth]);
    assert.equal(before[0],before[1]);
    await scroll.evaluate(el => el.scrollTo({top:el.scrollTop ? 0 : 100,behavior:'instant'}));
    await expect(thumb).toHaveCSS('opacity','0.55');
    const bounds = await scroll.boundingBox();
    const box = await thumb.boundingBox();
    assert(Math.abs(box.x+box.width-bounds.x-bounds.width)<1 && box.y>=bounds.y && box.y+box.height<=bounds.y+bounds.height+1);
    assert.deepEqual(await scroll.evaluate(el => [el.clientWidth,el.offsetWidth]),before);
    if (process.env.NITRA_SCREENSHOTS) await page.screenshot({path:path.join(process.env.NITRA_SCREENSHOTS,`settings-right-${platform}-${width}.png`)});
  }
  await page.setViewportSize({width:1380,height:900});
  const scroll = settings.locator('.settings-sections');
  await expect(settings.locator('.settings-layout > .overlay-scrollbar > div')).toHaveCSS('opacity','0');
  if (process.env.NITRA_SCREENSHOTS) await page.screenshot({path:path.join(process.env.NITRA_SCREENSHOTS,`settings-idle-${platform}.png`)});
  if (platform==='macos') await page.evaluate(() => document.documentElement.setAttribute('data-always-scrollbars',''));
  else await page.emulateMedia({forcedColors:'active'});
  await expect(scroll).toHaveCSS('scrollbar-width','auto');
  await expect(settings.locator('.settings-layout > .overlay-scrollbar')).toBeHidden();
});



test('macos full pages share one title row across toolbar placements', {timeout:60000}, async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1380,height:900},locale:'zh-CN'});
  const script = await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8');
  await page.addInitScript({content:'window.__TAURI_INTERNALS__={invoke:()=>Promise.resolve(false)};'+script+'("macos");'});
  await app.openWithProjectExpanded(page);
  for (const mode of ['floating','docked']) {
    await page.evaluate(mode => localStorage.setItem('workhub:sidebar-layout:v2',JSON.stringify({
      mode, dockedWidth:260, toolbarPosition:null,
    })),mode);
    await page.reload();
    await expect(page.locator('body')).toHaveAttribute('data-sidebar-mode',mode);
    for (const [route,selector] of Object.entries({
      projects:'#panelTitle', runs:'#runsHeading', settings:'.settings-shell > header h1',
      issues:'#issuesHeading', assistant:'.nitra-assistant-shell .chat-panel-title',
    })) {
      await page.evaluate(route => location.hash = '#/'+route,route);
      const title = page.locator('#workspaceMainView '+selector);
      await expect(title).toBeVisible();
      const header = title.locator('xpath=ancestor::header[1]');
      await expect(header).toHaveCSS('border-bottom-width','0px');
      if (route !== 'assistant') await expect(header).toHaveCSS('box-shadow','none');
      await expect.poll(() => title.evaluate(el => {
        const box = el.getBoundingClientRect();
        return [box.left,box.top+box.height/2,el.closest('header').offsetHeight,getComputedStyle(el).fontSize];
      }), {message:mode+' '+route}).toEqual([mode==='docked'?281:82,23,36,'13px']);
    }
  }
});
