const sorts=['默认顺序','待处理优先','最近更新','运行时长','等待时长','手动排序']
const prefGet=(k,d)=>{try{return JSON.parse(localStorage.getItem('desk17.'+k))??d}catch{return d}}
const prefSet=(k,v)=>{try{localStorage.setItem('desk17.'+k,JSON.stringify(v))}catch{}}
let sortBy=sorts[0],agentOnly='',detailOnly='',manual=[],pins=new Set()
const phases=['待授权','待回答','失败','运行中','待验收']
function restoreOrder(h){
 sortBy=prefGet('sort',sorts[0]);if(!sorts.includes(sortBy))sortBy=sorts[0]
 manual=prefGet('manual',[]);pins=new Set(prefGet('pins',[]))
 agentOnly=detailOnly=''
 if(h==='#pinned'){if(!pins.size)pins=new Set([2,3]);size='中';sortBy=sorts[5]}
 if(!h||h==='#classic'){
  let f=prefGet('filters',{})
  project=projects.includes(f.project)?f.project:''
  envOnly=f.envOnly||'';agentOnly=f.agentOnly||'';detailOnly=f.detailOnly||''
 }
 if(['#priority','#large','#compact','#medium','#manual','#dense','#failures'].includes(h)){
  sortBy=h==='#manual'?sorts[5]:sorts[1];size=({'#large':'大','#medium':'中','#compact':'小','#dense':'小'})[h]||'自动'
  if(h==='#failures')detailOnly='失败'
 }
}
function rememberRange(){prefSet('filters',{project,envOnly,agentOnly,detailOnly})}
function changeSort(v){sortBy=v;prefSet('sort',v);resetScroll=true;desk();drawOrganizer()}
function rememberPins(){prefSet('pins',[...pins].filter(k=>k<17))}
function markMoved(i,msg){
 const j=jobs[i];foldSet.delete(foldId(j));desk()
 if(pins.has(i))$('deskScroll').scrollTop=0
 locate(i);const el=$('job'+i)
 el?.classList.add('justMoved');setTimeout(()=>el?.classList.remove('justMoved'),1300)
 if(msg)say(msg)
}
function pinJob(i){
 const fixed=pins.has(i)
 if(fixed)pins.delete(i);else pins=new Set([i,...pins])
 rememberPins();markMoved(i,fixed?'已取消固定，任务回到原分组':'已移到顶部「已固定」')
}
const priority=j=>['失败','待授权','待回答','待验收','运行中'].indexOf(j.state)
const waitingFor=j=>needs(j)?Math.max(0,now-last(j).at):0
const manualOrder=j=>manual.includes(j.i)?manual.indexOf(j.i):manual.length+10000+rank(j)
function byOrder(a,b){
 const diff=Number(pins.has(b.i))-Number(pins.has(a.i))
 if(diff)return diff
 if(pins.has(a.i))return [...pins].indexOf(a.i)-[...pins].indexOf(b.i)
 let d=0
 switch(sortBy){
 case '待处理优先':d=priority(a)-priority(b)||waitingFor(b)-waitingFor(a);break
 case '最近更新':d=last(b).at-last(a).at;break
 case '运行时长':d=b.s-a.s;break
 case '等待时长':d=waitingFor(b)-waitingFor(a);break
 case '手动排序':d=manualOrder(a)-manualOrder(b);break
 }
 return d||rank(a)-rank(b)
}
function moveCard(e,i){
 if(e.button!==0||e.target.closest('button,input,select,a')||e.isPrimary===false)return
 const src=e.currentTarget,start=src.getBoundingClientRect(),x=e.clientX,y=e.clientY,scroll=$('deskScroll')
 const grid=src.parentElement,items=[...grid.querySelectorAll(".job")],from=items.indexOf(src),fixed=pins.has(i)
 let floating,tip,to=from,slots=[],valid=true,dest=null,frame,px=x,py=y
 const before=scroll.scrollTop
 function measure(){slots=items.map(el=>el.getBoundingClientRect())}
 function clear(){
  cancelAnimationFrame(frame);window.removeEventListener('keydown',esc)
  src.onpointermove=src.onpointerup=src.onpointercancel=src.onlostpointercapture=null
  src.classList.remove('dragging');grid.classList.remove('reordering');scroll.classList.remove('dragNormal')
  for(const el of items)el.style.removeProperty('transform')
  dest?.classList.remove('transfer');floating?.remove();tip?.remove()
  if(src.hasPointerCapture(e.pointerId))src.releasePointerCapture(e.pointerId)
 }
 function esc(ev){if(ev.key==='Escape'){ev.preventDefault();clear()}}
 function update(){
  if(!src.isConnected){clear();return}
  const b=scroll.getBoundingClientRect(),dy=scroll.scrollTop-before
  floating.style.transform='translate3d('+(px-x+start.left)+'px,'+(py-y+start.top)+'px,0) rotate(-1deg)'
  const inside=px>=b.left&&px<=b.right&&py>=b.top&&py<=b.bottom
  const hovered=document.elementFromPoint(px,py)?.closest('.batch')
  const own=grid.parentElement,other=hovered&&hovered!==own
  dest?.classList.remove('transfer');dest=null
  const transfer=inside&&other&&hovered.classList.contains('pinBatch')!==fixed
  valid=inside&&!other
  let index=from
  if(valid){
   let best=Infinity
   slots.forEach((s,k)=>{const d=(px-s.x-s.width/2)**2+(py+dy-s.y-s.height/2)**2;if(d<best){best=d;index=k}})
  }
  if(transfer){dest=hovered;dest.classList.add('transfer')}
  if(to!==index){
   to=index
   items.forEach((el,n)=>{
    let k=n===from?to:n>from&&n<=to?n-1:n<from&&n>=to?n+1:n
    el.style.transform='translate('+(slots[k].x-slots[n].x)+'px,'+(slots[k].y-slots[n].y)+'px)'
   })
  }
  tip.textContent=transfer?(fixed?'松开取消固定，回到原分组':'松开固定到顶部'):!valid?'请在原分组内排序':(fixed?'已固定':'手动排序')+' · 第 '+(to+1)+' 位'
  tip.style.left=Math.max(6,Math.min(innerWidth-205,px+12))+'px';tip.style.top=Math.min(innerHeight-40,py+18)+'px'
  if(py<b.top+30)scroll.scrollTop-=9
  else if(py>b.bottom-30)scroll.scrollTop+=9
  frame=requestAnimationFrame(update)
 }
 src.setPointerCapture(e.pointerId)
 src.onpointermove=m=>{
  px=m.clientX;py=m.clientY
  if(floating||Math.hypot(px-x,py-y)<5)return
  measure()
  floating=src.cloneNode(true);floating.removeAttribute('id');floating.classList.add('dragClone');floating.setAttribute('aria-hidden','true')
  floating.style.width=start.width+'px';floating.style.height=start.height+'px'
  tip=document.createElement('div');tip.className='dragTip'
  $('jobsArea').append(floating);document.body.append(tip);grid.classList.add('reordering');src.classList.add('dragging')
  if(!fixed)scroll.classList.add('dragNormal');window.addEventListener('keydown',esc);update()
 }
 src.onpointercancel=src.onlostpointercapture=clear
 src.onpointerup=m=>{
  if(!floating){clear();return}
  px=m.clientX;py=m.clientY;cancelAnimationFrame(frame);update()
  const cross=!!dest;clear()
  if(cross)return pinJob(i)
  if(!valid||to===from){desk();return}
  const idAt=n=>Number(items[n].id.slice(3))
  const ids=fixed?[...pins]:jobs.slice().sort(byOrder).map(j=>j.i)
  const pos=ids.indexOf(idAt(to))
  ids.splice(ids.indexOf(i),1);ids.splice(pos,0,i)
  if(fixed){pins=new Set(ids);rememberPins()}
  else{manual=ids;sortBy=sorts[5];prefSet('manual',ids.filter(k=>k<17));prefSet('sort',sortBy)}
  markMoved(i,(fixed?'已固定':'手动排序')+' · 第 '+(to+1)+' 位')
 }
}
function showOptions(){
 const sel=(title,current,list,handler)=>'<label>'+title+options(current,list,handler,title)+'</label>'
 const filterField=(name,key,current,values)=>sel(name,current||'全部',['全部',...values],"setRange('"+key+"',this.selectedIndex?this.value:'')")
 const layout=sel('分组方式',layouts[arrange],Object.values(layouts),"setRange('layout',Object.keys(layouts)[this.selectedIndex])")
 const ordering=sel('组内排序',sortBy,sorts,'changeSort(this.value)')
 const note='拖动卡片可调整组内顺序。已固定的任务在顶部单独排序。'
 const panel=$('organizer')
 panel.innerHTML='<div class="row optionTitle"><b class="grow">显示选项</b>'+B('恢复默认','resetDisplay()','blue')+'</div>'+layout+ordering+'<small class="sortNote">'+note+'</small><div class="orgLabel">卡片大小</div>'+limits()+
 '<div class="row orgLabel rangeTitle">筛选范围<span class="grow"></span>'+B('清除筛选',"setRange('clear','')",'blue')+'</div>'+
 filterField('项目','project',project,projects)+filterField('运行环境','env',envOnly,['本地','云端'])+filterField('Agent','agent',agentOnly,[...new Set(jobs.map(j=>j.agent))])+filterField('具体状态','detail',detailOnly,phases)+
 '<div class="row orgEnd"><small>'+deskItems().length+' 个匹配任务</small><span class="grow"></span>'+B('完成',"document.getElementById('organizer').hidePopover()",'solid')+'</div>'
 fitDesk()
}
function resetDisplay(){
 arrange='none';sortBy=sorts[0];size='自动';prefSet('sort',sortBy)
 try{localStorage.taskGrouping=arrange;localStorage.density=size}catch{}
 setRange('clear','')
}
function extraRange(j){return !classic||((!agentOnly||j.agent===agentOnly)&&(!detailOnly||j.state===detailOnly))}
function extraPills(){
 return !classic?'':[['agent',agentOnly],['detail',detailOnly]].map(([k,v])=>v?B(v+I('x'),"setRange('"+k+"','')",'rangePill','清除'+v+'筛选'):'').join('')
}
function listFailures(){scope='all';setRange('detail',detailOnly==='失败'?'':'失败')}
function cardScope(k){
 if(detailOnly){detailOnly='';rememberRange()}
 pickScope(k)
}
function cardStates(){
 let all=rows().filter(j=>match(j)&&(!envOnly||envOnly===hostName(j))&&(!agentOnly||agentOnly===j.agent)),errors=all.filter(j=>j.state==='失败').length
 let active=detailOnly?({'失败':'wait','待回答':'wait','待授权':'wait','运行中':'live','待验收':'check'})[detailOnly]:scope
 return '<div class="row stateBar">'+filters.map(([k,t,fn])=>{
 let b=B(t+' <small>'+all.filter(fn).length+'</small>',"cardScope('"+k+"')",active===k?'chosenState':'',t)
 return k==='wait'&&errors?'<div class="row withIssue">'+b+B(I('fail')+errors,'listFailures()','redCount',detailOnly==='失败'?'取消仅看失败':'只看失败任务')+'</div>':b
 }).join('')+'</div>'
}
