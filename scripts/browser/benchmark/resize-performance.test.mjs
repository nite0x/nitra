import {splitConversation} from '../../fixtures/split-conversation.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium, expect} from '@playwright/test';
import {measureResize, measurePaneSwitches, resizeEntries} from '../../fixtures/resize-history.mjs';
import {startBrowserApp} from '../../fixtures/browser-app.mjs';

for (const entry of ['browser','desktop-chrome']) test(`${entry} resizes the navigator and split conversations while the pointer is held`, {timeout:60000}, async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(()=>app.close());
  const browser=await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE});
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
  if(entry==='desktop-chrome') await context.addInitScript({content:(await readFile(new URL('../../../src-tauri/src/window-chrome.js',import.meta.url),'utf8'))+'("macos");'});
  const page=await context.newPage();
  const passage='实时调整会话宽度时，正文随指针重新换行。'.repeat(60);
  const base='/api/sessions/'+app.sessions[0].id;
  await expect.poll(async()=>(await app.request(base+'/chat')).busy).toBe(false);
  await app.request(base+'/chat','POST',{text:passage,request_id:'wrap-drag',allow_shared:true});
  await expect.poll(async()=>(await app.request(base+'/chat')).busy).toBe(false);
  await app.openWithProjectExpanded(page);
  const nav=page.locator('#workspaceSharedList');
  const row=id=>nav.locator(`[data-conversation-session="${id}"]`).first();
  await row(app.sessions[0].id).click();
  const readers=page.locator('.workspace-page:visible');
  // Keep width queries local. A container surrounding the whole history
  // makes WebKit recompute message styles at every divider position.
  const reader=readers.first();
  await expect(reader.locator('.aui-thread-root')).toHaveCSS('container-type','normal');
  await expect(reader.locator('.assistant-chat-scope')).toHaveCSS('container-type','normal');
  await expect(reader.locator('.conversation-surface-header')).toHaveCSS('container-type','inline-size');
  await expect(reader.locator('.aui-thread-viewport-footer')).toHaveCSS('container-type','inline-size');
  const draft=reader.locator('textarea.aui-composer-input');
  await draft.fill('Retain this draft across the drag');
  const drag=async (handle,label) => {
    const reader=await readers.first().elementHandle();
    const current=()=>reader.evaluate(el=>el.clientWidth);
    const before=await current();
    const navWidth=()=>nav.evaluate(el=>el.getBoundingClientRect().width);
    const sidebarStart=label==='sidebar'?await navWidth():0;
    const globalWidth=()=>page.evaluate(()=>document.body.style.getPropertyValue('--workspace-navigation-width'));
    const footerWidth=()=>page.locator('.window-sidebar-footer').evaluate(el=>el.getBoundingClientRect().width);
    const footerStart=label==='sidebar'?await footerWidth():0;
    const box=await handle.boundingBox(), x=box.x+box.width/2, y=box.y+box.height/2;
    await page.mouse.move(x,y);await page.mouse.down();
    const text=readers.first().locator('[data-role=user]').getByText(passage.trim(),{exact:true});
    const lineCount=()=>text.evaluate(el=>{
      const range=el.ownerDocument.createRange();range.selectNodeContents(el);
      return new Set([...range.getClientRects()].map(r=>Math.round(r.top))).size;
    });
    const lines=await lineCount();
    const sizes=new Set();
    for(let i=1;i<=16;i++){
      await page.mouse.move(x+i*4,y);
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(r)));
      sizes.add(await current());
    }
    assert.equal(await current(),before+(label==='sidebar'?-64:64), 'reader reaches the pointer before release');
    if(label==='sidebar') {
      assert.equal(await navWidth(),sidebarStart+64,'sidebar rows follow the divider before release');
      assert.equal(await footerWidth(),footerStart+64,'footer tracks the live sidebar');
      assert.equal(await globalWidth(),sidebarStart+'px','drag avoids invalidating inherited reader styles');
    }
    if(label==='conversation') assert.notEqual(await lineCount(),lines, 'message text wraps at the live width');
    t.diagnostic(`${label}: ${sizes.size} distinct reader widths across 16 pointer positions`);
    await page.mouse.up();
    await expect.poll(async()=>Math.abs((await current())-before)).toBe(64);
    if(label==='sidebar') assert.equal(await globalWidth(),(sidebarStart+64)+'px','publish the committed width');
    return sizes.size;
  };
  const sidebar=await drag(page.locator('.workspace-shared-list-resize'),'sidebar');
  await splitConversation(readers.first());
  await expect(readers).toHaveCount(2);
  // In an odd-width stage the extra pixel belongs to exactly one reader.
  await page.setViewportSize({width:1441,height:900});
  await expect.poll(()=>readers.evaluateAll(frames=>{
    const stage=frames[0].parentElement.getBoundingClientRect();
    const boxes=frames.map(f=>f.getBoundingClientRect()).sort((a,b)=>a.x-b.x);
    const sidebar=document.querySelector('#workspaceSharedList').getBoundingClientRect();
    const gap=parseFloat(getComputedStyle(document.body).getPropertyValue('--layout-gap'));
    return stage.width%2===1 && boxes.every(r=>Number.isInteger(r.width)) &&
      boxes[0].left===sidebar.right+gap && boxes[0].right+gap===boxes[1].left &&
      boxes[1].right===stage.right-sidebar.left && Math.abs(boxes[0].right+gap/2-stage.left-stage.width/2)===0.5;
  })).toBe(true);
  // Measure exact pointer deltas on a whole-pixel divider after checking the odd-width seam.
  await page.setViewportSize({width:1440,height:900});
  await expect.poll(()=>page.locator('#workspacePages').evaluate(node=>node.clientWidth%2)).toBe(0);
  const split=await drag(page.locator('.pane-layout-divider'),'conversation');
  await row(app.sessions[1].id).click();await row(app.sessions[0].id).click();
  await expect(draft).toHaveValue('Retain this draft across the drag');
  assert.equal(sidebar,16);assert.equal(split,16);
});

// Opt in on an idle machine. Shared CI runners have no reliable frame budget.
for(const entry of ['browser','desktop-chrome']) test(`${entry} long conversation drag frame budget`,{skip:process.env.NITRA_RESIZE_BENCHMARK!=='1',timeout:90000},async t=>{
  const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(()=>app.close());
  const browser=await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE});
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
  if(entry==='desktop-chrome') await context.addInitScript({content:(await readFile(new URL('../../../src-tauri/src/window-chrome.js',import.meta.url),'utf8'))+'("macos");'});
  const page=await context.newPage();
  await page.route(/\/api\/sessions\/[^/]+\/history(?:\?|$)/,async route=>{
    const res=await route.fetch();const body=await res.json();
    await route.fulfill({json:{...body,entries:resizeEntries,next_cursor:null,has_user_message:true}});
  });
  await app.openWithProjectExpanded(page);
  const nav=page.locator('#workspaceSharedList'), row=id=>nav.locator(`[data-conversation-session="${id}"]`).first();
  await row(app.sessions[0].id).click();
  const readers=page.locator('.workspace-page:visible');
  await expect.poll(()=>readers.first().locator('[data-chat-message-id]').count()).toBeGreaterThanOrEqual(96);
  await row(app.sessions[1].id).click({modifiers:['ControlOrMeta']});
  await expect(readers).toHaveCount(2);
  await expect.poll(()=>readers.nth(1).locator('[data-chat-message-id]').count()).toBeGreaterThanOrEqual(96);
  await page.evaluate(async()=>{await Promise.all([...document.querySelectorAll('.workspace-page:not([hidden])')].map(f=>document.fonts.ready));});
  const switches=await readers.evaluateAll(measurePaneSwitches);
  t.diagnostic(JSON.stringify({switches}));
  assert.equal(switches[0].historyReads,0,'moving across the top gutter must not measure conversation history');
  assert(switches.every(s=>s.focused && s.ready),'both sets of pane controls stay available on the first frame');
  for(const [label,selector] of [['sidebar','.workspace-shared-list-resize'],['split','.pane-layout-divider']]){
    const handle=page.locator(selector);
    const box=await handle.boundingBox(), x=box.x+box.width/2,y=box.y+box.height/2;
    await page.mouse.move(x,y);await page.mouse.down();
    await expect.poll(()=>readers.first().locator('[data-chat-resize-held]').count()).toBeGreaterThan(0);
    assert.equal(await readers.first().locator('[data-chat-resize-held]').first().evaluate(node=>getComputedStyle(node).contentVisibility),'hidden');
    const metrics=await page.evaluate(measureResize,{selector,x,y});
    await page.mouse.up();
    await expect(readers.first().locator('[data-chat-resize-held]')).toHaveCount(0);
    t.diagnostic(`${label}: median ${metrics.p50.toFixed(1)} ms, p95 ${metrics.p95.toFixed(1)} ms, ${metrics.long}/120 over 50 ms, ${metrics.positions} distinct live widths`);
    assert.ok(metrics.updates>=72 && metrics.range >= (label==='sidebar'?40:80),'reader tracks both sweeps of the drag');
    assert.ok(metrics.p95<=35 && metrics.long<=3,'drag frame budget exceeded');
  }
  // Historical content above a reader can change height as it is restored.
  // Check a mid-thread anchor throughout that work at a new, committed width.
  const reading=readers.first().locator('[data-slot="aui_thread-viewport"]');
  const saved=await reading.evaluate(async viewport=>{
    const rows=[...viewport.querySelectorAll('[data-chat-message-id]')];
    const edge=()=>viewport.getBoundingClientRect().top+parseFloat(getComputedStyle(viewport).scrollPaddingTop||0);
    viewport.scrollTop+=rows[48].getBoundingClientRect().top-edge()+12;
    for(let i=0;i<6;i++)await new Promise(r=>requestAnimationFrame(r));
    const anchor=rows.find(row=>row.getBoundingClientRect().bottom>edge());
    return {id:anchor.dataset.chatMessageId,offset:anchor.getBoundingClientRect().top-edge()};
  });
  const box=await page.locator('.pane-layout-divider').boundingBox();
  const x=box.x+box.width/2,y=box.y+box.height/2;
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+72,y,{steps:8});
  await page.mouse.up();
  const drift=await reading.evaluate(async(viewport,{id,offset})=>{
    const row=viewport.querySelector(`[data-chat-message-id="${CSS.escape(id)}"]`);
    let max=0;
    for(let i=0;i<180;i++){
      await new Promise(r=>requestAnimationFrame(r));
      const edge=viewport.getBoundingClientRect().top+parseFloat(getComputedStyle(viewport).scrollPaddingTop||0);
      max=Math.max(max,Math.abs(row.getBoundingClientRect().top-edge-offset));
      if(i>3&&!viewport.querySelector('[data-chat-resize-held]'))return max;
    }
    throw Error('Distant messages did not return');
  },saved);
  assert.ok(drift<=2,`historical reading anchor moved by ${drift}px`);

});
