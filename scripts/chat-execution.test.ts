import {test} from "node:test";
import assert from "node:assert/strict";
import {existsSync, readFileSync} from "node:fs";
import {homedir} from "node:os";
import {join} from "node:path";
import {convertEntries, mergeEntries, mergeHistoryEntries, type Entry} from "../frontend/features/conversations/model/messages";
import {executionGroups} from "../frontend/features/conversations/model/tool-presentation";
import {redactExecution, stepDuration, stepName, type Step} from "../frontend/entities/conversations/execution";

interface EventInput {
  id:string; rev?:number; status?:string; kind?:string; text?:string; path?:string; started?:number;
}
const fixture = join(process.env.NITRA_RUN_KIT || join(homedir(),"Downloads","Nitra-Run-Kit"),"fixtures.json");
const turn = "different-turn";
const run = "run";
function event(input: EventInput): Entry {
  const kind = input.kind === "read" || input.kind === "test" ? "command" : input.kind || "command";
  return {kind,id:input.id,turn_id:turn,run_id:run,text:input.text,revision:input.rev,status:input.status,
    ...(kind === "assistant" ? {} : {step:{kind,id:input.id,status:input.status||"completed",action:input.kind,label:input.path||"",started_at_ms:input.started}}),
    ...(input.path ? {command_actions:[{type:"read",path:input.path}]} : {})};
}
test("Run Kit event contracts use the live message converter, turn summary and execution grouping", {skip:!existsSync(fixture)}, async t => {
  const samples: {group:string;name:string;input:{events:EventInput[];runStatus:string};expected:Record<string,unknown>}[] = JSON.parse(readFileSync(fixture,"utf8"));
  for (const sample of samples.filter(s=>s.group==="events")) await t.test(sample.name,()=>{
    const entries = mergeEntries([],sample.input.events.map(event));
    const messages = convertEntries(entries,{id:run,turn_id:turn,status:sample.input.runStatus,busy:sample.input.runStatus==="running"});
    const summaries = messages.flatMap(message => message.metadata?.custom?.execution ? [message.metadata.custom.execution] : []);
    const parts = messages.flatMap(m=>typeof m.content === "string" ? [] : m.content.filter(p=>p.type==="tool-call"));
    const groups = executionGroups(parts);
    const actual = {steps:parts.length, status:entries[0].status, groups:groups.length, uniqueFiles:groups[0]?.uniqueFiles, failures:summaries[0]?.failures, blocks:summaries[0]?.blocks.length, summaries:summaries.length};
    // Card ordering is checked against these same fixtures in app-run-*.test.ts.
    for(const [key,value] of Object.entries(sample.expected)) if (key!=="recent" && key!=="current") assert.deepEqual(actual[key as keyof typeof actual],value,key);
  });
});
test("replayed updates never roll a finished tool back, even without revisions", () => {
  const ended = event({id:"1",status:"completed"});
  const replay = event({id:"1",status:"running"});
  assert.equal(mergeEntries([ended],[replay])[0].status,"completed");
  assert.equal(mergeEntries([ended],[{...ended,run_id:"other-run"}]).length,2);
  assert.equal(mergeEntries([],[{...ended,id:""},{...ended,id:""}]).length,2);
});
test("execution details, labels and copied text share credential and private path redaction", () => {
  const source = "Authorization: Bearer testSecret\nhttps://name:testSecret@host.test\nPRIVATE_TOKEN=testSecret\n-----BEGIN RSA PRIVATE KEY-----\ntestSecret\n-----END RSA PRIVATE KEY-----\n/Users/testSecret/repo/src/a.ts";
  assert.doesNotMatch(redactExecution(source), /testSecret/);
  assert.doesNotMatch(JSON.stringify(convertEntries([{...event({id:"x",status:"completed"}),command:source,output:source,cwd:"/home/testSecret"}])), /testSecret/);
  const step:Step={id:"step",kind:"command",action:"git-status",action_count:3,label:"",status:"completed"};
  assert.equal(stepName(step),"检查工作区状态等 3 项");
  assert.equal(stepDuration({...step,duration:-4,started_at_ms:123,completed_at_ms:249}),126);
  assert.equal(stepDuration({...step,started_at_ms:123,completed_at_ms:22}),undefined);
});
test("a command-only turn counts failed calls after replay and has no overview while unresolved", () => {
  const commands = Array.from({length:41},(_,i)=>({...event({id:String(i),status:"completed"}),exit_code:[2,7,40].includes(i)?1:0,turn_status:"completed",turn_step_count:41}));
  const messages = convertEntries(mergeEntries(commands,commands));
  const summary = messages[0].metadata?.custom?.execution;
  assert.equal(summary?.steps,41);
  assert.equal(summary?.blocks.length,1);
  assert.equal(summary?.failures,3);
  assert.equal(convertEntries(commands.map(entry=>({...entry,turn_status:"unknown"})))[0].metadata?.custom?.execution,undefined);
});

test("saved page anchors are run-specific and out-of-order revisions cannot overwrite a terminal call", () => {
  const own=event({id:"common",status:"completed",rev:3});
  const other={...own,run_id:"another"};
  const old={...other,revision:2,status:"running"};
  const replay=mergeHistoryEntries([own],[other,old]);
  assert.equal(replay.length,2);
  assert.deepEqual(replay.map(entry=>entry.status),["completed","completed"]);
  assert.equal(new Set(convertEntries(replay).map(entry=>entry.id)).size,2);
  assert.equal(mergeEntries([old],[{...other,revision:undefined}])[0].status,"completed");
});
test("a compound command exit status is not proof of an individual test result", () => {
  const entries = [0,1].map(exit_code=>{
    const item = event({id:String(exit_code),kind:"test",status:exit_code ? "failed":"completed"});
    return {...item,step:{...item.step!,action_count:2},exit_code};
  });
  const summary = convertEntries(entries)[0].metadata?.custom?.execution;
  assert.equal(summary?.steps,2);
  assert.equal(summary?.failures,1);
  assert.deepEqual(summary?.tests,{passed:0,failed:0});
});
test("only the final reply owns evidence across supplements and child updates", () => {
  const a = event({id:"a",kind:"test",status:"completed"});
  const b = event({id:"b",kind:"test",status:"failed"});
  const entries:Entry[]=[
    {...a,exit_code:0,children:[{id:"agent",status:"running"}]},
    {id:"user",turn_id:turn,run_id:run,kind:"user",text:"more"},
    {...b,exit_code:1,children:[{id:"agent",status:"completed"},{id:"agent2",status:"failed"}]},
    {...event({id:"reply",kind:"assistant",text:"Result"}),turn_wait_ms:555,turn_tokens:123,turn_duration_ms:7200}
  ];
  const messages=convertEntries(entries);
  assert.equal(messages.length,3);
  assert.equal(messages[0].metadata?.custom?.execution,undefined);
  const summary=messages[2].metadata?.custom?.execution;
  assert.equal(summary?.blocks.length,2);
  assert.deepEqual(summary?.tests,{passed:1,failed:1});
  assert.deepEqual(summary?.children,[{id:"agent",status:"completed"},{id:"agent2",status:"failed"}]);
  assert.equal(summary?.waitMs,555);
  assert.equal(summary?.durationMs,7200);
  assert.equal(summary?.tokens,123);
});

test("terminal hints describe a step without leaking arguments or counting pipeline results", () => {
  const entry = event({id:"pipeline",status:"completed"});
  const step = {...entry.step!,action:"test-command",label:"private-argument"};
  assert.equal(stepName(step),"运行测试");
  assert.equal(stepName({...step,action:"web-build"}),"构建前端");
  assert.equal(stepName({...step,action:"command"}),"执行终端命令");
  const messages = convertEntries([{...entry,step,exit_code:0,turn_status:"completed"}]);
  assert.deepEqual(messages[0].metadata?.custom?.execution?.tests,{passed:0,failed:0});
});
