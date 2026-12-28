export const resizeEntries=Array.from({length:96},(_,i)=>({id:'item-'+i,turn_id:'turn-'+Math.floor(i/2),kind:i%2?'assistant':'user',status:'completed',
    text:i%2?`### 变更检查 ${i}\n\n${'检查正文重排和代码块在不同宽度下的显示。'.repeat(16)}\n\n| 文件 | 状态 |\n|---|---|\n| main.go | 已检查 |\n| ui.ts | 已检查 |\n\n\`\`\`js\nconst widths = [320, 480, 640];\nconsole.log(widths);\n\`\`\``:'请检查这组变更并总结结果 '+i}));

// Runs in the host document in Chromium and in the native macOS WebView.
export async function measureResize({selector,x,y}) {
  const el=document.querySelector(selector);
  const frames=[],widths=new Set(),reader=document.querySelector('.workspace-conversation-pane:not([hidden])');
  let updates=0;
  const resized=()=>{updates++;widths.add(reader.clientWidth)};
  const observer=new ResizeObserver(resized);observer.observe(reader);
  let last;
  await new Promise(resolve=>{
    let i=0;
    const sample=stamp=>{
      if(last!==undefined)frames.push(stamp-last);
      last=stamp;
      // Three samples per frame simulate a high-frequency pointer. A full
      // sweep returns to the initial coordinate before the native mouseup.
      const d=i<=60?i*1.4:(120-i)*1.4;
      for(const fine of [-0.3,-0.1,0]) el.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,pointerType:'mouse',pointerId:1,buttons:1,clientX:x+d+fine,clientY:y}));
      if(++i<=120)requestAnimationFrame(sample);else resolve();
    };requestAnimationFrame(sample);
  });
  observer.disconnect();
  frames.sort((a,b)=>a-b);
  return {p50:frames[59],p95:frames[113],long:frames.filter(v=>v>50).length,positions:widths.size,updates,range:Math.max(...widths)-Math.min(...widths)};
}

// Switching focus must not remount the controls or defer them to a later paint.
export async function measurePaneSwitches(panes) {
  const buttons=panes.map(p=>p.querySelector('.chat-panel-actions > button[data-zoomed]'));
  const results=[];
  // Cross the blank native drag band directly above the pane controls.
  const rect=Element.prototype.getBoundingClientRect;
  let historyReads=0;
  Element.prototype.getBoundingClientRect=function(){
    if(this.closest('[data-chat-message-id]'))historyReads++;
    return rect.call(this);
  };
  const started=performance.now();
  try {
    for(const button of buttons){
      const x=button.getBoundingClientRect().left;
      for(const y of [2, 12, 24]){
        document.elementFromPoint(x,y).dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:x,clientY:y}));
      }
    }
  } finally {
    Element.prototype.getBoundingClientRect=rect;
  }
  const hoverMs=Math.round(performance.now()-started);
  for(const pane of [...panes,...panes]){
    const start=performance.now();
    const box=pane.getBoundingClientRect();
    pane.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,clientX:box.x+80,clientY:box.y+100}));
    await new Promise(resolve=>requestAnimationFrame(resolve));
    results.push({ms:Math.round(performance.now()-start),focused:pane.hasAttribute('data-workspace-focused'),
      ready:buttons.every(b=>b?.checkVisibility() && b.nextElementSibling?.checkVisibility() && !b.disabled && !b.nextElementSibling.disabled)});
  }
  Object.assign(results[0],{historyReads,hoverMs});
  return results;
}
