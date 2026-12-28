import {test} from "node:test"
import assert from "node:assert/strict"
import {reconcile} from "../frontend/features/runs/feed"
import {elapsed, keyOf, phase, type Run} from "../frontend/features/runs/model"
import {defaults, ordered, parsePreferences} from "../frontend/features/runs/preferences"

const local = {id:"local",name:"Local",connected:true}
const sample:Run = {environment:"local",id:"turn",kind:"agent",session:"session",title:"Work",cwd:"/app",
  status:"running",started:100,revision:2,commands:0,failures:0}

test("run projections deduplicate, retain object identity and guard terminal states in a single environment", () => {
  const [current] = reconcile([], [sample,sample,{...sample,revision:1}],local)
  assert.equal(reconcile([current],[sample],local)[0],current)
  const [done] = reconcile([current],[{...sample,status:"completed",ended:131,review:"pending",revision:4}],local)
  assert.equal(reconcile([done],[{...sample,revision:5}],local)[0],done)
  const [accepted] = reconcile([done],[{...done,review:"accepted",historical:true}],local)
  assert.equal(accepted.review,"accepted")
  assert.equal(reconcile([accepted],[done],local)[0],accepted)
  const other = reconcile([],[sample],{...local,id:"wsl"})[0]
  assert.notEqual(keyOf(current),keyOf(other))
  assert.deepEqual(reconcile([done],[],local),[])
  assert.equal(reconcile([done],[{...sample,id:"next"}],local)[0].status,"running")
})
test("restarting the service or losing write access revokes older higher-revision controls", () => {
  const privileged = {...sample, status:"waiting",revision:12,can_stop:true,request_kind:"approval" as const,request_id:"old"}
  const offline = reconcile([privileged],[{...sample,status:"unknown",revision:0}],local)[0]
  assert.equal(phase(offline),"unknown")
  assert.equal(offline.request_id,undefined)
  assert(!offline.can_stop)
  const restricted = reconcile([privileged],[{...sample,read_only:true,revision:1}],local)[0]
  assert(restricted.read_only)
  assert(!restricted.can_stop)
  assert.equal(reconcile([restricted],[sample],local)[0].read_only,undefined)
  const completed = {...sample,status:"completed",review:"accepted" as const,historical:true}
  assert.equal(reconcile([completed],[offline],local)[0],completed)
  assert.equal(reconcile([completed],[privileged],local)[0],completed)
})
test("card times use reliable lifecycle boundaries and never infer a finish from activity", () => {
  const requested = {...sample,request_kind:"question" as const,waiting_since:120}
  assert.equal(elapsed(requested,138),"00:18")
  assert.equal(elapsed({...requested,waiting_since:undefined},138),"")
  assert.equal(elapsed({...sample,started:0},138),"")
  const finished = {...sample,status:"failed",pulse:[130]}
  assert.equal(elapsed(finished,500),"")
  assert.equal(elapsed({...finished,ended:144},500),"00:44")
  assert.equal(phase({...finished,attention:["old"]}),"failed")
})
test("persistent settings reject invalid values, keep stable manual order on ticks and append a new turn", () => {
  const p = parsePreferences({size:"__proto__",group:["project"],sort:"manual",pins:"x",manual:[keyOf(sample),null,keyOf(sample)]})
  assert.deepEqual(p,{...defaults,sort:"manual",manual:[keyOf(sample)]})
  const rows = [sample,{...sample,id:"new",started:230}]
  for (const now of [250,999]) assert.deepEqual(ordered(rows,p,now).map(r=>r.id),["turn","new"])
})

test("restoring a superseded historical pin accepts its exact run and leaves the current turn independent", () => {
  const old = {...sample,status:"completed",ended:120,unread:true,historical:true,superseded:true,read_only:true}
  const restored = {...old,historical:false,superseded:false,pinned_at:300,read_only:false,revision:1}
  const next = {...sample,id:"later",started:240}
  const rows = reconcile([old,next],[next,restored],local)
  assert.deepEqual(rows.map(row=>[row.id,row.pinned_at,row.unread]),[["later",undefined,undefined],["turn",300,true]])
})
