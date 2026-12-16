let openDecision=-1,spot=-1
const deskItems=()=>rows().filter(inRange).filter(filters.find(f=>f[0]===scope)[2]).sort(byOrder)
function rank(j){return j.i>=17?-j.i:([0,2,4,3,14,1,6,15,7,5].indexOf(j.i)+1||20+j.i)}
function locate(i){
 const el=$('job'+i);if(!el)return
 el.scrollIntoView({block:'nearest'});el.focus({preventScroll:true})
}
function nextAction(){
 let list=groupsFor(deskItems()).flat().filter(j=>!running(j)).sort((a,b)=>Number(readyFor(a))-Number(readyFor(b))),pos=list.findIndex(j=>j.i===spot)
 if(!list.length)return
 let j=list[(pos+1)%list.length];spot=j.i;foldSet.delete(foldId(j))
 if(needs(j))decide(spot);else{openDecision=-1;desk();locate(spot);review(spot)}
}
function decide(i){openDecision=i;spot=i;desk();locate(i)}
Object.assign(icons,{engine:'M7 6l-5 6 5 6M17 6l5 6-5 6M14 4l-4 16',thumb:'M8 3h8l-1 7 4 4v1H5v-1l4-4-1-7M12 15v6',page:'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6M9 17h6'})
function sessionPrompt(){
 const j=jobs[2]
 panel('本会话允许此命令','<h3>'+j.t+'</h3><p>'+j.p+' / '+j.b+' · '+hostName(j)+'</p><pre>'+esc(j.cmd)+'</pre><p>仅限当前任务会话、同一项目目录和分支。参数、命令或环境变化时需要重新确认。</p><small>模拟授权，仅在本次演示会话中有效。</small><div class="row sessionActions">'+B('取消',"$(&quot;drawer&quot;).close()")+B('确认允许','allowThisSession()','solid')+'</div>')
}
function allowThisSession(){
 const j=jobs[2];j.grant={cmd:j.cmd,p:j.p,b:j.b,host:j.host};approve();say('已模拟授权 · 本会话仅允许此命令')
}
function revokeGrant(i){delete jobs[i].grant;openJob(i);say('已撤销模拟授权')}
function shortcutStrip(j){
 let i=j.i,n=childrenOf(j).length
 return '<div class="row shortcuts">'+(n?B(I('fork')+n+'<span>子任务</span>','openJob('+i+',3)','dbranch','执行拓扑 · '+n+' 个子 Agent'):'')+(j.f.length?B(I('page')+j.f.length+' 文件','openJob('+i+',1)','','查看 '+j.f.length+' 个变更文件'):'')+'</div>'
}
function agentMark(j){
 const tip=j.agent+' · '+(j.model||'默认模型')
 const svg=j.agent==='Gemini'
 ?'<defs><linearGradient id="spark'+j.i+'" x1="0" y1="1" x2="1" y2="0"><stop stop-color="#4285f4"/><stop offset=".55" stop-color="#5579f8"/><stop offset="1" stop-color="#dc65a4"/></linearGradient></defs><path fill="url(#spark'+j.i+')" d="M12 0Q13.4 10.6 24 12Q13.4 13.4 12 24Q10.6 13.4 0 12Q10.6 10.6 12 0"/>'
 :'<path fill="currentColor" fill-rule="evenodd" d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"/>'
 return '<span class="agent" role="img" aria-label="'+tip+'" title="'+tip+'"><svg viewBox="0 0 24 24">'+svg+'</svg></span>'
}
function cardAgo(t){
 const s=Math.max(0,now-t)
 return s<60?'刚刚':s<3600?Math.floor(s/60)+' 分钟前':Math.floor(s/3600)+' 小时前'
}
function cardTime(j){
 return fmt(needs(j)&&j.state!=='失败'?waitingFor(j):j.s)
}
function timingHint(j){
 return ['开始 '+clock(j.start),'累计运行 '+fmt(j.s),needs(j)?(j.state==='失败'?'已停滞 ':'已等待 ')+fmt(waitingFor(j)):readyFor(j)?'完成 '+clock(j.ended??last(j).at):'运行中'].filter(Boolean).join(' · ')
}
function tickCards(){
 document.querySelectorAll('.job [data-card-time]').forEach(el=>{
 const j=jobs[el.dataset.cardTime],value=cardTime(j)
 if(el.textContent!==value)el.textContent=value
 el.title=timingHint(j)
 })
}
function face(j){
 const i=j.i,wait=needs(j),done=readyFor(j),auth=j.state==='待授权',q=j.state==='待回答',on=openDecision===i&&wait,pinned=pins.has(i),man=sortBy==='手动排序'
 const action=wait?'decide('+i+')':done?'review('+i+')':'openJob('+i+')'
 const primary=(t,f)=>B(t,f,'intent')
 const prompt=auth?'<code>'+esc(j.cmd)+'</code>':q?j.n:'端口 8080 已被占用'
 const actions=auth?B('拒绝并停止','askStop(2)')+B('本会话允许','sessionPrompt()')+primary('允许一次','approve()'):q?B('自定义','chat('+i+')')+B('保持展开','answer(0)')+primary('自动收起','answer(1)'):B('查看日志','openJob('+i+')')+primary('改用 8081 重试','retry()')
 const notesList=j.steps.slice(0,-1).reverse().slice(0,3).map(x=>'<div class="row"><span class="clip grow">'+x.label+'</span><small>'+clock(x.at)+'</small></div>').join('')
 const detail=done?j.summary:wait?(auth?'运行侧栏回归测试，检查展开和收起是否正常。':q?'选择自动收起后，切回应用时可从左侧重新打开侧栏。':'回放服务启动失败。换端口重试会保留占用 8080 的服务。'):''
 const env=hostName(j)
 const sub=!pinned&&arrange==='project'?j.agent:j.p
 const location=env==='本地'||(!pinned&&arrange==='env')?'':'<span class="where" title="'+env+'运行">'+I('cloudRun')+'</span>'
 const ribbon=B('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M7.5 3.5h9M9 3.5l-.6 6.1c-.2 2-3.2 2.4-3.2 5h13.6c0-2.6-3-3-3.2-5L15 3.5M12 14.6v6.2"/></svg>','pinJob('+i+')','pinOne',pinned?'取消固定':'固定到顶部')
 const tools='<span class="hoverTools">'+B(I('chat'),'chat('+i+')','dchat','打开原对话')+ribbon+B('<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>','cardOptions(event.currentTarget,'+i+')','moreJob','更多操作')+'</span>'
 const statsText=[j.test,j.diff?.length?'<span class="compactFiles">'+j.diff.length+' 文件 </span>'+stats(j):''].filter(Boolean).join(' · ')||j.summary||'查看结果'
 const miniTitle=auth?'申请运行侧栏测试':q?j.n:'端口 8080 已被占用'
 const drag='data-reorder="manual" onpointerdown="moveCard(event,'+i+')"'
 return `<section class="job redesigned ${wait?'ask':done?'finish':'working'} ${on?'expandedJob':''} ${pinned?'pinned':''}" id="job${i}" ${drag} style="--tint:${statusColor(j)}" tabindex="0" onclick="${action}" onkeydown="if(event.target===this&&event.key==='Enter')this.click()">
 <div class="row topLine">${agentMark(j)}<span class="clip" title="${j.p} · ${env}">${sub}</span>${location}<span class="grow"></span><span class="when" data-card-time="${i}" title="${timingHint(j)}">${cardTime(j)}</span>${tools}</div>
 <div class="jobName clip" title="${j.t}">${j.t}</div>
 <div class="row origin">${I('branch')}<span class="clip grow" title="${j.b}">${j.b}</span>${hostsPreview(j)?B('<i></i> Vite :5173 ↗','previewMotion()','serviceTag','预览 Vite 服务'):''}${shortcutStrip(j)}</div>
 <div class="extra">${done&&detail?'<div class="contextLine">'+detail+'</div>':''}${done?(j.diff||[]).slice(0,2).map(([f])=>'<div class="row">'+I('page')+'<span class="clip">'+esc(f)+'</span></div>').join(''):notesList}</div>
 ${wait?`<div class="veil" onclick="event.stopPropagation()"><div class="row condensed" onclick="decide(${i})"><b class="grow">${miniTitle}</b>${primary(auth?'授权选项':q?'回答':'排查',action)}</div><div class="fullDecision"><div class="row prompt"><b class="grow">${prompt}</b>${B(I('x'),'decide(-1)','collapseChoice','关闭选项')}</div><div class="decisionNote">${detail}</div><div class="row choices">${actions}</div></div></div>`:
 done?`<div class="row result"><span class="clip grow" title="${j.summary}">${statsText}</span>${primary('验收 '+I('arr'),action)}</div>`:
 `<div class="row current"><span class="pulseState" role="img" aria-label="运行中" title="运行中">${wave}</span><span class="clip grow" title="${j.n}">${j.n}</span></div>`}
 </section>`
}
function deskNew(){if(project&&!draftTask){proj=project;branch='新建 Worktree'}startInput()}
function desk(){
 let y=$('deskScroll')?.scrollTop||0,a=deskItems()
 drawToolbar()
 $('body').innerHTML=`<div class="deskRoot">${project||envOnly||agentOnly||detailOnly?'<div class="row ranges">'+rangePills()+'</div>':''}<div id="deskScroll"><div id="jobsArea">${sections(a)}</div>${a.length?'':'<div class="noTasks">'+(scope==='wait'?'当前范围没有待处理的任务':scope==='check'?'当前范围没有待验收的任务':'没有匹配的任务')+B('查看全部任务',"setRange('clear','')",'blue')+'</div>'}</div>
 </div>`
 fitDesk();$('deskScroll').scrollTop=resetScroll?0:y;resetScroll=false
}
function fitDesk(){
 let el=$('jobsArea');if(!el)return
 let groups=[...el.querySelectorAll('.batch')],w=el.clientWidth,h=$('deskScroll').clientHeight-36,n=groups.reduce((a,g)=>a+Number(g.dataset.total),0)
 function pack(k,apply=false){
  let gap=k==='小'?9:12,columns=Math.max(1,Math.floor((w+gap)/({'小':260,'中':310,'大':386}[k]))),used=0,height=0,line=0
  if(apply)el.style.gridTemplateColumns='repeat('+columns+',minmax(0,1fr))'
  for(let g of groups){
   let total=Number(g.dataset.total),span=arrange==='project'&&!g.classList.contains('pinBatch')?Math.min(columns,total):columns
   if(used+span>columns){height+=line+14;line=used=0}
   line=Math.max(line,Math.ceil(total/columns)*({'小':132,'中':196,'大':266}[k])+(g.querySelector('.batchTitle')?36:0))
   used+=span
   if(apply){g.classList.toggle('spareSlot',total%span!==0);g.style.setProperty('--free',span-total%span);g.style.gridColumn='span '+span;let grid=g.querySelector('.batchGrid');if(grid)grid.style.gridTemplateColumns='repeat('+span+',minmax(0,1fr))'}
  }
  return height+line
 }
 let k=size==='自动'?['大','中','小'].find(t=>pack(t)<=h)||'小':size
 if(n>12&&size==='自动')k='小';if(n>8&&size==='自动'&&k==='大')k='中'
 el.dataset.k=k;pack(k,true)
 if($('autosize'))$('autosize').textContent=size==='自动'?'自动 · '+k:'自动'
}
new ResizeObserver(fitDesk).observe($('body'))
document.addEventListener('keydown',e=>{if($('services').matches(':popover-open')||$('organizer').matches(':popover-open')||$('past').matches(':popover-open')||!$('jobsArea')||surface||$('drawer').open||$('chat').matches(':popover-open')||e.target.closest('input,textarea,select'))return
 if(e.key==='Escape'&&openDecision>=0)decide(-1)
 if(e.key==='j'&&!e.metaKey&&!e.ctrlKey)nextAction()
})

function cardOptions(btn,i){
 const m=document.createElement('div'),r=btn.getBoundingClientRect()
 m.className='jobOptions';m.popover='auto'
 m.innerHTML=B(I('list')+' 执行记录','openJob('+i+')')+(running(jobs[i])?B(I('stop')+' 停止本轮','askStop('+i+')','stop'):'')
 m.addEventListener('click',()=>m.hidePopover(),true)
 m.addEventListener('toggle',e=>{if(e.newState==='closed'){btn.removeAttribute('aria-expanded');m.remove()}})
 document.body.append(m);m.showPopover();btn.setAttribute('aria-expanded','true')
 m.style.left=Math.max(4,r.right-m.offsetWidth)+'px'
 m.style.top=(r.bottom+4+m.offsetHeight>innerHeight?r.top-4-m.offsetHeight:r.bottom+4)+'px'
 m.firstElementChild.focus({preventScroll:true})
}
