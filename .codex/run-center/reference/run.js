const drafts=new Map();let draftKey='global';
let selected=new Set(),draft='',outbox=[],editing=false;
icons.bot='M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3v-3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2 M8 10v3m8-3v3M12 5V2';
const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'),eligible=j=>active(j)||j.state==='待授权',receivers=()=>visible().filter(j=>eligible(j)&&selected.has(j.i));
function showBot(){
let list=visible().filter(eligible),chosen=receivers();
$('bot').innerHTML=botTitle()+'<p class="tip">模拟发送 · 仅追加到选中的运行，保留各自的对话上下文。</p><div class="row"><b class="grow">已选 '+chosen.length+' 个任务</b>'+B(editing?'更改目标':'收起','editing=!editing;showBot()','blue')+'</div><div class="targets">'+(editing?chosen:list).map(j=>'<label>'+(!editing?'<input type="checkbox" '+(selected.has(j.i)?'checked':'')+' onchange="pick('+j.i+',this.checked)">':'')+'<span class="grow clip">'+j.t+'<small>'+j.p+' / '+j.b+'</small></span>'+state(j)+'</label>').join('')+'</div><textarea id="draft" placeholder="补充要求，例如：先补单元测试，暂时不要提交。" oninput="draft=this.value"></textarea><div class="row"><small class="grow">待授权时只排队</small>'+B(chosen.length>1&&!editing?'核对目标':'发送给 '+chosen.length+' 个任务','submitBot()','solid')+'</div><div id="hint" role="status" class="amber"></div>'+receipts();if($("draft")){$('draft').value=draft;$('draft').onkeydown=e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter'&&!e.isComposing)submitBot()}}}
function receipts(){return outbox.length?'<h4>发送记录</h4>'+outbox.slice(0,6).map(m=>'<div class="msg">'+esc(m.text)+m.ids.map(i=>'<div class="row tip"><span class="grow clip">'+jobs[i].t+'</span><span class="'+(m.status[i]==='已接收'?'ok':'queued')+'">'+m.status[i]+'</span></div>').join('')+'</div>').join(''):''}
function pick(i,b){if(b)selected.add(i);else selected.delete(i);let top=document.querySelector('.targets').scrollTop;showBot();document.querySelector('.targets').scrollTop=top}
function submitBot(){let a=receivers();if(!a.length||!draft.trim()){$('hint').textContent='请选择任务并填写补充要求。';return}if(a.length>1&&!editing){editing=true;showBot();return}
let m={text:draft.trim(),ids:a.map(j=>j.i),status:{},at:now};outbox.unshift(m);for(let j of a)m.status[j.i]=running(j)?'已接收':'已排队';draft='';selected.clear();editing=false;drafts.delete(draftKey);render();$('bot').innerHTML=botTitle()+'<div class="row"><b class="grow green">模拟发送完成</b>'+B('继续追加','showBot()','blue')+'</div>'+receipts();if($("draft"))$("draft").value=draft}
function syncBot(j){for(let m of outbox)if(m.status[j.i]==='已排队')m.status[j.i]=running(j)?'已接收':eligible(j)?'已排队':'未发送';if(surface&&botMode===1)showBot()}
function notes(j){return outbox.filter(m=>m.ids.includes(j.i)).map(m=>'<div class="msg"><small>Bot · '+clock(m.at)+' · '+m.status[j.i]+'</small><br>'+esc(m.text)+'</div>').join('')}
icons.stop='M6 6h12v12H6z';icons.chat='M5 4h14q2 0 2 2v10q0 2-2 2H9l-5 3v-3q-1 0-1-2V6q0-2 2-2zM7 9h10M7 13h6'
let zoom=1,offset=0,detail=null;
const samples=['CustomerTagService.java','customer_mapping.json','Sidebar.tsx','Motion.tsx','motion.ts','schema.go','Composer.tsx','worktree.go','replay.go','Panel.tsx','index.go','mcp.go','theme.css','env.go'];
const keywords=['whatsapp','level','width','duration','animation','schema','paste','worktree','replay','split','index','connect','color','env'];
jobs.forEach((j,i)=>{
j.messages=[];j.draft='';let name=samples[i],q=keywords[i],end=last(j),len=end.at-j.start;
j.steps=[];let row=(t,y,label,c,output)=>{if(i>0&&((i%3===1&&t===.27)||(i%3===2&&[.21,.41,.82].includes(t))||(i%3===0&&[.46,.57].includes(t))))return;add(j,label,y,c,j.start+Math.round(t**(1+(i%4)*.13)*len));last(j).output=output};
let search=(t,v)=>row(t,0,'搜索 '+v,'rg -n "'+v+'" .',name+' · 3 处匹配'),read=(t,f)=>row(t,1,'读取 '+f,'cat '+f,'已读取 '+f+' · 86 行');
search(0,q);read(.09,name);search(.21,i===0?'email':q+'Id');read(.27,i===0?'ContactTagMapper.java':name);row(.41,5,'查看工作区状态','git status --short','工作区状态已返回');search(.46,q);read(.57,name);
if(j.f.length)row(.69,2,'修改 '+j.f[0],'apply_patch '+j.f[0],'已应用 1 处修改');else search(.71,q+'Type');
read(.82,name);row(.92,5,'查看变更统计','git diff --stat',j.f.length+' 个文件变更');
j.n=['运行 ContactTagTest','比对索引映射','等待授权运行测试','动效调整完成','运行组件测试','测试 schema 包','测试输入组件','列出工作树','测试 replay 包','测试布局组件','运行基准测试','读取 mcp.log','执行 lint','测试 env 包'][i];
add(j,j.n,[3,5,4,6,3,3,3,5,3,3,3,1,5,3][i],end.cmd,end.at);
if([0,2,4,5,9].includes(i))j.plan={items:['检索 '+q+' 相关实现',j.f.length?'修改 '+j.f[0]:'检查 '+name,'运行回归测试','汇总变更与测试结果'],done:2};
});
function strip(j){return '<div class="strip" title="最近活动 · 点击查看执行记录">'+j.steps.slice(-16).map(s=>'<i style="background:'+cols[s.type]+';flex:'+Math.max(2,Math.min(40,(s.end??now)-s.at))+'"></i>').join('')+'</div>'}
const showChat=j=>B(I('chat')+' 打开对话','chat('+j.i+')','solid');
function askStop(i){let j=jobs[i];closeChat();panel('停止本轮运行','<h3>'+j.t+'</h3><p>保留对话和已经写入的文件。停止后可以在原对话中发起新一轮。</p><div class="row">'+B('返回','document.getElementById(&quot;drawer&quot;).close()','outline')+B('确认停止','stopJob('+i+')','solid danger')+'</div>')}
function logrow(j,s,sel){
return '<details class="log" '+(s===sel?'open':'')+'><summary class="row">'+I('arr')+pill(s)+'<span class="grow">'+s.label+'</span><small>'+ (s.end!=null?fmt(s.end-s.at):j.state)+'</small></summary><small>'+clock(s.at)+' · '+j.p+' / '+j.b+'</small>'+(s.cmd?'<pre>'+esc(s.cmd)+'</pre>':'')+'<p class="sub">'+esc(s.output||(s.type===4?'等待用户决定':s.end!=null?'调用已结束':j.state))+'</p></details>'}
function openJob(i,k=0,id=-1){let j=jobs[i],w=j.state==='待授权',s=j.steps.find(t=>t.id===id)||last(j),p=j.plan;
let tabs=[[0,'执行记录']];if(j.f.length)tabs.push([1,'文件变更']);if(childrenOf(j).length)tabs.push([3,'执行拓扑']);if(p)tabs.push([2,'计划 '+p.done+'/'+p.items.length]);if(!tabs.some(([n])=>n===k))k=0;
let html=k===0?[...j.steps].reverse().map(t=>logrow(j,t,s)).join(''):k===1?changedFiles(j):k===3?delegation(j):p.items.map((t,n)=>'<p class="row '+(n===p.done?'blue':'')+'">'+(n<p.done?I('check'):n===p.done?wave:'○')+t+'</p>').join('')+'<small>来自 '+j.agent+' 的计划快照 · 模拟数据</small>';
panel('运行详情　·　'+j.state,'<small>'+j.agent+'　/　'+j.p+'　/　'+j.b+(j.model?'　·　'+j.model+'　·　'+j.perm:'')+'</small><h3>'+j.t+'</h3><div class="row actions">'+time(j)+'<span class="grow"></span>'+showChat(j)+(eligible(j)?B('停止本轮','askStop('+i+')','outline'):'')+'</div>'+notes(j)+(j.grant?'<div class="row notice">本会话已允许 '+esc(j.grant.cmd)+B('撤销','revokeGrant('+i+')','blue')+'</div>':'')+(w?'<div class="notice"><b>确认运行测试</b><pre>'+j.cmd+'</pre><div class="row">'+B('拒绝并停止','askStop(2)','outline')+B('本会话允许','sessionPrompt()','outline')+B('允许一次','approve()','solid')+'</div></div>':'')+'<nav>'+tabs.map(([n,t])=>B(t,'openJob('+i+','+n+','+s.id+')',n===k?'on':'')).join('')+'</nav><div class="logs">'+html+'</div>');$('drawer').scrollTop=0;if(k===0&&id>=0)$('drawer').querySelector('.log[open]')?.scrollIntoView({block:'nearest'})}
function closeChat(){$('chat').hidePopover()}
function chat(i){let j=jobs[i],box=$('chat');chatTarget=i;$('drawer').close();closeBot();
box.innerHTML='<div class="row"><b class="grow clip">'+j.t+'</b>'+state(j)+B(I('x'),'closeChat()','','关闭对话')+'</div><div class="sub">'+j.agent+'　/　'+j.p+'　/　'+j.b+'</div><div id="messages"><div class="user">'+j.t+'</div><strong>'+j.agent+'</strong><p>'+(j.summary||j.n)+'</p><div class="sub">'+j.steps.slice(-3).map(s=>'<p class="row">'+pill(s)+s.label.replace(new RegExp('^'+badges[s.type]+' '),'')+'</p>').join('')+'</div>'+notes(j)+j.messages.map(m=>'<div class="user">'+esc(m.text)+'</div><small>'+m.status+'</small>').join('')+'</div><textarea id="reply" placeholder="向当前对话追加要求…" oninput="jobs['+i+'].draft=this.value"></textarea><div class="row"><small class="grow">模拟对话 · ⌘ / Ctrl + Enter 发送</small>'+(eligible(j)?B('停止本轮','askStop('+i+')','outline'):'')+B(running(j)?'追加要求':j.state==='待授权'?'加入队列':j.state==='待回答'?'回答':'追加修改','sendChat('+i+')','solid')+'</div>';
$('reply').value=j.draft;$('reply').onkeydown=e=>{if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&!e.isComposing)sendChat(i)};box.showPopover();$('messages').scrollTop=$('messages').scrollHeight;$('reply').focus()}
setInterval(()=>{if(frozen)return;now++;jobs.forEach(j=>{if(running(j))j.s++});document.querySelectorAll('time').forEach(el=>el.textContent=fmt(jobs[el.dataset.i].s));document.querySelectorAll('[data-age]').forEach(el=>el.textContent=fmt(now-last(jobs[el.dataset.age]).at));advance();tickCards();},1000);

