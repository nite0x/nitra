import assert from "node:assert/strict"
import test from "node:test"
import { batches, groupKey, layout } from "../frontend/features/runs/board-model"
import { activity, boardRows, keyOf, recentSteps, stepName, type Run } from "../frontend/features/runs/model"
import { defaults, moved, ordered } from "../frontend/features/runs/preferences"

function run(id: string, patch: Partial<Run> = {}): Run {
  return {
    id, session: "s", kind: "agent", title: id, environment: "local", project: "web", cwd: "/repo",
    started: 100, commands: 0, failures: 0, status: "running", ...patch,
  }
}

test("manual boards have a continuous pinned-first grid with no headings, even after fold restore", () => {
  const rows = [run("b"), run("a"), run("c")]
  const prefs = { ...defaults, sort: "manual" as const, manual: rows.map(keyOf),
    pins: [keyOf(rows[2])], folded: ["", "pinned", "state:running"] }
  const result = batches(ordered(rows, prefs, 300), prefs)
  assert.equal(result.length, 1)
  assert.equal(result[0].title, "")
  assert.equal(result[0].folded, false)
  assert.deepEqual(result[0].items.map(row => row.id), ["c","b","a"])
  const grouped = batches(ordered(rows, prefs, 300), {...prefs, group: "state"})
  assert.deepEqual(grouped.map(batch => [batch.key, batch.folded]), [["pinned",true],["state:running",true]])
})

test("project identities, environments and providers keep independent groups and fold keys", () => {
  const a = run("a", {provider: "agy", project_id: "1"})
  const b = run("b", {provider: "codex", project_id: "2"})
  const c = run("c", {provider: "codex", project_id: "2", cloud_environment: "remote"})
  const d = run("d", {provider: "codex", project_id: "2", environment: "wsl"})
  const e = run("e", {provider: "codex", project_id: "2", cwd: "/other"})
  const rows = [a, b, c, d, e]
  const prefs = { ...defaults, group: "project" as const }
  const folded = [groupKey(b, prefs)]
  const groups = batches(rows, {...prefs, folded})
  assert.deepEqual(groups.map(x => x.items), [[a], [b,e], [c], [d]])
  assert.deepEqual(groups.map(x => x.folded), [false,true,false,false])
  assert.deepEqual(batches(rows, {...prefs, folded, group: "env"}).map(x => x.items), [[a,b,e],[c],[d]])
  assert.deepEqual(batches(rows, {...prefs, folded, group: "agent"}).map(x => x.items), [[a],[b,c,d,e]])
  const plan = layout(groups, {group: "project",size:"medium"}, 1752, 800)
  assert.deepEqual(plan.spans, [1,2,1,1])
})

test("state grouping counts failures and requests once and separates acceptance from completion", () => {
  const live = run("a")
  const error = run("b", {status:"failed", attention:["failed"]})
  const question = run("c", {request_kind:"question"})
  const review = run("d", {status:"completed", review:"pending"})
  const accepted = run("e", {status:"completed", review:"accepted"})
  const groups = batches([live,error,question,review,accepted], {...defaults, group: "state"})
  assert.deepEqual(groups.map(x => x.items), [[error,question], [review], [live], [accepted]])
})

test("automatic density follows available space and number of runs", () => {
  const rows = Array.from({length:200}, (_, i) => run(String(i)))
  const fill = (n: number, width: number, height: number) => layout(batches(rows.slice(0,n), defaults), {...defaults, size:"auto"}, width, height)
  assert.equal(fill(1,1752,850).density, "large")
  for (const width of [1500,1752]) {
    assert.equal(fill(10,width,850).density, "medium")
    assert.equal(fill(10,width,850).columns, 5)
  }
  assert.equal(fill(10,1752,340).density, "small")
  assert.equal(fill(50,1752,850).columns, 6)
  assert.equal(fill(200,1752,850).density, "small")
  assert.equal(fill(10,200,850).columns, 1)
  assert.deepEqual(fill(0,0,0).spans, [])
})

test("moving visible cards leaves filtered identities in place and cannot import another group", () => {
  const rows = [run("a"),run("b"),run("c"),run("d"),run("e")]
  const order = rows.map(keyOf)
  const [a,b,c,d,e] = order
  assert.deepEqual(moved(order,[a,c,e],e,a), [e,b,a,d,c])
  assert.deepEqual(moved(order,[a,c,e],a,d), order)
  assert.deepEqual(moved(order,[a,c,e],d,c), order)
})

test("recent actions separate completed steps from current work and collapse adjacent duplicates", () => {
  const step = (id:string, action:string, label="", status="completed") =>
    ({id,kind:"command",action,label,status,completed_at_ms: status==="completed" ? Number(id)*1000 : undefined})
  const steps = [step("1","go-test"),step("2","edit","App.tsx"),step("3","read","main.go"),
    step("4","git-stat"),step("5","git-stat"),step("6","test","sidebar","inProgress")]
  const row = run("a",{steps})
  assert.deepEqual(recentSteps(row).map(s => s.id),["5","3","2"])
  assert.equal(activity(row),stepName(steps[5]))
  assert.notEqual(activity(run("a",{steps:steps.slice(0,5)})),stepName(steps[4]))
  assert.equal(recentSteps(run("b",{steps:[steps[0]]})).length,1)
  assert.equal(recentSteps(run("b")).length,0)
  assert.doesNotMatch(stepName(step("7","","zsh")),/zsh/)
})

test("service previews require the exact active process in the same environment and session", () => {
  const agent = run("agent",{background_id:"server"})
  const process = run("server",{kind:"process",ports:[5173]})
  const terminal = run("term",{kind:"terminal"})
  for (const patch of [{status:"exited"},{session:"other"},{environment:"remote"},{id:"other"},{historical:true}])
    assert.deepEqual(boardRows([agent,{...process,...patch},terminal]),[agent])
  assert.deepEqual(boardRows([agent,process,terminal]),[{...agent,ports:[5173]}])
})
