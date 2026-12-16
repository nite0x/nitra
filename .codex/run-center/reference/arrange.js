const matchWithoutRange=j=>[j.t,j.p,j.b,j.cmd,j.n,...j.f,...j.e].join(' ').toLowerCase().includes(filter)
Object.assign(icons,{organize:'M4 6H20M4 12H20M4 18H20M8 4V8M16 10V14M10 16V20',cloudRun:'M7 18a5 5 0 0 1-1-10 7 7 0 0 1 13 3 3.5 3.5 0 0 1-1 7z',localRun:'M3 4H21V17H3zM12 17V21M8 21H16'})
const layouts={none:'不分组',state:'按状态',project:'按项目',env:'按运行环境',agent:'按 Agent'}
const bucket=j=>needs(j)?'待处理':readyFor(j)?'待验收':'运行中'
const foldSet=new Set()
let arrange='none',envOnly='',groupKeys=[],resetScroll=false
jobs.forEach(j=>j.host=[0,1,5,9,10,13,15].includes(j.i)?'云端':'本地')
const hostName=j=>j.host||'未知环境',inRange=j=>extraRange(j)&&match(j)&&(!envOnly||hostName(j)===envOnly)
const groupOf=j=>pins.has(j.i)?'已固定':({state:bucket(j),project:j.p,env:hostName(j),agent:j.agent,none:''})[arrange]
const foldId=j=>arrange+'_'+groupOf(j)
function startLayout(h){
 scope='all';envOnly='';project='';filter='';foldSet.clear();openDecision=-1;spot=-1
 arrange=({ '#projects':'project','#status':'state','#environment':'env','#agents':'agent','#cloud':'project','#waiting':'none','#dense':'none'})[h]||'none'
 if(!h||h==='#classic')try{let v=localStorage.taskGrouping;if(Object.hasOwn(layouts,v))arrange=v}catch{}
 restoreOrder(h)
 if(h==='#cloud'){scope='wait';envOnly='云端'}
 if(h==='#waiting')scope='wait'
}
function groupsFor(a){
 let keys=[...new Set(a.map(groupOf))]
 let order=({state:['待处理','待验收','运行中'],env:['本地','云端','未知环境'],project:projects})[arrange]
 if(order)keys.sort((a,b)=>order.indexOf(a)-order.indexOf(b))
 if(keys.includes('已固定'))keys=['已固定',...keys.filter(k=>k!=='已固定')]
 groupKeys=keys
 return keys.map(k=>a.filter(j=>groupOf(j)===k))
}
function foldGroup(n){
 let k=arrange+'_'+groupKeys[n];if(foldSet.has(k))foldSet.delete(k);else foldSet.add(k);desk()
}
function sections(a){
 return groupsFor(a).map((list,i)=>{
 let key=groupKeys[i],folded=foldSet.has(arrange+'_'+key),pending=list.filter(needs).length,check=list.filter(readyFor).length
 let failures=list.filter(j=>j.state==='失败').length
 if(classic)pending-=failures
 let extra=arrange==='state'||scope!=='all'?'':(pending?'<small class="amber">'+pending+' 待处理</small>':'')+(check?'<small class="green">'+check+' 待验收</small>':'')
 if(classic&&failures)extra+='<small class="red">'+failures+' 失败</small>'
 let fixed=key==='已固定',label=key||((groupKeys.includes('已固定')||sortBy===sorts[5])?'其他任务':'')
 if(!key&&!groupKeys.includes('已固定')&&label)label='任务'
 let icon=fixed?I('thumb'):arrange==='project'?I('folder'):arrange==='env'?I(key==='云端'?'cloudRun':'localRun'):''
 if(sortBy===sorts[5]&&arrange==='none'){label='';folded=false}
 let hint=fixed?'拖动调整顺序':''
 return '<div class="batch '+(fixed?'pinBatch':'')+'" data-total="'+list.length+'">'+(label?B(I('arr')+icon+'<b>'+label+'</b><span>'+list.length+'</span>'+extra+'<i></i>'+(hint?'<small class="orderHint">'+hint+'</small>':''),'foldGroup('+i+')','batchTitle '+(folded?'':'spread'),(folded?'展开':'收起')+label):'')+(folded?'':'<div class="batchGrid">'+list.map(face).join('')+(fixed?'<div class="pinDestination">拖到这里固定</div>':'')+'</div>')+'</div>'
 }).join('')
}
function setRange(kind,value){
 if(kind==='agent')agentOnly=value
 if(kind==='detail'){detailOnly=value;scope='all'}
 if(kind==='project')project=value
 if(kind==='env')envOnly=value
 if(kind==='layout'){arrange=value;try{localStorage.taskGrouping=value}catch{}}
 if(kind==='clear'){agentOnly=detailOnly=project=envOnly=filter='';scope='all';$('head').querySelector('input').value=''}
 if(classic)rememberRange();else{foldedProjects.clear();follow=true}
 resetScroll=true;foldSet.clear();openDecision=-1;spot=-1;render()
 if($('organizer').matches(':popover-open'))drawOrganizer()
}
function viewControls(){
 return B(I('organize')+(rows().some(j=>matchWithoutRange(j)&&!inRange(j))?'<i class="hasRange"></i>':''),'viewPopup()','viewKey',classic?'显示选项':'筛选项目与环境')
}
function rangePills(){
 return extraPills()+(project?B(I('folder')+project+I('x'),"setRange('project','')",'rangePill','清除项目筛选'):'')+(envOnly?B(I(envOnly==='云端'?'cloudRun':'localRun')+envOnly+I('x'),"setRange('env','')",'rangePill','清除环境筛选'):'')
}
function drawOrganizer(){
 if(classic)return showOptions()
 let box=$('organizer')
 box.innerHTML=(classic?'<div class="orgLabel">卡片分组</div><div class="orgChoices">'+Object.entries(layouts).map(([v,t])=>B(t+(arrange===v?I('check'):''),"setRange('layout','"+v+"')",arrange===v?'on':'')).join('')+'</div>':'')+
 '<div class="row orgLabel">筛选范围<span class="grow"></span>'+B('清除',"setRange('clear','')",'blue')+'</div><label>项目'+options(project||'全部项目',['全部项目',...projects],"setRange('project',this.selectedIndex?this.value:'')",'项目范围')+'</label><label>运行环境'+options(envOnly||'全部环境',['全部环境','本地','云端'],"setRange('env',this.selectedIndex?this.value:'')",'运行环境')+'</label>'+
 (classic?'<div class="row orgLabel">卡片大小</div>'+limits():'') +'<div class="row orgEnd"><small>'+rows().filter(inRange).filter(filters.find(x=>x[0]===scope)[2]).length+' 个匹配任务</small><span class="grow"></span>'+B('完成',"document.getElementById('organizer').hidePopover()",'solid')+'</div>'
 if(classic)fitDesk()
}
function viewPopup(){
 let box=$('organizer')
 if(box.matches(':popover-open'))return box.hidePopover()
 drawOrganizer();let r=document.querySelector('.viewKey').getBoundingClientRect();box.style.right=Math.max(10,Math.min(innerWidth-308,innerWidth-r.right))+'px';box.style.top=(r.bottom+8)+'px';box.showPopover()
}
document.body.insertAdjacentHTML('beforeend','<div popover id="organizer" aria-label="工作台视图设置"></div>')
function statusBar(){
 if(classic)return cardStates()
 let all=rows().filter(inRange)
 return '<div class="row stateBar">'+filters.map(([k,t,fn])=>B(t+' <small>'+all.filter(fn).length+'</small>',"pickScope('"+k+"')",scope===k?'chosenState':'',t)).join('')+'</div>'
}
function drawToolbar(){
 const label=classic?'画布':'卡片'
 const toggle=B(I(classic?'map':'grid')+label,'useClassic(!classic)','layoutSwitch','切换到'+label+'视图')
 $('taskTools').innerHTML='<div class="row deskBar">'+statusBar()+'<span class="grow"></span>'+B(I('plus')+'新任务','deskNew()','launchNew','新任务')+serviceKey()+viewControls()+toggle+'</div>'
}
