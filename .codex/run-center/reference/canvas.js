let classic=false,picked=2,scope='all',scale=1,showDetail=true,ordered=[],nowShown=[],moving=false,follow=true
Object.assign(icons,{map:'M9 12H4M15 12h5M12 9V4M12 15v5M9 9h6v6H9zM2 10h2v4H2zM20 10h2v4h-2zM10 2h4v2h-4zM10 20h4v2h-4z',less:'M5 12H19',fit:'M3 9V4H9M15 4H21V9M3 15V20H9M15 20H21V15',back:'M15 6L9 12L15 18',rightPane:'M3 4H21V20H3zM15 4V20',lock:'M5 10H19V21H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',fail:'M12 3A9 9 0 1 0 12 21A9 9 0 1 0 12 3M12 7v6m0 3v.2',send:'M3 3L21 12L3 21L6 12zM6 12H20'})
const statusColor=j=>({'待授权':'#c17b1e','待回答':'#8654c6','失败':'#cc5144','运行中':'#357ade','待验收':'#11886d'})[j.state]||'#778499', glyph=j=>({'待授权':'lock','待回答':'question','失败':'fail','运行中':'run','待验收':'check'})[j.state]||'clock',readyFor=j=>j.state==='待验收',filters=[['all','全部',()=>true],['live','运行中',running],['wait','待处理',needs],['check','待验收',readyFor]]
let lastGridY=0,lastMapQuery=''
function useClassic(v){
 if(v===classic)return
 if(classic)lastGridY=$('deskScroll').scrollTop
 classic=v;follow=true;render()
 if(v)$('deskScroll').scrollTop=lastGridY
}
function pickScope(k){foldedProjects.clear();scope=k;resetScroll=true;openDecision=-1;spot=-1;foldSet.clear();scale=1;follow=true;render()}
function selectNode(i){foldedProjects.delete(jobs[i].p);picked=i;showDetail=true;follow=true;render()}
function walk(d,action=false){let list=action?ordered.filter(j=>!running(j)):ordered;if(!list.length)return;let pos=list.findIndex(j=>j.i===picked);selectNode(list[(pos<0?0:(pos+d+list.length)%list.length)].i)}
function paint(){
if(filter!==lastMapQuery){foldedProjects.clear();lastMapQuery=filter;follow=true}let holder=$('body'),prev=$('space'),pos=prev?[prev.scrollLeft,prev.scrollTop]:[0,0],a=rows().filter(inRange);nowShown=a.filter(filters.find(f=>f[0]===scope)[2]);ordered=projects.flatMap(p=>nowShown.filter(j=>j.p===p).sort((a,b)=>Number(needs(b))-Number(needs(a))||a.i-b.i))
let j=ordered.find(j=>j.i===picked)||ordered.find(needs)||ordered.find(readyFor)||ordered[0];picked=j?.i??-1;
if(j&&showDetail)foldedProjects.delete(j.p);let count=ordered.filter(j=>!running(j)).length,detail=showDetail&&j
holder.innerHTML='<div class="desktop '+(detail?'split':'')+'"><div class="scene">'+(project||envOnly?'<div class="row ranges">'+rangePills()+'</div>':'')+(!detail&&j?B(I('rightPane'),'selectNode(picked)','reopenPane','展开操作面板'):'')+'<div id="space"><div id="plane"></div></div><div class="row canvasTools">'+B(I('less'),'zoomScene(-1)','','缩小')+B('<span id="zoomNumber">'+Math.round(scale*100)+'%</span>','zoomScene(0)','','恢复 100%')+B(I('plus'),'zoomScene(1)','','放大')+'<i></i>'+B(I('fit'),'fitTree()','','适应窗口')+'<i></i>'+B(I('folder')+(foldedProjects.size?'展开全部':'折叠项目'),'toggleTree()')+'</div></div>'+(detail?inspector(j,count):'')+'</div>'
draw();let space=$('space');space.scrollTo(...pos);if(follow){centerActive();follow=false}
space.onpointerdown=e=>{if(e.target.closest('button'))return;let x=e.clientX,y=e.clientY,l=space.scrollLeft,t=space.scrollTop;space.setPointerCapture(e.pointerId);space.onpointermove=m=>space.scrollTo(l+x-m.clientX,t+y-m.clientY);space.onlostpointercapture=()=>space.onpointermove=null}
space.onwheel=e=>{if(e.ctrlKey||e.metaKey){e.preventDefault();zoomScene(e.deltaY<0?1:-1)}};observer.disconnect();observer.observe(space)
}
function centerActive(){let target=$('mapNode'+picked);if(target)target.scrollIntoView({block:'center',inline:'nearest',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})}
function zoomScene(d){scale=d?Math.max(.35,Math.min(1.6,Math.round((scale+d*.15)*100)/100)):1;draw();centerActive()}
const brand={yolu:['#354a79','M4 5l8 9 8-9M12 14v6'],nitra:['#262d39','M5 18V6l14 12V6'],apix:['#7659bc','M3 18L11 5l9 13M9 14h6'],'ai-kyc-app':['#117e84','M12 3l8 4v6q0 5-8 8-8-3-8-8V7zM9 12l2 2 4-5'],'noah-mind-svc':['#526996','M3 12l5-7h8l5 7-5 7H8zM3 12h18M8 5l4 14 4-14']}
const foldedProjects=new Set()
function foldProject(p){
 if(foldedProjects.has(p))foldedProjects.delete(p)
 else {foldedProjects.add(p);if(jobs[picked]?.p===p)showDetail=false}
 render()
}
function draw(){
 const plane=$('plane'),space=$('space');if(!plane)return
 const z=scale,vw=space.clientWidth/z,vh=space.clientHeight/z
 $('zoomNumber').textContent=Math.round(z*100)+'%'
 if(!ordered.length){plane.style.cssText='';plane.innerHTML=empty('当前没有匹配的任务');return}
 let groups=projects.map(p=>({p,l:ordered.filter(j=>j.p===p)})).filter(g=>g.l.length)
 let units=groups.reduce((n,g)=>n+(foldedProjects.has(g.p)?1:g.l.reduce((a,j)=>a+Math.max(1,childrenOf(j).length*.66),0)),0)
 const gaps=16*(groups.length-1),step=Math.min(94,Math.max(61,(vh-86-gaps)/units))
 const w=Math.max(700,vw),h=Math.max(vh,units*step+gaps+86),x0=Math.max(20,(w-1080)/2),cw=Math.min(1040,w-x0*2),x1=x0+164+(cw-660)*.23,x2=x0+cw-150-(cw-660)*.15
 let y=(h-units*step-gaps)/2-13,paths='',nodes=''
 function link(a,b,x,t,c,active=false,dash=false){
 let mid=(a+x)/2
 paths+='<path d="M'+a+' '+b+' C'+mid+' '+b+' '+mid+' '+t+' '+x+' '+t+'" stroke="'+c+'" stroke-width="'+(active?2:1.35)+'" '+(dash?'stroke-dasharray="3 4"':'')+'/>'
 }
 function at(x,y,width){return 'left:'+x+'px;top:'+y+'px;width:'+width+'px;'}
 for(let {p,l} of groups){
 let fold=foldedProjects.has(p),start=y,points=[]
 if(fold)y+=step
 else for(let j of l){let size=step*Math.max(1,childrenOf(j).length*.66);points.push(y+size/2);y+=size}
 const cy=(start+y)/2,[bg,d]=brand[p],pending=l.filter(needs).length,sel=showDetail&&l.some(j=>j.i===picked)
 nodes+='<button class="treeHub '+(sel?'lit':'')+'" style="'+at(x0,cy,130)+'--brand:'+bg+'" aria-expanded="'+!fold+'" title="'+(fold?'展开':'折叠')+' '+p+'" onclick="foldProject(\''+p+'\')"><span><svg viewBox="0 0 24 24"><path d="'+d+'"/></svg></span><b>'+p+'</b><small>'+l.length+' 项'+(pending?'　<em>'+pending+' 待处理</em>':'')+'</small>'+I('arr')+'</button>'
 if(!fold)l.forEach((j,i)=>{
 let ty=points[i],on=showDetail&&j.i===picked,c=statusColor(j),kids=childrenOf(j),action=needs(j),ext=kids.length||action||hostsPreview(j),ww=Math.min(338,x2-x1-40-(cw-660)*.19)
 link(x0+129,cy,x1+16,ty,on?c:'#c1cddd',on)
 let timer=action?'<span data-age="'+j.i+'">'+fmt(now-last(j).at)+'</span>':running(j)?time(j):''
 nodes+='<button id="mapNode'+j.i+'" class="leaf '+(on?'lit':'')+' '+(ext?'linked':'')+'" style="'+at(x1,ty,ww)+'--ink:'+c+'" title="'+esc(j.t+' · '+j.n).replaceAll('"','&quot;')+'" onclick="selectNode('+j.i+')" ondblclick="chat('+j.i+')"><span class="port">'+I(glyph(j))+'</span><span class="grow"><b class="clip">'+esc(j.t)+'</b><small><strong>'+j.state+'</strong>'+timer+'<i></i>'+I(j.host==='云端'?'cloudRun':'localRun')+hostName(j)+'<i></i>'+j.agent+(pins.has(j.i)?I('thumb'):'')+'</small></span></button>'
 function tip(t,color,icon,fn,off=0,dashed=false,tipText=''){
 link(x1+ww,ty,x2,ty+off,on?c:dashed?color:'#c1cddd',on,dashed)
 nodes+='<button class="twig '+(dashed?'decisionTip':'')+'" style="'+at(x2,ty+off,x0+cw-x2)+'--ink:'+color+'" title="'+esc(tipText||t).replaceAll('"','&quot;')+'" onclick="'+fn+'">'+I(icon)+'<span class="clip">'+esc(t)+'</span>'+I('arr')+'</button>'
 }
 if(action)tip(j===failed?'端口冲突':j===question?'确认收起方式':'授权运行测试',c,glyph(j),'selectNode('+j.i+')',0,true,j===failed?j.n:j===question?j.n:j.cmd)
 else if(hostsPreview(j))tip('Vite :5173','#128367','server','previewMotion()')
 else kids.forEach((k,n)=>{let done=j.steps.find(s=>s.id===k.step)?.end!=null;tip(k.name,done?'#14826e':c,done?'check':'run','openJob('+j.i+',0,'+k.step+')',(n-(kids.length-1)/2)*step*.62,false,k.note+' · '+(done?'已完成':j.state))})
 })
 y+=16
 }
 plane.style.width=w*z+'px';plane.style.height=h*z+'px'
 plane.innerHTML='<div class="mapScale" style="width:'+w+'px;height:'+h+'px;transform:scale('+z+')"><svg class="wires" viewBox="0 0 '+w+' '+h+'" fill="none">'+paths+'</svg>'+nodes+'</div>'
}
const observer=new ResizeObserver(()=>{if($('space'))draw()})
function inspector(j,count){
let i=j.i,c=statusColor(j),wait=needs(j),ready=readyFor(j),custom='',action=''
if(wait){
let title=i===2?'允许运行侧边栏测试？':j===question?j.n:'端口 8080 已被占用'
let desc=i===2?'在当前项目目录运行侧边栏回归测试。':j===question?'选择切换到其他应用时的行为。':'回放测试无法启动。可以用端口 8081 再试一次。'
custom='<h2>'+title+'</h2><p>'+desc+'</p>'+(i===2?'<pre><span>❯</span> pnpm test sidebar</pre>':j===failed?'<pre>'+last(j).output+'</pre>':'')
action=i===2?B('拒绝','askStop(2)','outline')+B('本会话允许','sessionPrompt()','outline')+B(I('check')+'允许一次','approve()','solid'):j===question?B('保持展开','answer(0)','outline')+B('自动收起','answer(1)','solid'):B('查看错误','openJob('+i+')','outline')+B('换端口重试','retry()','solid')
}else if(ready){
custom='<h2>检查执行结果</h2><p>'+j.summary+'</p><div class="row green">'+j.test+' '+stats(j)+'</div>'+(j.diff||[]).map(([file,a,b])=>'<details open class="patch"><summary>'+file+'</summary>'+(a?'<pre class="minus">− '+esc(a)+'</pre>':'')+'<pre class="plus">+ '+esc(b)+'</pre></details>').join('')
action=B('追加修改','chat('+i+')','outline')+B(j.diff?.length?'审查与提交':'验收并归档',j.diff?.length?'review('+i+')':'archive(jobs['+i+'])','solid')
}else{
custom='<div class="row blue">'+wave+'<b>'+esc(j.n)+'</b></div>'+(j.plan?'<h4>执行计划　'+j.plan.done+' / '+j.plan.items.length+'</h4>'+j.plan.items.map((s,k)=>'<div class="row taskStep '+(k===j.plan.done?'blue':'')+'">'+(k<j.plan.done?I('check'):k===j.plan.done?wave:'○')+s+'</div>').join(''):'')
action=B(I('stop')+'停止本轮','askStop('+i+')','outline')+B(I('chat')+'追加要求','chat('+i+')','solid')}
return '<div class="inspector"><div class="row inspectorTop"><b>当前任务</b><span class="grow"></span>'+B(I('chat'),'chat('+i+')','','打开原对话')+B(I('back'),'walk(-1)','','上一项')+B(I('arr'),'walk(1)','','下一项')+B(I('rightPane'),'showDetail=false;render()','','收起操作面板')+'</div><div class="inspectScroll"><div class="row identity"><span style="color:'+c+'">'+I(glyph(j))+j.state+'</span><small>'+hostName(j)+'　/　'+j.agent+'　/　'+j.p+'</small></div><h1>'+esc(j.t)+'</h1><div class="row sub">'+I('branch')+j.b+'<span class="grow"></span>'+serviceTag(j)+(wait?(j===failed?'已停滞 ':'已等待 ')+'<span data-age="'+i+'">'+fmt(now-last(j).at)+'</span>':'耗时 '+time(j))+'</div><div class="decision '+(wait?'prompt20':'')+'" style="--ink:'+c+'">'+custom+'<div class="row act">'+action+'</div></div>'+(childrenOf(j).length?B(I('fork')+'查看子任务记录 · '+childrenOf(j).length,'openJob('+i+',3)','quiet treeLink'):'')+'<div class="row logTitle"><b>最近活动</b><span class="grow"></span>'+B('完整记录 '+I('arr'),'openJob('+i+')','quiet')+'</div>'+[...j.steps].reverse().slice(0,3).map(s=>logrow(j,s,null)).join('')+'</div></div>'
}
document.addEventListener('keydown',e=>{if($('services').matches(':popover-open')||$('organizer').matches(':popover-open')||$('past').matches(':popover-open')||view||classic||surface||$('drawer').open||$('chat').matches(':popover-open')||e.target.closest('input,textarea,select')||e.metaKey||e.ctrlKey||e.altKey)return;if(e.key==='j'){walk(1,true);return}if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();walk(e.key==='ArrowDown'?1:-1,e.shiftKey)}})

function toggleTree(){if(foldedProjects.size)foldedProjects.clear();else{ordered.forEach(j=>foldedProjects.add(j.p));showDetail=false}render()}
function fitTree(){scale=1;draw();let s=$('space'),p=$('plane');scale=Math.max(.35,Math.min(1,s.clientWidth/p.offsetWidth,s.clientHeight/p.offsetHeight));draw();s.scrollTo(0,0)}
