Object.assign(icons,{pin:'M8 3h8l-1 8 4 4H5l4-4zM12 15v7',expand:'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',shrink:'M9 4v5H4M15 4v5h5M15 20v-5h5M9 20v-5H4',memory:'M3 6l9-4 9 4-9 4zM3 11l9 4 9-4M3 16l9 4 9-4',gear:'M3 6h4m4 0h10M3 17h10m4 0h4M7 4h4v4H7zM13 15h4v4h-4z',dots:'M5 12h.2M12 12h.2M19 12h.2',rail:'M4 4v16M9 6h9v12H9zM13 10h1m-1 4h1'})
const readPref=(key,def)=>{try{return localStorage.getItem('yolu.'+key)||def}catch{return def}},writePref=(key,v)=>{try{localStorage.setItem('yolu.'+key,v)}catch{}};
let surface='',botMode=2,rail=innerWidth<1051,pinned=false,pref=readPref('pref','quick'),recent=readPref('recent','quick'),sid=0,railY=0.5;
let sessions=[{title:'今天的开发进展',msgs:[['哪些任务需要我处理？','侧栏测试正在等待授权，悬浮侧栏的收起方式需要你决定。Apix 的回放测试遇到端口冲突，可以换端口重试。']],text:''},{title:'运行中心交互设计',msgs:[['如何减少切换对话的次数？','可以在工作台直接处理授权和回答，单个任务需要补充时再打开原对话。']],text:''},{title:'项目记忆整理',msgs:[['Yolu 的任务如何关联项目？','任务上下文可以关联多个项目及其工作树。']],text:''}];
let memories=[['yolu','交互偏好','悬浮助手和完整面板共享同一段对话。'],['yolu','任务设计','通过 Task Context 关联项目、工作树和对话。'],['nitra','界面动效','跟随系统的减弱动态效果设置。']];
const current=()=>sessions[sid];
document.body.insertAdjacentHTML('beforeend','<div id="rail"></div><div id="botMenu" hidden></div>');
function botButton(short){return B(I('bot')+(short?'':' Bot<span class="grow"></span><small>⌘ J</small>'),'triggerBot(event)','globalBot','Bot')}
$('rail').innerHTML='<div id="grip" title="拖动工具栏">⠿</div>'+botButton(true)+B(I('run'),"project='';switchView(0)",'','运行中心')+B(I('chat'),'conversationList()','','项目对话')+B(I('memory'),'memory()','','记忆')+B(I('gear'),'preferences()','','设置')+'<hr>'+B(I('panel'),'toggleSide()','','固定侧栏');
function conversationList(){panel('项目对话',rows().map(j=>B('<span class="sub">'+j.p+'</span><span class="clip">'+j.t+'</span>','chat('+j.i+')','line','打开原对话')).join(''))}
function setRail(v){rail=v;document.body.classList.toggle('railMode',v);place()}
function place(){
let r=$('rail');r.style.top=Math.max(6,Math.min(innerHeight-r.offsetHeight-6,innerHeight*railY-r.offsetHeight/2))+'px';
if(!surface)return;
let rect=(rail?r:$('side')).getBoundingClientRect(),el=$('bot'),x=Math.min(rect.right+8,innerWidth-320);
el.style.setProperty('--bx',Math.max(6,x)+'px');el.style.setProperty('--by',Math.max(8,Math.min(rail?rect.top:42,innerHeight-el.offsetHeight-8))+'px')
}
$('grip').onpointerdown=e=>{let y=e.clientY,old=railY;e.target.setPointerCapture(e.pointerId);e.target.onpointermove=m=>{railY=Math.min(1,Math.max(0,old+(m.clientY-y)/innerHeight));place()};e.target.onlostpointercapture=()=>e.target.onpointermove=null};
addEventListener('resize',()=>{if(innerWidth<1051)setRail(true);place()});setRail(rail);
function changePref(v){pref=v;writePref('pref',v);$('botMenu').hidden=true}
function preferences(){panel('助手设置','<h3>点击 Bot 时打开</h3>'+choices()+'<p class="sub">按 ⌘ J 或 Ctrl J 唤起快速对话。按住 ⌘ 或 Ctrl 点击 Bot 打开完整助手。</p><hr><h3>侧边栏</h3>'+B(rail?'固定侧栏':'切换为悬浮工具栏',"toggleSide();preferences()",'outline'))}
function choices(){return [['quick','快速对话'],['full','完整助手'],['last','记住上次使用方式']].map(([v,t])=>'<label class="pref"><input type="radio" name="action" onchange="changePref(this.value)" value="'+v+'" '+(pref===v?'checked':'')+'>'+t+'</label>').join('')}
function menu(x,y){let m=$('botMenu');m.innerHTML=B(I('chat')+' 快速对话',"openBot('quick')")+B(I('expand')+' 完整助手',"openBot('full')")+'<hr><small>默认打开方式</small>'+choices()+'<hr>'+B(I('gear')+' 更多设置',"preferences();document.getElementById(&quot;botMenu&quot;).hidden=true");m.hidden=false;m.style.left=Math.max(5,Math.min(x,innerWidth-215))+'px';m.style.top=Math.max(5,Math.min(y,innerHeight-m.offsetHeight-8))+'px'}
document.addEventListener('contextmenu',e=>{if(e.target.closest('.globalBot')){e.preventDefault();if(e.ctrlKey&&!e.metaKey&&!/Mac/.test(navigator.platform))openBot('full');else menu(e.clientX,e.clientY)}})
function triggerBot(e){if(e.metaKey||e.ctrlKey)return openBot('full');if(surface)return closeBot();botMode=2;openBot(pref==='last'?recent:pref)}
function quickKey(){if(surface==='quick')closeBot();else {if(!surface)botMode=2;openBot('quick')}}
function closeBot(){saveSession();surface='';$('bot').innerHTML='';$('bot').className='';document.body.classList.remove('fullMode');$('botMenu').hidden=true}
function openBot(v){$('drawer').close();closeChat();$('botMenu').hidden=true;surface=recent=v;writePref('recent',v);document.body.classList.toggle('fullMode',v==='full');$('bot').className=v;bot(botMode)}
function botTitle(){let full=surface==='full';return '<div class="row botTitle">'+(full?B(I('panel'),'toggleSide()','','切换侧栏'):'')+I('bot')+'<b class="grow clip">'+(full?'<span class="botLabel">全局助手</span>':'')+safe(current().title)+'</b>'+B(I('history'),'toggleHistory()','historyKey','对话历史')+B(I('plus'),'newSession()','','新对话')+(full?'':B(I('pin'),'pinBot()',pinned?'on':'',pinned?'取消固定':'固定浮窗'))+B(I(full?'shrink':'expand'),full?"openBot('quick')":"openBot('full')",'',full?'缩为悬浮窗':'展开完整助手')+B(I('x'),'closeBot()','','关闭')+'</div>'+modeNav()}
function modeNav(){if(botMode===2)return '';return '<nav class="actionsNav">'+['对话','新建任务','追加要求'].map((t,k)=>{let n=[2,0,1][k];return B(t,'bot('+n+')',botMode===n?'on':'')}).join('')+'</nav>'}
function pinBot(){pinned=!pinned;bot(botMode,false)}
function bot(n,focus=true){saveSession();botMode=n;let el=$('bot');if(n===1)showBot();else if(n===0){el.innerHTML=botTitle()+'<div id="compose"></div>';composer()}else{let c=current();el.innerHTML=botTitle()+'<div class="botSpace"><div class="chatArea"><div class="stream"><div class="stamp">模拟对话</div>'+c.msgs.map(([a,b])=>'<div class="user">'+esc(a)+'</div><div class="assistantLine">'+I('bot')+'<div>'+esc(b)+'</div></div>').join('')+'</div><div class="askbox"><div class="prompts">'+B('汇总进展','ask(1)')+B('需要我处理的事','ask(2)')+B('查看项目记忆','ask(3)')+'</div><textarea id="ask" placeholder="给 Bot 发消息…" oninput="current().text=this.value;saveSession()"></textarea><div class="row inputTools">'+B(I('edit')+'新建任务','bot(0)','','新建任务')+B(I('plus')+'追加要求','bot(1)','','追加要求')+'<span class="grow"></span><small>Enter 发送</small>'+B(I('up'),'ask()','solid','发送')+'</div></div></div></div>';
$('ask').value=c.text;$('ask').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();ask()}};let s=el.querySelector('.stream');s.scrollTop=s.scrollHeight}
place();if(focus)$(n===2?'ask':n===1?'draft':'newTask')?.focus()}
function newSession(){let i=sessions.findIndex(s=>!s.msgs.length&&!s.text);if(i<0){sessions.unshift({title:'新对话',msgs:[],text:'',at:Date.now()});i=0}sid=i;bot(2)}
function ask(k){let c=current(),t=['','汇总进展','需要我处理的事','查看项目记忆'][k]||c.text.trim();if(!t)return;let a=rows(),reply=/记忆/.test(t)?memories.map(m=>m[0]+' · '+m[2]).join('\n'):/处理|阻塞|授权/.test(t)?a.filter(needs).map(j=>j.p+' · '+j.n).join('\n')||'目前没有等待处理的事项。':/汇总|进展|状态|任务/.test(t)?a.filter(running).length+' 个任务执行中，'+a.filter(needs).length+' 个需要处理，'+a.filter(j=>j.state==='待验收').length+' 个待验收。\n'+a.filter(running).map(j=>j.p+' · '+j.n).join('\n'):'这是交互演示，暂未连接模型。你可以查看运行进展，或通过「新建任务」发起模拟运行。';if(!c.msgs.length)c.title=t.slice(0,24);c.at=Date.now();c.msgs.push([t,reply]);if(!k)c.text='';bot(2)}
document.addEventListener('pointerdown',e=>{if($('historyPop')&&!e.target.closest('#historyPop,.historyKey'))dismissHistory(false);if(e.target.closest('#botMenu,.globalBot'))return;$('botMenu').hidden=true;if(surface==='quick'&&!pinned&&!e.target.closest('#bot,#grip'))closeBot()})
document.addEventListener('keydown',e=>{if(e.key!=='Escape'||$('drawer').open)return;if($('historyPop'))dismissHistory(true);else if(!$('botMenu').hidden)$('botMenu').hidden=true;else if(surface)closeBot()})
function memory(){panel('记忆','<div class="row"><h3 class="grow">项目记忆</h3><small>演示数据</small></div><input placeholder="搜索项目、标题或内容" style="width:100%" oninput="filterMem(this.value)"><div id="memList"></div>');filterMem('')}
function filterMem(t){$('memList').innerHTML=memories.map((m,i)=>m.join(' ').toLowerCase().includes(t.toLowerCase())?'<div class="memoryItem"><small>'+m[0]+'</small><h4>'+m[1]+'</h4><p>'+esc(m[2])+'</p>'+B('编辑','editMem('+i+')','outline')+'</div>':'').join('')||empty('没有匹配的记忆')}
function editMem(i){panel('编辑记忆','<h3>'+memories[i][1]+'</h3><textarea id="memText"></textarea><div class="row">'+B('返回','memory()')+B('保存到本次演示','saveMem('+i+')','solid')+'</div>');$('memText').value=memories[i][2]}
function saveMem(i){let v=$('memText').value.trim();if(v){memories[i][2]=v;memory()}}
icons.history='M3 10a9 9 0 1 1 2 8M3 4v6h6M12 7v5l3 2';
sessions.forEach((s,i)=>s.at=Date.now()-[180000,3600000,86400000][i]);
try{let v=JSON.parse(sessionStorage.getItem('yolu.demo.chat'));if(v?.sessions?.[v.sid]){sessions=v.sessions;sid=v.sid}}catch{}
function saveSession(){try{sessionStorage.setItem('yolu.demo.chat',JSON.stringify({sid,sessions}))}catch{}}
function dismissHistory(focus){$('historyPop')?.remove();let key=document.querySelector('.historyKey');key?.classList.remove('on');key?.setAttribute('aria-expanded','false');if(focus)($('ask')||key)?.focus()}
function toggleHistory(){
if($('historyPop'))return dismissHistory(true);
let key=document.querySelector('.historyKey');key.classList.add('on');key.setAttribute('aria-expanded','true');
let el=$('bot');el.scrollTop=0;el.insertAdjacentHTML('beforeend','<div id="historyPop" role="dialog" aria-label="对话历史"><div class="row histSearch">'+I('search')+'<input id="histQuery" placeholder="搜索标题或消息" aria-label="搜索标题或消息" oninput="listHistory()"><small>Esc</small></div><div id="histItems"></div><div class="row histFoot">'+B(I('plus')+' 新对话','newSession()')+'<span class="grow"></span><small>↑ ↓ 选择　↵ 打开</small></div></div>');
$('historyPop').style.right=Math.max(7,Math.min(el.clientWidth-$('historyPop').offsetWidth-8,el.getBoundingClientRect().right-key.getBoundingClientRect().right-10))+'px';
$('histQuery').onkeydown=e=>{if(e.isComposing)return;let all=[...$('histItems').querySelectorAll('button')];if(!all.length)return;let i=all.findIndex(b=>b.classList.contains('highlight'));if(e.key==='Enter'){e.preventDefault();all[Math.max(i,0)].click()}else if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();i=i<0?(e.key==='ArrowDown'?0:all.length-1):(i+(e.key==='ArrowDown'?1:-1)+all.length)%all.length;all.forEach((b,n)=>b.classList.toggle('highlight',n===i));all[i].scrollIntoView({block:'nearest'})}};
listHistory();$('histQuery').focus()
}
function listHistory(){
let query=$('histQuery').value.trim().toLowerCase(),group='',html='';
for(let {s,i} of sessions.map((s,i)=>({s,i})).sort((a,b)=>b.s.at-a.s.at)){
let texts=[s.text,...s.msgs.flat().reverse()].filter(Boolean),match=texts.find(t=>t.toLowerCase().includes(query));
if(query&&!match&&!s.title.toLowerCase().includes(query))continue;
let dt=new Date(s.at),days=Math.round((new Date().setHours(0,0,0,0)-new Date(s.at).setHours(0,0,0,0))/86400000),label=days===0?'今天':days===1?'昨天':'更早';
if(group!==label){group=label;html+='<div class="histGroup">'+label+'</div>'}
let title=s.msgs.length?s.title:s.text.trim().slice(0,28)||'新对话';
html+='<button class="historyRow '+(i===sid?'current':'')+'" onclick="sid='+i+';bot(2)">'+I(i===sid?'check':'chat')+'<span class="grow"><b class="clip">'+safe(title)+'</b><small class="clip">'+(s.text?'草稿 · ':'')+safe(match||texts[0]||'尚无消息')+'</small></span><small>'+(days>1?dt.toLocaleDateString():dt.toTimeString().slice(0,5))+'</small></button>'
}
$('histItems').innerHTML=html||empty('没有找到相关对话')
}
