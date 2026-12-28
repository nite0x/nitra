import {test} from "node:test";
import assert from "node:assert/strict";
import {ChatController, conversationKey, type ChatOptions} from "../frontend/features/conversations/runtime/controller";
import {convertEntries, convertEntry, idleChat, readSnapshots, mergeEntries, type ChatState, type HistoryPush} from "../frontend/features/conversations/model/messages";

const target = {project_id:"p",cwd:"/home/test/worktrees/p"};
const session = {id:"thread", name:"会话", cwd:target.cwd};
function setup(request: ChatOptions["request"], isNew = false) {
  return new ChatController({target, session: isNew ? null : session, environment:"wsl-ubuntu", request: (path, init) => path === "/api/settings/default-agent" ? Promise.resolve({provider:"codex"}) as any : request(path, init), stream: async () => {throw new Error("offline");}, created() {}, close() {}});
}

test("new conversations and existing conversations inherit native settings without fixed overrides", async () => {
  let body: any;
  const fresh = setup(async (_path, init) => {body = JSON.parse(String(init?.body)); return {session, chat: idleChat()} as any;}, true);
  assert.deepEqual(fresh.getSnapshot().settings, {});
  await fresh.send("检查默认设置");
  assert.deepEqual(body.settings, {});
  assert.deepEqual(setup(async () => idleChat() as any).getSnapshot().settings, {});
});
const running = (id = "request"): ChatState => ({...idleChat(), id, turn_id:"turn", status:"running", busy:true});

test("loading saved defaults preserves explicit choices and never overrides an existing conversation", async () => {
  let resolve!: (value:any) => void;
  const fresh=setup(async()=>new Promise(done=>{resolve=done;}) as any,true);
  const pending=fresh.loadOptions();
  await Promise.resolve();
  fresh.setSettings({model:'manual',permission:'ask'});
  resolve({models:[],modes:[],defaults:{model:'saved',permission:'full'}});
  await pending;
  assert.deepEqual(fresh.getSnapshot().defaults,{model:'saved',permission:'full'});
  assert.deepEqual(fresh.getSnapshot().settings,{model:'manual',permission:'ask'});
  let body:any;
  const existing=setup(async(path,init)=>{
    if(path.endsWith('/chat-options')) return {models:[],modes:[],defaults:{model:'saved',permission:'full'}} as any;
    if(path.endsWith('/context')) return {} as any;
    body=JSON.parse(String(init?.body));return idleChat() as any;
  });
  await existing.loadOptions();await existing.send('Keep the existing context');
  assert.equal(body.settings,undefined);
});

test("retained drafts can send during an acknowledged provider refresh but wait for a new provider catalog", async t => {
  let release: (value: unknown) => void = () => {};
  let delay = false;
  const c = setup(async () => delay ? new Promise(resolve => {release = resolve;}) as any : {models:[],modes:[]} as any, true);
  t.after(() => c.dispose());
  await c.loadOptions();
  delay = true;
  const refresh = c.loadOptions();
  assert.equal(c.getSnapshot().optionsLoading, true);
  assert.equal(c.canSend(), true);
  release({models:[],modes:[]}); await refresh;
  c.setProvider("cursor");
  assert.equal(c.getSnapshot().optionsLoading, true);
  assert.equal(c.canSend(), false);
  release({models:[],modes:[]});
  for (let tick = 0; tick < 4; tick++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(c.canSend(), true);
});

test("saving defaults during a pending catalog read refreshes the composer without discarding overrides", async () => {
  const previous=Object.getOwnPropertyDescriptor(globalThis,'window');
  const events=new EventTarget();
  Object.defineProperty(globalThis,'window',{value:events,configurable:true});
  let reads=0, resolve!:(value:any)=>void;
  const fresh=setup(async()=>{
    if(++reads===1)return new Promise(done=>{resolve=done;}) as any;
    return {models:[],modes:[],defaults:{permission:'ask'}} as any;
  },true);
  try {
    fresh.connect();const initial=fresh.loadOptions();
    await Promise.resolve();
    assert.equal(fresh.canSend(),false);
    fresh.setSettings({model:'manual'});
    events.dispatchEvent(new CustomEvent('workhub:conversation-defaults',{detail:{environment:'wsl-ubuntu'}}));
    resolve({models:[],modes:[],defaults:{permission:'full'}});await initial;
    for(let i=0;i<4;i++)await new Promise(done=>setImmediate(done));
    assert.equal(reads,2);
    assert.deepEqual(fresh.getSnapshot().defaults,{permission:'ask'});
    assert.deepEqual(fresh.getSnapshot().settings,{model:'manual'});
    assert.equal(fresh.canSend(),true);
  } finally {
    fresh.disconnect();
    if(previous)Object.defineProperty(globalThis,'window',previous);else delete (globalThis as any).window;
  }
});

test("read-only history streams retain newer parts, poll on disconnect and never call control APIs", async t => {
  Object.assign(globalThis, {document: {hidden: false}});
  let tick!: () => void;
  t.mock.method(globalThis, "setInterval", (fn: () => void) => { tick = fn; return 1; });
  t.mock.method(globalThis, "clearInterval", () => {});
  let push!: (snapshot: HistoryPush) => void;
  let finish!: () => void;
  let resolvePage: ((page: any) => void) | undefined;
  const paths: string[] = [];
  const entry = {id:"a",turn_id:"turn",kind:"assistant",text:"已保存"};
  const c = setup(async (path, init) => {
    assert.equal(init?.method, undefined);
    paths.push(path);
    if (paths.length > 1) return new Promise(resolve => { resolvePage = resolve; });
    return {session, entries:[entry], next_cursor:"older"} as any;
  });
  c.options.readOnly = true;
  c.options.stream = async (path, signal) => {
    assert(path.endsWith("/history/events"));
    return new Response(new ReadableStream({start(stream) {
      push = snapshot => stream.enqueue(new TextEncoder().encode("data: " + JSON.stringify(snapshot) + "\n\n"));
      finish = () => stream.close();
      signal.addEventListener("abort", () => { try {stream.close();} catch {} });
    }}), {headers: {"Content-Type":"text/event-stream"}});
  };
  c.connect();
  const flush = () => new Promise(resolve => setImmediate(resolve));
  try {
    await flush();
    push({connected:true,sync:1,entries:[{...entry,status:"inProgress",text:"实时回复"}],waiting:true,confirmations:[{id:"q",title:"需要确认"}]});
    await flush(); tick(); await flush();
    assert.equal(paths.length, 1);
    assert.equal(c.getSnapshot().terminal?.confirmations?.[0].title, "需要确认");
    const history = c.history();
    push({connected:true,sync:2,entries:[{...entry,status:"completed",text:"最终回复"}]});
    await flush();
    resolvePage!({session,entries:[entry]}); await history;
    assert.equal(c.getSnapshot().entries[0].text, "最终回复");
    assert.equal(c.getSnapshot().cursor, "older");
    finish(); await flush(); tick(); await flush();
    assert.equal(paths.length, 3);
    resolvePage!({session,entries:[{...entry,text:"最终保存"}]}); await flush();
    assert.equal(c.getSnapshot().entries[0].text, "最终保存");
    await c.send("不能发送"); await c.handoff(); await c.stop(); await c.answer({id:"q",title:"q",details:"",kind:"questions",can_accept:true}, "accept", {}); await c.poll();
    assert(paths.every(path => path.endsWith("/history")));
  } finally {c.disconnect();}
});

test("disconnected read-only history does not reload on every timer tick", async t => {
  let now = 1000;
  let tick!: () => void;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setInterval", (fn: () => void) => {tick = fn; return 1;});
  t.mock.method(globalThis, "clearInterval", () => {});
  let reads = 0;
  const c = setup(async () => {reads++; return {session, entries: []} as any;});
  c.options.readOnly = true;
  c.connect();
  const flush = () => new Promise(resolve => setImmediate(resolve));
  try {
    await flush();
    tick(); await flush();
    const baseline = reads;
    for (let i = 0; i < 9; i++) {now += 1000; tick(); await flush();}
    assert.equal(reads, baseline, "fallback history reloaded every second");
    now += 1000; tick(); await flush();
    assert.equal(reads, baseline + 1, "fallback never caught up after its interval");
  } finally {c.disconnect();}
});

test("changing an image changes the retry key while identical image retries keep it", async () => {
  const bodies: any[] = [];
  const c = setup(async (_path, options) => {
    bodies.push(JSON.parse(String(options?.body)));
    throw new Error("offline");
  }, true);
  const image = "data:image/png;base64,aGVsbG8=";
  await assert.rejects(c.send("",[image]));
  await assert.rejects(c.send("",[image]));
  await assert.rejects(c.send("",["data:image/png;base64,d29ybGQ="]));
  assert.equal(bodies[0].request_id,bodies[1].request_id);
  assert.notEqual(bodies[1].request_id,bodies[2].request_id);
});

test("image count and total size limits reject without a POST", async () => {
  let calls = 0;
  const c = setup(async () => { calls++; return running() as any; });
  const image = "data:image/png;base64,aGVsbG8=";
  await assert.rejects(c.send("", Array(5).fill(image)), /最多附加 4 张/);
  const large = "data:image/png;base64," + Buffer.alloc(3*1024*1024).toString("base64");
  await assert.rejects(c.send("", [large,large,large]), /总大小不能超过 8 MiB/);
  assert.equal(calls,0);
});

test("official tool rendering receives live output without marking an executing command complete", () => {
  const message = convertEntry({id:"command", turn_id:"turn", kind:"command", command:"npm test", cwd:"/workspace", status:"inProgress", output:"\x1b[32mstarted\x1b[0m"});
  assert.equal(message.status?.type,"running");
  assert.notEqual(typeof message.content,"string");
  const part = message.content[0];
  assert.equal(typeof part,"object");
  if (typeof part !== "object" || part.type !== "tool-call") throw new Error("Expected a tool call");
  assert.deepEqual(part.args,{command:"npm test",cwd:"/workspace"});
  assert.equal(part.isPreliminary,true);
  assert.equal(part.result.output,"started");
  assert.deepEqual(JSON.parse(part.argsText || ""),part.args);
});

test("official tool rendering retains failure details and file changes as inert data", () => {
  const message = convertEntry({id:"command",turn_id:"turn",kind:"command",command:"npm test",status:"failed",output:"<script>failed</script>",exit_code:1,duration_ms:1200});
  const part = message.content[0];
  if (typeof part !== "object" || part.type !== "tool-call") throw new Error("Expected a tool call");
  assert.equal(part.isError,true);
  assert.equal(part.isPreliminary,undefined);
  assert.deepEqual(part.result,{status:"failed",output:"<script>failed</script>",exit_code:1,duration_ms:1200});
  const change = convertEntry({id:"diff",turn_id:"turn",kind:"change",text:"+ added\n- removed",status:"completed"}).content[0];
  if (typeof change !== "object" || change.type !== "tool-call") throw new Error("Expected a file change tool call");
  assert.deepEqual(change.args,{changes:"+ added\n- removed"});
});

test("assistant text and tools share one stable message per turn without merging user turns", () => {
  const entries = [{id:"u",turn_id:"first",kind:"user",text:"检查项目"},{id:"a",turn_id:"first",kind:"assistant",text:"开始检查"},{id:"b",turn_id:"first",kind:"assistant",text:"先运行测试"},{id:"c",turn_id:"first",kind:"command",command:"npm test",status:"inProgress"},{id:"d",turn_id:"first",kind:"assistant",text:"等待结果"},{id:"u",turn_id:"second",kind:"user",text:"继续"},{id:"a",turn_id:"second",kind:"assistant",text:"继续处理"}];
  const messages = convertEntries(entries);
  assert.equal(messages.length,4);
  assert.deepEqual(messages.map(message=>message.role),["user","assistant","user","assistant"]);
  assert.equal(messages[1].status?.type,"running");
  const content = messages[1].content;
  if(typeof content === "string") throw new Error("Expected message parts");
  assert.deepEqual(content.map(part=>part.type),["text","tool-call","text"]);
  assert.equal(content[0].type === "text" && content[0].text,"开始检查\n\n先运行测试");
  const updated = convertEntries(entries.map(entry=>entry.id === "c" ? {...entry,status:"completed",output:"passed"} : entry));
  assert.equal(updated[1].id,messages[1].id);
  assert.equal(updated[1].status?.type,"complete");
});

test("a lost creation response reuses its idempotency key and binds the created thread", async () => {
  const bodies: any[] = [];
  let created = "";
  const c = setup(async (_path, options) => {
    bodies.push(JSON.parse(String(options?.body)));
    if (bodies.length === 1) throw new Error("lost response");
    return {session, chat: running(bodies[1].request_id)} as any;
  }, true);
  c.options.created = s => {created = s.id;};
  await assert.rejects(c.send("第一条消息"));
  assert.equal(c.getSnapshot().draft,"第一条消息");
  await c.send("第一条消息");
  assert.equal(bodies[0].request_id,bodies[1].request_id);
  assert.equal(created,"thread"); assert.equal(c.getSnapshot().session?.id,"thread");
});
test("an acknowledged turn is recovered without posting a second time", async () => {
  let id = "", posts = 0;
  const c = setup(async (_path, options) => {
    if (options?.method === "POST") {posts++; id = JSON.parse(String(options.body)).request_id; throw new Error("lost response");}
    return running(id) as any;
  });
  await c.send("继续处理");
  assert.equal(posts,1); assert.equal(c.getSnapshot().chat.busy,true); assert.equal(c.getSnapshot().draft,"");
  // Further input now steers the active turn rather than silently disappearing.
  await assert.rejects(c.send("运行中补充要求")); assert.equal(posts,2);
});
test("stop and approval responses target the exact session and run", async () => {
  const calls: {path:string; body:any}[] = [];
  const approval = {id:"approval", title:"执行命令", details:"pwd", kind:"decision", can_accept:true};
  const c = setup(async (path, options) => {
    calls.push({path,body:JSON.parse(String(options?.body))});
    return {...running("same-run"), approvals: path.endsWith("/chat") ? [approval] : []} as any;
  });
  await c.send("运行测试");
  await c.answer(approval,"decline",{}); await c.stop();
  assert.equal(calls[1].path,"/api/sessions/thread/chat/approval");
  assert.deepEqual(calls[1].body,{run_id:"same-run",approval_id:"approval",decision:"decline",answers:{}});
  assert.equal(calls[2].body.run_id,"same-run");
});
test("closing while creation is pending keeps the result without reopening or stopping Codex", async () => {
  let resolve!: (value:any)=>void;
  const calls: string[] = [];
  const c = setup((path) => {calls.push(path); return new Promise(r=>{resolve=r;});},true);
  const sending = c.send("后台继续"); c.disconnect();
  resolve({session,chat:running()}); await sending;
  assert.equal(c.getSnapshot().session?.id,"thread");
  assert.equal(c.getSnapshot().chat.busy,true); assert.equal(calls.length,1);
});
test("SSE handles fragmented Chinese text, CRLF, comments and terminal status", async () => {
  const state = {...running(),entries:[{id:"a",turn_id:"turn",kind:"assistant",text:"中文回复"}]};
  const bytes = new TextEncoder().encode(": heartbeat\r\n\r\ndata: "+JSON.stringify(state)+"\r\n\r\ndata: "+JSON.stringify({...state,busy:false,status:"completed"})+"\n\n");
  const snapshots: ChatState[] = [];
  await readSnapshots(new Response(new ReadableStream({start(stream){for(let i=0;i<bytes.length;i+=3) stream.enqueue(bytes.slice(i,i+3));stream.close();}})),s=>snapshots.push(s));
  assert.equal(snapshots.length,2); assert.equal(snapshots[0].entries[0].text,"中文回复"); assert.equal(snapshots[1].status,"completed");
});
test("history and live snapshots deduplicate by turn and item without dropping newer output", () => {
  const saved = [{id:"a",turn_id:"t1",kind:"assistant",text:"第一轮"},{id:"a",turn_id:"t2",kind:"assistant",text:"第二轮"}];
  const merged = mergeEntries(saved,[{...saved[1],text:"第二轮已完成"}]);
  assert.equal(merged.length,2); assert.equal(merged[1].text,"第二轮已完成");
});

test("an old in-flight poll cannot replace a newly accepted turn", async () => {
  Object.assign(globalThis,{document:{hidden:false}});
  let resolve!: (value:any)=>void;
  const c = setup(async (path, options) => {
    if (path.endsWith("/history")) return {session,entries:[]} as any;
    if (options?.method === "POST") return running("new-run") as any;
    return new Promise(r => {resolve=r;});
  });
  c.connect();
  await c.send("新的一轮");
  resolve({...idleChat(),id:"old-run",status:"completed"});
  await new Promise(r=>setImmediate(r));
  assert.equal(c.getSnapshot().chat.id,"new-run");
  assert.equal(c.getSnapshot().chat.busy,true);
  c.disconnect();
});

test("a fresh idle poll releases a retained busy conversation after the completed run expires", async t => {
  let chat = running("expired");
  const states: string[] = [];
  const final = {id:"reply", turn_id:"turn", kind:"assistant", text:"Saved final reply"};
  const c = setup(async path => (path.startsWith("/api/sessions/thread/history")
    ? {session, entries: chat.busy ? [] : [final]}
    : chat) as any);
  t.after(() => c.dispose());
  c.options.activity = (_, state) => states.push(state.status);
  c.connect();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(c.getSnapshot().chat.busy, true);

  c.disconnect();
  chat = idleChat();
  c.connect();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(c.getSnapshot().chat.busy, false);
  assert.deepEqual(c.getSnapshot().entries, [final]);
  assert.deepEqual(states, ["running", "idle"]);
});

test("opening an idle existing conversation needs no previous submitted draft", async () => {
 Object.assign(globalThis,{document:{hidden:false}});
 const c=setup(async path => (path.endsWith("/history") ? {session,entries:[]} : idleChat()) as any);
 c.connect(); await new Promise(r=>setImmediate(r));
 assert.equal(c.getSnapshot().error,"");assert.equal(c.getSnapshot().chat.status,"idle");c.disconnect();
});

test("chat state updates publish session activity for the surrounding list", async () => {
  Object.assign(globalThis, {document: {hidden: false}});
  let chat = idleChat();
  const c = setup(async (path, options) => {
    if (path.endsWith('/history')) return {session, entries: []} as any;
    if (options?.method === 'POST') chat = running('activity-run');
    return chat as any;
  });
  const states: string[] = [];
  c.options.activity = (id, state) => { assert.equal(id, session.id); states.push(state.status); };
  c.connect();
  try {
    await new Promise(r => setImmediate(r));
    await c.send('开始工作');
    chat = {...running('activity-run'), status: 'waiting'};
    await c.poll();
    chat = {...chat, status: 'completed', busy: false};
    await c.poll();
    assert.deepEqual(states, ['idle', 'running', 'waiting', 'completed']);
  } finally { c.disconnect(); }
});

test("existing sessions keep retry identity when the caller changes project context", async () => {
  const bodies: any[] = [];
  const c = setup(async (path, options) => {
    assert(path.startsWith("/api/sessions/thread/"));
    if (options?.method === "POST") bodies.push(JSON.parse(String(options.body)));
    throw new Error("offline");
  });
  c.options.target = {...target,project_id:"other"};
  await assert.rejects(c.send("继续这个会话"));
  c.options.target = undefined;
  await assert.rejects(c.send("继续这个会话"));
  assert.equal(bodies.length,2);
  assert.equal(bodies[0].request_id,bodies[1].request_id);
});

test("a project worktree creates a conversation without a workspace", async () => {
  const calls: {path:string; body:any}[] = [];
  const c = new ChatController({session:null,target:{project_id:"project",cwd:"/repo/worktree"},environment:"local",created(){},close(){},stream:async()=>{throw new Error("offline");},request:async(path,options)=>{
    calls.push({path,body:JSON.parse(String(options?.body))});
    return {session:{...session,cwd:"/repo/worktree"},chat:running()} as any;
  }});
  await c.send("检查代码");
  assert.equal(calls[0].path,"/api/sessions/new");
  assert.equal(calls[0].body.project_id,"project");
  assert.equal(calls[0].body.cwd,"/repo/worktree");
  assert.equal(calls[0].body.workspace_id,undefined);
  assert.equal(c.getSnapshot().session?.id,"thread");
});


test("Cloud creation sends the selected environment without the local worktree or permissions", async () => {
  const requests: Array<{path:string; body:Record<string, unknown>}> = [];
  const c = new ChatController({
    session:null, target:{project_id:"project",cwd:"/repo/worktree"}, environment:"local",
    created(){}, close(){}, stream:async()=>new Response(),
    request:async(path,options)=>{
      if (path === "/api/agents/chat-options?provider=cursor") return {models:[],modes:[]} as any;
      requests.push({path,body:JSON.parse(String(options?.body))});
      return {session:{...session,id:"cloud-thread",provider:"codex-cloud",cloud_environment:"apix"},chat:idleChat()} as any;
    }
  });
  c.setProvider("cursor");
  c.setSettings({permission:"full",model:"local-only"});
  c.setDraft("Cloud smoke test");
  c.selectDraftExecution("cloud");
  assert.equal(c.canSend(),false);
  c.setCloudEnvironment("cloud-config-apix");
  c.selectDraftExecution("local");
  assert.equal(c.getSnapshot().provider,"cursor");
  assert.equal(c.getSnapshot().settings.model,"local-only");
  assert.equal(c.getSnapshot().draft,"Cloud smoke test");
  assert.equal(c.getSnapshot().cloudEnvironment,undefined);
  c.selectDraftExecution("cloud");
  await c.send("Cloud smoke test", [], true, {cwd:"/repo/new-worktree",access:"write"});
  assert.equal(requests[0].path,"/api/sessions/new");
  assert.equal(requests[0].body.cloud_environment,"cloud-config-apix");
  for (const field of ["cwd","project_id","access","allow_shared","bindings","provider"]) assert.equal(requests[0].body[field],undefined);
  assert.deepEqual(requests[0].body.settings,{});
  assert.equal(c.getSnapshot().session?.cloud_environment,"apix");
  assert.equal(c.getSnapshot().session?.provider,"codex-cloud");
  assert.equal(c.getSnapshot().capabilities.handoff,false);
});

test("an imported Cloud conversation without an environment name uses Cloud controls", async () => {
  const calls: string[] = [];
  const cloud = {...session,provider:"codex-cloud" as const};
  const c = new ChatController({session:cloud,environment:"local",created(){},close(){},stream:async()=>new Response(),request:async(path)=>{
    calls.push(path);
    return {} as any;
  }});
  c.updateSession({...cloud,name:"Updated"});
  await c.loadOptions();
  assert.equal(c.isCloud(),true);
  assert.equal(c.getSnapshot().capabilities.handoff,false);
  assert.deepEqual(calls,["/api/sessions/thread/context"]);
});

test("conversation identity depends on environment and session, while new drafts depend on the target", () => {
 const options: ChatOptions = {target,session,environment:"local",request:async()=>({} as any),stream:async()=>new Response(),created(){},close(){}};
 assert.equal(conversationKey(options),conversationKey({...options,target:{project_id:"other",cwd:"/other"}}));
 assert.equal(conversationKey(options),conversationKey({...options,target:{project_id:"p",cwd:session.cwd}}));
 assert.notEqual(conversationKey(options),conversationKey({...options,environment:"wsl"}));
 assert.notEqual(conversationKey({...options,session:null}),conversationKey({...options,target:{project_id:"other",cwd:"/other"},session:null}));
 assert.notEqual(conversationKey({...options,session:null,target:{project_id:"p",cwd:"/one"}}),conversationKey({...options,session:null,target:{project_id:"p",cwd:"/two"}}));
});

test("active-turn input uses steer and recovers a lost acknowledgement without another POST",async()=>{
 const posts:{path:string;body:any}[]=[];let accepted:string[]=[];
 const c=setup(async(path,init)=>{
  if(init?.method==='POST'){
   const body=JSON.parse(String(init.body));posts.push({path,body});
   if(path.endsWith('/steer')){accepted.push(body.request_id);throw new Error('lost steer response');}
   return running(body.request_id) as any;
  }
  return {...running(posts[0].body.request_id),accepted_inputs:accepted} as any;
 });
 await c.send('start');c.setDraft('优先修复测试');await c.send('优先修复测试');
 assert.equal(posts.length,2);assert.equal(posts[1].path,'/api/sessions/thread/chat/steer');
 assert.equal(posts[1].body.turn_id,'turn');assert.equal(posts[1].body.text,'优先修复测试');
 assert.equal(c.getSnapshot().draft,'');assert.equal(c.getSnapshot().chat.busy,true);
});

for (const identity of ["generated", "correlated"]) test(`steering reconciles ${identity} message IDs without collapsing repeated user input`, async () => {
  Object.assign(globalThis, {document: {hidden: false}});
  const text = "再检查一次";
  const original = {id: "original", turn_id: "turn", kind: "user", text};
  let native = [original];
  const requests: string[] = [];
  const state = () => ({...running("active"), entries: [...native], accepted_inputs: [...requests]});
  const c = setup(async (path, init) => {
    if (init?.method === "POST") {
      assert(path.endsWith("/chat/steer"));
      requests.push(JSON.parse(String(init.body)).request_id);
      return {accepted: requests.at(-1), chat: state()} as any;
    }
    return (path.endsWith("/history") ? {session, entries: [...native]} : state()) as any;
  });
  const users = () => mergeEntries(c.getSnapshot().entries, c.getSnapshot().chat.entries).filter(e => e.kind === "user");
  c.connect();
  try {
    await new Promise(resolve => setImmediate(resolve));
    await c.send(text);
    await c.send(text);
    assert.equal(users().length, 3);
    // The native item ID can be unrelated to the request ID, or explicitly
    // identify the second message before the first one is observed.
    const first = {...original, id: identity === "generated" ? "native-first" : requests[1]};
    native = [original, first];
    await c.poll();
    assert.equal(users().length, 3);
    const remaining = "local:" + requests[identity === "generated" ? 1 : 0];
    assert.deepEqual(users().filter(e => e.id.startsWith("local:")).map(e => e.id), [remaining]);
    // Repeated snapshots must not use the same native message to confirm two sends.
    await c.poll();
    assert.equal(users().length, 3);
    assert(users().some(e => e.id === remaining));
    native = [original, first, {...original, id: "native-last"}];
    await c.poll();
    await c.history();
    assert.equal(users().length, 3);
    assert(users().every(e => !e.id.startsWith("local:")));
    assert(users().every(e => e.text === text));
  } finally { c.disconnect(); }
});

test("failed steering preserves the same retry identity and never silently starts a new turn",async()=>{
 const posts:any[]=[];
 const c=setup(async(path,init)=>{
  if(init?.method==='POST'){
   const body=JSON.parse(String(init.body));posts.push({path,body});
   if(path.endsWith('/steer'))throw new Error('unconfirmed');return running(body.request_id) as any;
  }
  return running(posts[0].body.request_id) as any;
 });
 await c.send('start');await assert.rejects(c.send('补充'));await assert.rejects(c.send('补充'));
 assert.equal(posts[1].body.request_id,posts[2].body.request_id);
 assert(posts.slice(1).every(p=>p.path.endsWith('/steer')));assert.equal(c.getSnapshot().draft,'补充');
});

test("drafts, images, files, reading and settings restore through the database on a fresh controller",async()=>{
 Object.assign(globalThis,{document:{hidden:false}});
 const records=new Map<string,any>();
 const make=()=>{
  const c=setup(async(path,init)=>{
   if(path.startsWith('/api/conversation-drafts')){
    if(init?.method==='POST'){records.set(path,JSON.parse(String(init.body)));return {saved:true} as any;}
    return records.get(path) || null;
   }
   return (path.endsWith('/history')?{session,entries:[]}:idleChat()) as any;
  });c.options.persistDraft=true;return c;
 };
 const first=make();first.setDraft('下次继续写');first.setSettings({model:'model',effort:'high',mode:'plan'});
 first.reading={top:250,bottom:false,anchor:'message',offset:4};
 first.draftAttachments=[{id:'image',type:'image',name:'screen.png',contentType:'image/png',status:{type:'complete'},content:[{type:'image',image:'data:image/png;base64,aGVsbG8='}]}];
 first.draftAttachments=[...first.draftAttachments,{id:'file',type:'file',name:'页面.html',contentType:'text/html',status:{type:'complete'},content:[{type:'text',text:'文件路径：/environment/attachments/页面.html'}]}];
 first.persist();await new Promise(r=>setImmediate(r));
 const next=make();next.connect();await new Promise(r=>setImmediate(r));
 try{
  assert.equal(next.getSnapshot().draft,'下次继续写');assert.equal(next.getSnapshot().settings.mode,'plan');
  assert.equal(next.draftAttachments.length,2);assert.equal(next.reading.anchor,'message');
  assert.deepEqual(next.draftAttachments[1].content,[{type:'text',text:'文件路径：/environment/attachments/页面.html'}]);
 }finally{next.disconnect();}
});

test("late draft restoration never replaces text typed during loading",async()=>{
 Object.assign(globalThis,{document:{hidden:false}});let restore!:(v:any)=>void;
 const c=setup(async(path,init)=>{
  if(path.startsWith('/api/conversation-drafts')&&!init?.method)return new Promise(r=>{restore=r;});
  return (path.endsWith('/history')?{session,entries:[]}:idleChat()) as any;
 });c.options.persistDraft=true;c.connect();c.setDraft('正在输入的新内容');
 restore({text:'old',images:[],settings:{},project:'p',reading:{top:0,bottom:true,anchor:'',offset:0},updated:Date.now()});
 await new Promise(r=>setImmediate(r));assert.equal(c.getSnapshot().draft,'正在输入的新内容');c.disconnect();
});

test("history image parts and tool activities retain user-visible shape",()=>{
 const image='data:image/png;base64,aGVsbG8=';
 const user=convertEntry({id:'u',turn_id:'t',kind:'user',text:'看截图',images:[image,'https://external.example/tracker.png']});
 assert.deepEqual(user.content,[{type:'text',text:'看截图'},{type:'image',image}]);
 const source='/workhub-generated-images/icon';
 const generated=convertEntry({id:'icon',turn_id:'t',kind:'assistant',images:[source,'https://external.example/tracker.png'],local_images:{[source]:'signed'}});
 assert.deepEqual(generated.content,[{type:'text',text:''},{type:'text',text:`![生成的图片](<${source}>)`}]);
 const tool=convertEntry({id:'mcp',turn_id:'t',kind:'activity',tool:'repo · search',status:'completed'}).content[0];
 assert.equal(typeof tool==='object'&&tool.type==='tool-call'&&tool.toolName,'repo · search');
});

test("a completed snapshot arriving before history keeps older saved turns first",async()=>{
 Object.assign(globalThis,{document:{hidden:false}});let saved!:(v:any)=>void;
 const old={id:'old',turn_id:'older',kind:'assistant',text:'之前的历史'};
 const live={id:'new',turn_id:'latest',kind:'assistant',text:'最新回复'};
 const c=setup(async(path)=>path.endsWith('/history')?new Promise(r=>{saved=r;}):({...idleChat(),id:'run',turn_id:'latest',status:'completed',entries:[live]} as any));
 c.connect();await new Promise(r=>setImmediate(r));saved({session,entries:[old],next_cursor:'previous-page'});await new Promise(r=>setImmediate(r));
 assert.deepEqual(c.getSnapshot().entries.map(e=>e.id),['old','new']);assert.equal(c.getSnapshot().cursor,'previous-page');c.disconnect();
});

test("a delayed acknowledgement never clears the next draft typed while sending",async()=>{
 let accept!:(v:any)=>void;
 const c=setup(async()=>new Promise(r=>{accept=r;}));
 const sending=c.send('正在发送');c.setDraft('发送期间输入的下一条');accept(running('accepted'));await sending;
 assert.equal(c.getSnapshot().draft,'发送期间输入的下一条');
});

for (const isNew of [false, true]) test(`local user messages appear before ${isNew ? "creation" : "send"} responds and reconcile with history`, async () => {
  Object.assign(globalThis, {document: {hidden: false}});
  let accept!: (value: any) => void;
  let requestID = "";
  const image = "data:image/png;base64,aGVsbG8=";
  let chat = idleChat();
  let history: any[] = [];
  const c = setup(async (path, init) => {
    if (init?.method === "POST") {requestID = JSON.parse(String(init.body)).request_id; return new Promise(resolve => {accept = resolve;});}
    return (path.endsWith("/history") ? {session, entries: history} : chat) as any;
  }, isNew);
  c.setDraft("立即显示");
  const sending = c.send("立即显示", [image]);
  assert.equal(c.getSnapshot().submitting, true);
  assert.equal(c.getSnapshot().draft, "");
  assert.equal(c.getSnapshot().entries.at(-1)?.text, "立即显示");
  assert.deepEqual(c.getSnapshot().entries.at(-1)?.images, [image]);
  const starting = {...idleChat(), id: requestID, status: "starting", busy: true};
  accept(isNew ? {session, chat: starting} : starting); await sending;
  assert.equal(c.getSnapshot().entries.filter(e => e.kind === "user").length, 1);
  const user = {id: "saved-user", turn_id: "turn", kind: "user", text: "立即显示", images: [image]};
  chat = {...running(requestID), entries: [user]}; history = [user];
  c.connect();
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(mergeEntries(c.getSnapshot().entries, c.getSnapshot().chat.entries).filter(e => e.kind === "user").length, 1);
    assert.equal(c.getSnapshot().entries.some(e => e.id.startsWith("local:")), false);
  } finally {c.disconnect();}
});

test("failed local messages restore the draft and attachments and retry only once", async () => {
  let reject!: (error: Error) => void;
  const bodies: any[] = [];
  const c = setup(async (_path, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Promise((_resolve, fail) => {reject = fail;});
  }, true);
  const attachment = {id: "image", type: "image", name: "image.png", contentType: "image/png", status: {type: "complete"}, content: [{type: "image", image: "data:image/png;base64,aGVsbG8="}]} as any;
  c.draftAttachments = [attachment]; c.setDraft("保留消息");
  const first = c.send("保留消息", [attachment.content[0].image]);
  reject(new Error("offline")); await assert.rejects(first);
  assert.equal(c.getSnapshot().entries.length, 0);
  assert.equal(c.getSnapshot().draft, "保留消息");
  assert.equal(c.draftAttachments[0]?.id, "image");
  const retry = c.send("保留消息", [attachment.content[0].image]);
  assert.equal(c.getSnapshot().entries.length, 1);
  assert.equal(bodies[0].request_id, bodies[1].request_id);
  reject(new Error("offline")); await assert.rejects(retry);
});

test("a generated title arriving after reply completion updates the session and list callback", async () => {
  Object.assign(globalThis, {document: {hidden: false}});
  let chat: ChatState = {...running(), status: "completed", busy: false};
  const titles: string[] = [];
  const c = setup(async path => path.endsWith("/history") ? {session, entries: []} as any : chat);
  c.options.managed = (updated, action) => { if (action === "title") titles.push(updated.name!); };
  c.connect();
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(c.getSnapshot().chat.busy, false);
    chat = {...chat, revision: 2, session_name: "修复对话标题生成"};
    await c.poll();
    assert.equal(c.getSnapshot().session?.name, "修复对话标题生成");
    assert.deepEqual(titles, ["修复对话标题生成"]);
    await c.poll();
    assert.deepEqual(titles, ["修复对话标题生成"]);
  } finally { c.disconnect(); }
});

test("a delayed history page cannot overwrite a newer Codex title", async () => {
  Object.assign(globalThis, {document: {hidden: false}});
  let resolveHistory!: (value: any) => void;
  const c = setup(async path => path.endsWith("/history") ? new Promise(resolve => {resolveHistory = resolve;}) : {...idleChat(), session_name: "Codex 的主题标题"} as any);
  c.connect();
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(c.getSnapshot().session?.name, "Codex 的主题标题");
    resolveHistory({session: {...session, name: "未命名对话"}, entries: []});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(c.getSnapshot().session?.name, "Codex 的主题标题");
  } finally {c.disconnect();}
});

test("manual rename survives an already in-flight history response", async () => {
  Object.assign(globalThis, {document: {hidden: false}});
  let resolveHistory!: (value: any) => void;
  const c = setup(async (path, init) => {
    if (path.endsWith("/history")) return new Promise(resolve => {resolveHistory = resolve;});
    if (path.endsWith("/manage")) {
      assert.equal(JSON.parse(String(init?.body)).name, "手动名称");
      return {session: {...session, name: "手动名称"}} as any;
    }
    return idleChat() as any;
  });
  c.connect();
  try {
    await new Promise(resolve => setImmediate(resolve));
    await c.manage("rename", "手动名称");
    resolveHistory({session, entries: []});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(c.getSnapshot().session?.name, "手动名称");
  } finally {c.disconnect();}
});

test("identical polling retains message references and typing does not invalidate the rendered chat", async t => {
  Object.assign(globalThis, {document: {hidden:false}});
  t.mock.method(globalThis,'setInterval',()=>1 as any);
  t.mock.method(globalThis,'clearInterval',()=>{});
  const entry = {id:'reply',turn_id:'turn',kind:'assistant',text:'保持消息引用'};
  const c = setup(async path => path.includes('/history') ? {session,entries:[{...entry}]} as any : {...idleChat(),entries:[{...entry}]} as any);
  c.connect();
  try {
    await new Promise(resolve=>setImmediate(resolve));
    const before = c.getSnapshot(), view = c.getViewSnapshot(), merged = c.mergedEntries();
    let notifications = 0; c.subscribe(()=>notifications++);
    for(let i=0;i<10;i++) { await c.poll(); await c.history(false, true); }
    assert.equal(notifications,0,'identical status responses must not notify React subscribers');
    assert.equal(c.getSnapshot().entries,before.entries);
    assert.equal(c.getSnapshot().chat,before.chat);
    c.setDraft('独立的输入状态');
    assert.equal(c.getSnapshot().draft,'独立的输入状态');
    assert.equal(c.getViewSnapshot(),view,'typing must not invalidate history, toolbar or settings subscribers');
    c.updateSession({...session,name:'新的名称'});
    assert.notEqual(c.getViewSnapshot(),view);
    assert.equal(c.getSnapshot().entries,before.entries);
    assert.equal(c.mergedEntries(),merged);
    entry.text += " updated";
    await c.poll();
    assert.notEqual(c.mergedEntries(),merged);
    assert.equal(c.mergedEntries().at(-1)?.text,entry.text);
  } finally {c.disconnect();}
});

test("inactive tabs pause both interactive and read-only observation without stopping runs and catch up on return", async t => {
  const oldDocument=globalThis.document, oldWindow=globalThis.window;
  let inactive=false, tick!:()=>void;
  const documentEvents=new EventTarget(), windowEvents=new EventTarget();
  Object.assign(globalThis,{document:Object.assign(documentEvents,{hidden:false,documentElement:{hasAttribute:()=>inactive}}),window:windowEvents});
  t.after(()=>Object.assign(globalThis,{document:oldDocument,window:oldWindow}));
  t.mock.method(globalThis,'setInterval',(fn:()=>void)=>{tick=fn;return 1 as any;});
  t.mock.method(globalThis,'clearInterval',()=>{});
  for(const readOnly of [false,true]) {
    const paths:string[]=[]; let streamClosed=false;
    const c=setup(async path=>{paths.push(path);return path.includes('/history')?{session,entries:[]} as any:running() as any;});
    c.options.readOnly=readOnly;
    c.options.stream=async(_path,signal)=>new Response(new ReadableStream({start(stream){signal.addEventListener('abort',()=>{streamClosed=true;stream.close();},{once:true});}}),{headers:{'Content-Type':'text/event-stream'}});
    c.connect();
    try {
      await new Promise(resolve=>setImmediate(resolve));
      c.setDraft('切回时保留草稿');
      inactive=true; windowEvents.dispatchEvent(new Event('workhub:page-visibility'));
      const count=paths.length;
      tick();await c.poll();await c.history();await new Promise(resolve=>setImmediate(resolve));
      assert.equal(paths.length,count,'CSS-hidden tabs must not keep fetching');
      assert(streamClosed,'only the observation stream is disconnected');
      assert.equal(c.getSnapshot().draft,'切回时保留草稿');
      if(!readOnly) assert(c.getSnapshot().chat.busy,'hiding does not stop a backend run');
      inactive=false;windowEvents.dispatchEvent(new Event('workhub:page-visibility'));
      await new Promise(resolve=>setImmediate(resolve));
      assert(paths.length>count,'becoming visible catches up immediately');
      assert(!paths.some(path=>path.endsWith('/stop')));
    } finally {inactive=false;c.disconnect();}
  }
});

for (const provider of ["agy", "cursor"] as const) test(`switching provider to ${provider} loads options, creates a session and disables steering while busy`, async () => {
  const requests: {path: string; body?: any}[] = [];
  const c = new ChatController({
    session: null,
    target: {project_id: "project", cwd: "/repo/worktree"},
    environment: "local",
    created() {},
    close() {},
    stream: async () => { throw new Error("offline"); },
    request: async (path, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({path, body});
      if (path === `/api/agents/chat-options?provider=${provider}${provider === "agy" ? "&basic=1" : ""}`) {
        return {
          provider: provider,
          models: [{id: "gemini-3-pro", model: "gemini-3-pro", displayName: "Gemini 3 Pro", isDefault: true, defaultReasoningEffort: "high", supportedReasoningEfforts: [{reasoningEffort: "high"}]}],
          modes: ["default", "plan", "accept-edits", "auto"],
          capabilities: {steer: false, fork: false, handoff: false, rate_limits: false, voice: false},
        } as any;
      }
      if (path === "/api/sessions/new") {
        return {session: {id: "agy-1", provider: provider, name: "AGY", cwd: "/repo/worktree"}, chat: running(body.request_id)} as any;
      }
      return running() as any;
    },
  });
  c.setProvider(provider);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(c.getSnapshot().provider, provider);
  assert.equal(c.getSnapshot().capabilities.steer, false);
  assert.equal(c.getSnapshot().capabilities.fork, false);
  assert.equal(requests[0].path, `/api/agents/chat-options?provider=${provider}${provider === "agy" ? "&basic=1" : ""}`);

  await c.send("使用 Antigravity 检查测试");
  const createReq = requests.find(r => r.path === "/api/sessions/new");
  assert.equal(createReq?.body.provider, provider);
  assert.equal(c.getSnapshot().session?.provider, provider);
  await assert.rejects(c.send("运行中插话"));
});

test("prediction delivery keeps the completed turn stream alive and never overwrites typed drafts", async () => {
  for (const mode of ["accept", "typed", "dismiss", "navigate"]) {
    let write!: ReadableStreamDefaultController<Uint8Array>;
    let streamSignal: AbortSignal | undefined;
    const active = {...running(), revision: 1};
    const c = setup(async path => {
      if (path.includes("/history")) return {session, entries: []} as any;
      if (path.endsWith("/chat")) return active as any;
      return {} as any;
    });
    c.options.stream = async (_path, signal) => {
      streamSignal = signal;
      return new Response(new ReadableStream<Uint8Array>({start(controller) {write = controller;}}));
    };
    const settle = async (check: () => boolean) => {
      for (let i = 0; i < 100 && !check(); i++) await new Promise(done => setImmediate(done));
      assert.ok(check());
    };
    const push = (state: ChatState) => write.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(state)}\n\n`));
    c.connect();
    try {
      await settle(() => !!write);
      const completed = {...active, revision: 2, busy: false, status: "completed", prediction_pending: true};
      push(completed);
      await settle(() => !c.getSnapshot().chat.busy);
      assert.equal(streamSignal?.aborted, false, "completion aborted prediction delivery");
      if (mode === "typed") c.setDraft("Keep my draft");
      if (mode === "dismiss") c.dismissPrediction();
      if (mode === "navigate") c.disconnect();
      push({...completed, revision: 3, prediction_pending: false, prediction: {source_turn_id: "turn", text: "Check the edge cases"}});
      write.close();
      await new Promise(done => setImmediate(done));
      await new Promise(done => setImmediate(done));
      assert.equal(c.getSnapshot().draft, mode === "typed" ? "Keep my draft" : "");
      assert.equal(c.getSnapshot().chat.prediction?.text, mode === "accept" ? "Check the edge cases" : undefined);
      if (mode === "typed") {
        c.setDraft("");
        assert.equal(c.getSnapshot().chat.prediction, undefined);
      }
      assert.equal(c.getSnapshot().error, "");
    } finally {c.disconnect();}
  }
});


test("fresh conversations load the configured default agent and its own defaults", async () => {
  const paths:string[]=[];
  const c = new ChatController({environment:"local",session:null,target,request:async(path)=>{
    paths.push(path);
    if(path === "/api/settings/default-agent") return {provider:"agy"} as any;
    return {models:[{model:"gemini"}],modes:[],defaults:{model:"gemini",permission:"ask"}} as any;
  },stream:async()=>{throw new Error("offline")},created(){},close(){}});
  await c.loadOptions();
  assert.equal(c.getSnapshot().provider,"agy");
  assert.equal(c.getSnapshot().defaults.model,"gemini");
  assert.deepEqual(paths,["/api/settings/default-agent","/api/agents/chat-options?provider=agy&basic=1"]);
});

test("a manual agent choice wins over a pending default-agent read", async () => {
  let resolve!:(value:any)=>void;
  const c = new ChatController({environment:"local",session:null,target,request:async(path)=>{
    if(path === "/api/settings/default-agent") return new Promise(done=>{resolve=done}) as any;
    return {models:[],modes:[]} as any;
  },stream:async()=>{throw new Error("offline")},created(){},close(){}});
  const pending=c.loadOptions();
  c.setProvider("codex");
  resolve({provider:"agy"});
  await pending;
  assert.equal(c.getSnapshot().provider,"codex");
});

test("recovered polling clears its connection failure while preserving operation errors", async () => {
  let offline = false;
  const controller = setup(async path => {
    if (path.endsWith('/history')) return {session,entries:[],next_cursor:null} as any;
    if (path.endsWith('/chat')) {
      if (offline) throw new Error('fixture offline');
      return idleChat() as any;
    }
    return {} as any;
  });
  controller.connect();
  try {
    await new Promise(resolve => setImmediate(resolve));
    offline = true;
    await controller.poll();
    assert.match(controller.getSnapshot().error, /fixture offline/);
    offline = false;
    await controller.poll();
    assert.equal(controller.getSnapshot().error, '');
    offline = true;
    await controller.poll();
    controller.setError('Failed send: inspect the receipt before retrying');
    await controller.poll();
    assert.equal(controller.getSnapshot().error, 'Failed send: inspect the receipt before retrying');
    offline = false;
    await controller.poll();
    assert.equal(controller.getSnapshot().error, 'Failed send: inspect the receipt before retrying');
  } finally { controller.disconnect(); }
});

for (const provider of ["agy", "cursor"] as const) test(`restored ${provider} history establishes provider capabilities before options reload`, async () => {
  const paths: string[] = [];
  const c = setup(async path => {
    paths.push(path);
    if (path.endsWith("/history")) return {session:{...session,provider},entries:[],has_user_message:true} as any;
    if (path.includes("chat-options")) return {models:[],modes:[]} as any;
    if (path.endsWith("/context")) return {cwd:target.cwd} as any;
    return idleChat() as any;
  });
  c.connect();
  try {
    await c.history();
    for(let i=0;i<6;i++) await new Promise(resolve=>setImmediate(resolve));
    assert.equal(c.getSnapshot().provider,provider);
    assert.equal(c.getSnapshot().session?.provider,provider);
    assert.equal(c.getSnapshot().capabilities.fork,false);
    assert.equal(c.getSnapshot().capabilities.steer,provider === "agy");
    assert(paths.includes(`/api/agents/chat-options?provider=${provider}${provider === "agy" ? "&basic=1" : ""}`));
  } finally { c.disconnect(); }
});


test("parallel project drafts have separate persistence keys while existing sessions retain one identity", () => {
 const options: ChatOptions = {environment:"local",target,session:null,request:async()=>{throw new Error("unused")},stream:async()=>{throw new Error("unused")},created(){},close(){}};
 const first={...options,draftId:"first"}, second={...options,draftId:"second"};
 assert.notEqual(conversationKey(first),conversationKey(second));
 assert.notEqual(conversationKey(first),conversationKey(options));
 assert.equal(conversationKey({...first,session}),conversationKey({...second,session}));
 assert.equal(conversationKey(options),JSON.stringify(["local","draft","",target.project_id,target.cwd]));
});

test("a lost agy creation response is checked by request ID without replaying the first message", async t => {
  for (const outcome of ["created", "timeout", "unreachable"]) {
    await t.test(outcome, async () => {
      const requests: string[] = [];
      let key = "";
      const controller = setup(async (path, init) => {
        if (path.startsWith("/api/agents/chat-options")) return {models:[],modes:[]} as any;
        requests.push(path);
        if (path === "/api/sessions/new") {
          key = JSON.parse(String(init?.body)).request_id;
          throw new TypeError("Load failed");
        }
        assert.equal(path, "/api/session-creations/"+key);
        assert.equal(init?.method, undefined);
        if (outcome === "created") return {session:{...session,provider:"agy"},chat:idleChat()} as any;
        if (outcome === "timeout") throw Object.assign(new Error("首条消息尚未发送"),{code:"agy_creation_timeout"});
        throw new TypeError("Load failed");
      }, true);
      try {
        controller.setProvider("agy");
        await new Promise(resolve => setImmediate(resolve));
        if (outcome === "created") {
          await controller.send("hello");
          assert.equal(controller.getSnapshot().session?.id,session.id);
        } else {
          await assert.rejects(controller.send("hello"), outcome === "timeout" ? /首条消息尚未发送/ : /无法确认首条消息是否已发送/);
          assert.equal(controller.getSnapshot().draft, "hello");
        }
        assert.deepEqual(requests, ["/api/sessions/new","/api/session-creations/"+key]);
      } finally {controller.dispose();}
    });
  }
});
