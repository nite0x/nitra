import assert from "node:assert/strict"
import {test} from "node:test"
import {changeSelection, deliver, planDelivery, planKey, references} from "../frontend/features/runs/bot-delivery"
import type {Run} from "../frontend/features/runs/model"

const run: Run = {
  environment:"local",kind:"agent",id:"r",session:"s",turn_id:"turn",project:"Project",
  title:"same",cwd:"/",status:"running",can_steer:true,provider:"codex",started:1,commands:0,failures:0,
}
const remote = {...run,environment:"remote"}

test("Bot selection is scoped to conversation, environment and turn, never execution children", () => {
  const nested = {...run,children:[{id:"child",status:"running"}]}
  const list = changeSelection([],[nested,nested,remote,{...run,kind:"terminal"}])
  assert.equal(list.length,2)
  assert.doesNotMatch(references(list), /child/)
  assert.match(references(list), /environment=remote/)
  assert.equal(references([]),"")
  assert.deepEqual(changeSelection(list,[remote]),[nested])
  assert.deepEqual(changeSelection([nested],[run,remote]),[run,remote])
  assert.deepEqual(changeSelection(list,[run,remote]),[])
  const replacement = {...run,id:"new"}
  assert.deepEqual(changeSelection([run],[replacement]),[replacement])
  assert.ok(planDelivery(list,[replacement,remote])[0].skip)
  assert.ok(planDelivery([run],[{...run,turn_id:"new"}])[0].skip)
})

test("Delivery guard ignores output revisions while invalidating state and access changes", async () => {
  const key = planKey(planDelivery([run],[run]))
  assert.equal(key,planKey(planDelivery([run],[{...run,revision:9}])))
  for (const patch of [
    {status:"stopping"},{status:"unknown"},{status:"failed"},{status:"waiting"},
    {request_kind:"approval"},{request_kind:"question"},{review:"accepted"},{read_only:true},
    {superseded:true},{historical:true},{can_steer:undefined},{turn_id:""},{id:"old"},
  ] satisfies Partial<Run>[]) {
    const plan = planDelivery([run],[{...run,...patch}])
    assert.notEqual(planKey(plan),key)
    assert.ok(plan[0].skip)
    const receipt = await deliver(plan[0],() => assert.fail("must not deliver"))
    assert.equal(receipt.status,"skipped")
  }
})

test("Only failed receivers can retry, using their original idempotency key", async () => {
  const another = {...remote,id:"third",session:"third"}
  const rows = [run,remote,another]
  const [a,b,c] = planDelivery(rows,rows)
  const feedback = await Promise.all([
    deliver(a,async () => ({accepted:a.requestID})),
    deliver(b,async () => ({pending:true})),
    deliver(c,async () => ({accepted:"other"})),
  ])
  assert.deepEqual(feedback.map(item => item.status),["accepted","pending","failed"])
  assert.deepEqual(planDelivery(rows,rows,feedback),[c])
  assert.deepEqual(planDelivery([],rows),[])
  assert.deepEqual(planDelivery([remote],rows,feedback),[])
})
