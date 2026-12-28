import assert from "node:assert/strict"
import test from "node:test"
import { boardPhase, boardRows, keyOf, phase, type Run } from "../frontend/features/runs/model"
import { projectCards, parentManaged, relations } from "../frontend/features/runs/relations"
import { defaults, parsePreferences } from "../frontend/features/runs/preferences"

function run(session:string,batch?:string,patch:Partial<Run>={}):Run {
  return {kind:"agent",session,id:session,environment:"local",title:"same",status:"running",started:1,cwd:"/",commands:0,failures:0,
    delegation:batch ? {batch_id:batch,title:"check",source:"Nitra Bot"} : undefined,...patch}
}

test("only explicit dispatch batches collapse independent rows, never provider workers or history",()=>{
  const parent = run("ordinary")
  const worker = {id:"w",status:"running",path:"internal"}
  const nested = run("a","1",{children:[worker]})
  const rows = boardRows([parent,run("solo",undefined,{children:[worker]}),nested,run("a","1",{environment:"remote",read_only:true}),
    run("b","2"),run("c","2",{review:"pending",status:"completed"}),run("orphan","3"),
    run("old","3",{superseded:true}),run("done","3",{review:"accepted",status:"completed"})])
  const {groups,membership} = relations([...rows,nested])
  assert.equal(rows.length,7)
  assert.deepEqual(groups.map(group=>group.children.length),[2,2])
  assert.equal(projectCards(rows,membership).length,5)
  assert.deepEqual(projectCards([nested],membership),[groups[0].anchor])
  assert.equal(membership.get(keyOf(nested))?.children[1].read_only,true)
  assert.equal(groups[0].children[0].children?.[0],worker)
  assert.equal(keyOf(groups[0].anchor),keyOf(relations([run("a","1",{id:"retry"}),rows[3]]).groups[0].anchor))
})

test("a real parent keeps its request, invalid or cyclic edges leave the cards actionable",()=>{
  const link = (session:string,parent:string) => run(session,undefined,{delegation:{batch_id:parent,source:"Nitra",title:"batch",
    parent_session:parent,parent_environment:"local",parent_run:parent}})
  const parent = run("parent",undefined,{request_id:"ask",request_kind:"approval"})
  const child = link("child","parent")
  const rows = [child,parent]
  const {groups,membership} = relations(rows)
  assert.deepEqual(projectCards(rows,membership),[parent])
  assert.equal(groups[0].parent?.request_id,"ask")
  for (const invalid of [[child],[link("a","a")],[link("a","b"),link("b","a")]]) {
    assert.deepEqual(projectCards(invalid,relations(invalid).membership),invalid)
  }
})

test("obsolete view settings are discarded without losing pin, order or grouping",()=>{
  const expected = {...defaults,group:"project",manual:["a"],folded:["x"],pins:["b"]}
  assert.deepEqual(parsePreferences({...expected,view:"canvas",zoom:2}),expected)
})

test("a running parent suppresses child errors but never hides a real question",()=>{
  const parent = run("parent")
  const child = run("child",undefined,{status:"failed",review_policy:"parent",delegation:{
    batch_id:"batch",source:"Bot",title:"A",parent_environment:"local",parent_session:"parent",parent_run:"parent"}})
  const rows = parentManaged([parent,child])
  assert.equal(phase(rows[1]),"ended")
  assert.equal(rows[1].status,"failed")
  assert.equal(boardPhase(relations(rows).groups[0].anchor),"running")
  assert.equal(phase(parentManaged([{...parent,id:"next"},child])[1]),"failed")
  const question = {...child,status:"completed",request_kind:"question" as const,request_id:"ask"}
  const {groups} = relations(parentManaged([parent,question]))
  assert.equal(boardPhase(groups[0].anchor),"question")
  assert.equal(phase(groups[0].parent!),"running")
  assert.equal(groups[0].children[0].request_id,"ask")
})
