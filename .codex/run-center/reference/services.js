const previewService={owner:3,name:'Vite',address:'localhost:5173',command:'pnpm dev'}
const hostsPreview=j=>service&&j.i===previewService.owner
function serviceKey(){
 return B(I('server')+'<b>'+Number(service)+'</b>','svc()','serviceKey '+(service?'activeService':''),'后台服务')
}
function serviceTag(j){
 return hostsPreview(j)?B('<i></i> Vite :5173','svc()','serviceTag','查看 Vite 服务'):''
}
document.body.insertAdjacentHTML('beforeend','<div id="services" popover aria-label="后台服务面板"></div>')
function drawServices(){
 let el=$('services'),j=jobs[previewService.owner]
 el.innerHTML='<div class="row serviceTitle"><b class="grow">后台服务</b>'+B(I('x'),"document.getElementById('services').hidePopover()",'','关闭服务面板')+'</div>'+
 '<div class="row serviceLine">'+I('server')+'<b>'+previewService.name+'</b><code>'+previewService.address+'</code><span class="grow"></span><span class="'+(service?'green':'muted')+'">'+(service?'运行中':'已停止')+'</span></div>'+
 '<div class="serviceMeta">'+hostName(j)+' · '+j.p+' / '+j.b+'　<code>'+previewService.command+'</code></div>'+
 '<div class="serviceMeta">来源任务 · '+j.state+'</div>'+
 B('<span class="grow clip">'+j.t+'</span>'+I('arr'),'findOrigin()','serviceOrigin','查看来源任务')+
 '<div class="row serviceActions">'+B(I('chat')+' 原对话','serviceChat()','','打开来源对话')+'<span class="grow"></span>'+B(service?'停止服务':'启动服务','changeService()','outline')+'</div>'
}
function svc(){
 let el=$('services')
 if(el.matches(':popover-open'))return el.hidePopover()
 drawServices()
 let r=document.querySelector('.serviceKey').getBoundingClientRect()
 el.style.right=Math.max(10,Math.min(innerWidth-380,innerWidth-r.right))+'px';el.style.top=r.bottom+8+'px';el.showPopover()
}
function serviceChat(){$('services').hidePopover();chat(previewService.owner)}
function findOrigin(){
 $('services').hidePopover()
 let j=jobs[previewService.owner]
 if(j.archived||!deskItems().includes(j))return openJob(j.i)
 if(!classic)return selectNode(j.i)
 foldSet.delete(foldId(j));desk();locate(j.i)
 let el=$('job'+j.i);el?.classList.add('originFlash')
 setTimeout(()=>el?.classList.remove('originFlash'),1800)
}
function changeService(){
 service=!service;render();drawServices()
 say(service?'已模拟启动 Vite':'已模拟停止 Vite，来源任务保持不变')
}
function demoTools(){
 return '<div class="row demoOptions"><small class="grow">演示并发</small>'+[2,6,12].map(v=>B(String(v),'loadDemo('+v+');drawOrganizer()',volume===v?'subtleOn':'',v+' 个运行任务')).join('')+B(I('reset'),'location.href=location.pathname','','重置演示')+'</div>'
}
function previewMotion(){
 if(!service)return
 panel('模拟预览 · '+previewService.address,'<small>nitra / feat/motion</small><h3>'+jobs[3].t+'</h3><div class="sampleMotion"><div class="row blue">'+wave+' 正在验证输入状态</div><div class="row"><span class="grow">追加要求…</span>'+I('send')+'</div></div><label class="row"><input type="checkbox" onchange="document.querySelector(&quot;.sampleMotion&quot;).classList.toggle(&quot;still&quot;,this.checked)">减弱动态效果</label><p class="sub">演示数据，未连接本地 Vite 进程。</p><div class="row">'+B('服务详情',"$(&quot;drawer&quot;).close();svc()",'outline')+(readyFor(jobs[3])?B('审查变更','review(3)','solid'):'')+'</div>')
}
