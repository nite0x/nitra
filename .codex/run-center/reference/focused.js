icons.fork='M4 9h5v6H4zM15 3h6v6h-6zM15 15h6v6h-6zM9 12h3V6h3m-3 6v6h3'
jobs[0].delegates=[
 {id:'check',parent:'main',name:'同步校验',note:'运行 ContactTagTest',step:jobs[0].steps.at(-1).id},
 {id:'mapper',parent:'main',name:'字段映射',note:'更新 ContactTagMapper.java',step:jobs[0].steps.find(s=>s.type===2&&s.label.includes('ContactTagMapper')).id}
]
const childrenOf=j=>(j.delegates||[]).filter(c=>c.parent==='main')
function shortcuts(j){
 let i=j.i,n=childrenOf(j).length
 return '<div class="row shortcuts">'+(n?B(I('fork')+n,'openJob('+i+',3)','dbranch','执行拓扑'):'')+(j.f.length?B(I('diff')+j.f.length,'openJob('+i+',1)','','文件变更'):'')+B(I('list'),'openJob('+i+')','recordBtn','执行记录')+B(I('chat'),'chat('+i+')','dchat','打开原对话')+'</div>'
}
function delegation(j){
 const kids=childrenOf(j)
 return '<div class="delegate"><div class="rootNode">'+I('code')+' '+j.agent+' · 主 Agent</div><div class="children">'+kids.map(c=>{
 let t=j.steps.find(e=>e.id===c.step),status=t?.end!=null?'已完成':j.state
 return B('<b>'+c.name+'</b><small>'+c.note+'</small><span class="'+(status==='运行中'?'blue':'muted')+'">'+status+I('arr')+'</span>','openJob('+j.i+',0,'+c.step+')','childNode',c.name+' · 查看执行记录')
 }).join('')+'</div></div><small>模拟父子调用 · 点击子 Agent 查看对应记录</small>'
}
function changedFiles(j){
 return j.f.map((f,n)=>{
 let d=j.diff?.[n],plus=d?.[2]??fragments[j.i]?.[n]
 return '<details open class="patch"><summary>'+esc(f)+'</summary>'+(d?.[1]?'<pre class="minus">− '+esc(d[1])+'</pre>':'')+(plus?'<pre class="plus">+ '+esc(plus)+'</pre>':'<p class="sub">暂无差异预览</p>')+'</details>'
 }).join('')
}
document.body.insertAdjacentHTML('beforeend','<div id="past" popover aria-label="运行历史"><div class="row pastTitle"><b class="grow">运行历史</b>'+B(I('x'),'hidePast()','','关闭历史')+'</div><label class="row pastFind">'+I('search')+'<input id="pastQ" placeholder="搜索任务、项目或分支" oninput="pastRows()" aria-label="搜索历史"></label><div id="pastList"></div></div>')
function hidePast(){$('past').hidePopover()}
function togglePast(){
 if($('past').matches(':popover-open'))return hidePast()
 closeChat();closeBot();$('pastQ').value='';pastRows();$('past').showPopover();$('pastQ').focus()
}
function pastRows(){
 let q=$('pastQ').value.trim().toLowerCase()
 let a=jobs.filter(j=>j.archived&&[j.p,j.raw||j.t,j.b].join(' ').toLowerCase().includes(q)).sort((a,b)=>b.ended-a.ended)
 $('pastList').innerHTML=a.map(j=>'<div class="row pastRow">'+B('<span class="clip"><b class="clip">'+j.t+'</b><small class="clip">'+j.p+' · '+j.state+' · '+clock(j.ended)+'</small></span>','hidePast();openJob('+j.i+')','grow', '查看记录 · '+j.p)+B(I('chat')+' 继续','hidePast();chat('+j.i+')','resumeChat','继续对话')+'</div>').join('')||empty(q?'没有匹配的历史任务':'已归档或停止的任务将出现在这里')
}
