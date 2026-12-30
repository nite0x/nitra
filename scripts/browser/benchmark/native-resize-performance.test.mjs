import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {startBrowserApp} from '../../fixtures/browser-app.mjs';
import {measureResize,measurePaneSwitches,resizeEntries} from '../../fixtures/resize-history.mjs';

async function exerciseNativeReaders(ids, measure, measureSwitches) {
  const nav=()=>document.querySelector('#workspaceSharedList');
  const readers=()=>[...document.querySelectorAll('.workspace-page:not([hidden])')];
  const wait=async check=>{
    for(let i=0;i<150;i++){
      const value=check(); if(value)return value;
      await new Promise(r=>setTimeout(r,100));
    }
    throw Error('Timed out waiting for '+check+' on '+location.hash);
  };
  if (document.body.dataset.sidebarMode === 'floating') (await wait(()=>document.querySelector('.sidebar-float-button'))).click();
  const groupToggle = await wait(()=>nav()?.querySelector('[data-collection="project"] .session-collection-toggle'));
  if (groupToggle.getAttribute('aria-expanded') === 'false') groupToggle.click();
  (await wait(()=>nav()?.querySelector(`[data-conversation-session="${ids[0]}"]`))).click();
  await wait(()=>readers()[0]?.querySelectorAll('[data-chat-message-id]').length>=96);
  (await wait(()=>nav()?.querySelector(`[data-conversation-session="${ids[1]}"]`))).dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,metaKey:true}));
  await wait(()=>readers().length===2 && readers().every(f=>f.querySelectorAll('[data-chat-message-id]').length>=96));
  await document.fonts.ready;
  await new Promise(r=>setTimeout(r,1200));
  const switches=await measureSwitches(readers());
  if(switches[0].historyReads)throw Error('Window drag hit testing measured conversation history');
  if(!switches.every(s=>s.focused && s.ready))throw Error('Pane controls unavailable on focus '+JSON.stringify(switches));
  const results=[];
  for(const selector of ['.workspace-shared-list-resize','.pane-layout-divider']){
    const el=document.querySelector(selector), box=el.getBoundingClientRect(), x=box.x+box.width/2, y=box.y+box.height/2;
    const reader=readers()[0], before=reader.clientWidth;
    // Synthetic input has no OS pointer to capture. The real splitter and
    // WebKit event loop handle all movement, layout, painting and release.
    el.setPointerCapture=()=>{};el.hasPointerCapture=()=>true;el.releasePointerCapture=()=>{};
    const send=(type,buttons)=>el.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId:1,pointerType:'mouse',buttons,clientX:x,clientY:y}));
    const down=performance.now();
    send('pointerdown',1);
    const startMs=performance.now()-down;
    await wait(()=>readers().every(f=>f.querySelector('[data-chat-resize-held]')));
    const metrics=await measure({selector,x,y});
    const up=performance.now();
    send('pointerup',0);
    const releaseMs=performance.now()-up;
    // The second frame includes a paint opportunity after the final size.
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const releaseFramesMs=performance.now()-up;
    results.push({...metrics,startMs,releaseMs,releaseFramesMs});
    await wait(()=>Math.abs(reader.clientWidth-before)<=1 && readers().every(f=>!f.querySelector('[data-chat-resize-held]')));
  }
  const nextFrame=()=>new Promise(r=>requestAnimationFrame(r));
  // Start at 220px so the 120px reflow probe fits below the 360px cap.
  document.querySelector('.workspace-shared-list-resize').dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}));
  await wait(()=>nav().offsetWidth===220);
  // Check real text geometry outside the timed sweeps so forcing a DOM Range
  // measurement cannot affect the measured frame intervals.
  for(const selector of ['.workspace-shared-list-resize','.pane-layout-divider']){
    const probes=readers().map(f=>{
      const d=f, viewport=d.querySelector('[data-slot="aui_thread-viewport"]');
      const row=viewport.querySelectorAll('[data-role="assistant"]')[24];
      const edge=()=>viewport.getBoundingClientRect().top+(parseFloat(getComputedStyle(viewport).scrollPaddingTop)||0);
      viewport.scrollTop+=row.getBoundingClientRect().top-edge()+12;
      const offset=()=>row.getBoundingClientRect().top-edge();
      const lines=()=>{
        const p=[...row.querySelectorAll('p')].find(p=>p.textContent.length>100);
        if(!p)throw Error('Missing visible Markdown paragraph');
        const range=document.createRange();range.selectNodeContents(p);
        return new Set([...range.getClientRects()].map(r=>Math.round(r.top))).size;
      };
      return {viewport,offset,lines};
    });
    for(let i=0;i<6;i++)await nextFrame();
    const start=probes.map(p=>({offset:p.offset(),lines:p.lines(),width:p.viewport.clientWidth}));
    const el=document.querySelector(selector),box=el.getBoundingClientRect();
    const x=box.x+box.width/2,y=box.y+box.height/2;
    const pointer=(type,dx)=>el.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId:1,pointerType:'mouse',buttons:type==='pointerup'?0:1,clientX:x+dx,clientY:y}));
    pointer('pointerdown',0); pointer('pointermove',120);
    for(let i=0;i<4;i++)await nextFrame();
    const live=probes.map(p=>({lines:p.lines(),width:p.viewport.clientWidth,height:p.viewport.clientHeight}));
    pointer('pointerup',120);
    let drift=0;
    for(let i=0;i<180;i++){
      await nextFrame();
      for(const [j,p] of probes.entries())drift=Math.max(drift,Math.abs(p.offset()-start[j].offset));
      if(i>3&&probes.every(p=>!p.viewport.querySelector('[data-chat-resize-held]')))break;
    }
    for(const [j,p] of probes.entries()){
      if(live[j].height<600 || Math.abs(live[j].width-start[j].width)<59 || live[j].lines===start[j].lines)
        throw Error(selector+' did not rewrap visible text in reader '+j+' '+JSON.stringify({start:start[j],live:live[j]}));
      if(drift>2 || p.viewport.querySelector('[data-chat-resize-held]'))throw Error(selector+' reading anchor drift '+drift+'px');
    }
    results[selector==='.workspace-shared-list-resize'?0:1].readingDrift=drift;
  }
  const retained = readers();
  const anchors=retained.map(p=>p.querySelectorAll('[data-role="assistant"]')[24]);
  const offsets=anchors.map(row=>row.getBoundingClientRect().top);
  const checkAnchors=()=>{
    for(const [i,row] of anchors.entries()){
      const drift=Math.abs(row.getBoundingClientRect().top-offsets[i]);
      if(!row.isConnected || drift>2)throw Error('Sidebar moved the reading anchor by '+drift+'px');
    }
  };
  const toggle=()=>document.querySelector('.workspace-shared-list-resize').dispatchEvent(new MouseEvent('dblclick'));
  const started=performance.now();
  toggle();
  const collapseMs=performance.now()-started;
  if(document.body.dataset.sidebarMode!=='floating' || retained.some(p=>p.querySelector('[data-chat-resize-held]')))
    throw Error('A single sidebar toggle must not rewrite distant rows');
  await nextFrame();
  results[0].firstFrame=Math.round(performance.now()-started);
  checkAnchors();
  const reversed=performance.now();
  toggle();
  results[0].toggleMs=[collapseMs,performance.now()-reversed].map(Math.round);
  await wait(()=>document.body.dataset.sidebarMode==='docked' && retained.every(p=>
    p.isConnected && !p.querySelector('[data-chat-resize-held]') && [...p.querySelectorAll('[data-chat-message-id]')].filter(row=>row.firstElementChild).length>=96));

  await nextFrame();
  checkAnchors();
  // Also exercise a settled toggle after the toolbar has been mounted once.
  const settled=()=>Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().duration===180).map(a=>a.finished));
  await settled();
  const repeat=performance.now();
  toggle();
  await nextFrame();
  results[0].repeatFrame=Math.round(performance.now()-repeat);
  await settled();
  checkAnchors();
  toggle();
  await settled();
  await nextFrame();
  checkAnchors();
  await wait(()=>document.querySelector('.window-functions'));
  const visible = selector => document.querySelector(selector)?.getClientRects().length;
  document.querySelector('.window-functions').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
  await wait(()=>visible('.window-functions-menu [data-view="projects"]'));
  document.querySelector('.window-functions-menu [data-view="projects"]').click();
  await wait(()=>visible('#workspaceMainView [data-action="select-project"]'));
  document.querySelector('.window-sidebar-settings').click();
  await wait(()=>visible('#workspaceMainView #appearanceTitle'));
  document.querySelector('.window-functions').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
  await wait(()=>visible('.window-functions-menu [data-view="projects"]'));
  document.querySelector('.window-functions-menu [data-view="projects"]').click();
  await wait(()=>visible('#workspaceMainView [data-action="select-project"]'));
  nav().querySelector(`[data-conversation-session="${ids[1]}"]`).click();
  await wait(()=>readers().length===2 && retained.every(pane=>pane.isConnected && !pane.hidden));
  if (document.querySelector('iframe.workspace-page, iframe.workspace-navigation-frame'))
    throw Error('The shared workspace mounted a nested page');
  results[0].switches=switches;
  return results;
}

test('native macOS WebKit long conversation drag', {skip:process.platform!=='darwin'||process.env.NITRA_NATIVE_RESIZE_BENCHMARK!=='1',timeout:120000}, async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'nitra-resize-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const app=await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(()=>app.close());
  const run=promisify(execFile);
  const binary=path.join(dir,'webview');
  await run('swiftc',[fileURLToPath(new URL('../../fixtures/resize-webview.swift',import.meta.url)),'-o',binary]);
  const setup=path.join(dir,'setup.js'),scenario=path.join(dir,'scenario.js');
  const chrome=await readFile(new URL('../../../src-tauri/src/window-chrome.js',import.meta.url),'utf8');
  await writeFile(setup,chrome+'("macos");\n'+`
    const fetchHistory=window.fetch;
    window.fetch=async(...args)=>{
      const res=await fetchHistory.apply(window,args);
      if(!/\\/api\\/sessions\\/[^/]+\\/history(?:\\?|$)/.test(res.url))return res;
      const json=await res.json();
      return new Response(JSON.stringify({...json,entries:${JSON.stringify(resizeEntries)},next_cursor:null,has_user_message:true}),{headers:{'Content-Type':'application/json'}});
    };`);
  await writeFile(scenario,`return JSON.stringify(await (${exerciseNativeReaders})(${JSON.stringify(app.sessions.map(s=>s.id))},${measureResize},${measurePaneSwitches}))`);
  const result=await run(binary,[app.url,setup,scenario],{timeout:90000});
  const metrics=JSON.parse(result.stdout);
  t.diagnostic(JSON.stringify(metrics[0].switches));
  t.diagnostic(`sidebar synchronous collapse / reversal: ${metrics[0].toggleMs.join(' / ')} ms, next frame after ${metrics[0].firstFrame} ms, repeat ${metrics[0].repeatFrame} ms`);
  for(const [i,m] of metrics.entries()){
    t.diagnostic(`${i?'split':'sidebar'}: median ${m.p50} ms, p95 ${m.p95} ms, ${m.long}/120 over 50 ms, pointerdown ${Math.round(m.startMs)} ms, pointerup ${Math.round(m.releaseMs)} ms, two frames after release ${Math.round(m.releaseFramesMs)} ms, ${m.updates} updates over ${m.range}px, anchor drift ${m.readingDrift} px`);
  }
  for(const [i,m] of metrics.entries()){
    assert.ok(m.updates>=72 && m.range>=(i?80:40),'reader must follow both sweeps');
    assert.ok(m.p95<=50 && m.long<=6,'native drag exceeded the long-frame budget');
    assert.ok(m.releaseMs<=35,'releasing a divider synchronously rebuilt too much history');
  }
});
