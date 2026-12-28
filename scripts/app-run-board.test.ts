import assert from "node:assert/strict"
import test from "node:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { nextExpiry, pinTarget } from "../frontend/features/runs/lifecycle"
import { splitEdge } from "../frontend/features/runs/board-drag"
import { batches, groupKey, layout } from "../frontend/features/runs/board-model"
import {
  activity, activeServiceCount, activeSteps, boardRows, destination, elapsed, keyOf, phase, recentSteps, serviceRows,
  stepCountLabel, stepName, stepTime, type Run, type Step,
} from "../frontend/features/runs/model"
import { defaults, moved, ordered } from "../frontend/features/runs/preferences"

function run(id: string, patch: Partial<Run> = {}): Run {
  return {
    id, session: "s", kind: "agent", title: id, environment: "local", project: "web", cwd: "/repo",
    started: 100, commands: 0, failures: 0, status: "running", ...patch,
  }
}

test("manual boards have a continuous pinned-first grid with no headings, even after fold restore", () => {
  const rows = [run("b"), run("a"), run("c")]
  const prefs = { ...defaults, group:"none" as const, sort: "manual" as const, manual: rows.map(keyOf),
    pins: [keyOf(rows[2])], folded: ["", "pinned", "state:running"] }
  const result = batches(ordered(rows, prefs, 300), prefs)
  assert.equal(result.length, 1)
  assert.equal(result[0].title, "")
  assert.equal(result[0].folded, false)
  assert.deepEqual(result[0].items.map(row => row.id), ["c","b","a"])
  const grouped = batches(ordered(rows, prefs, 300), {...prefs, group: "state"})
  assert.deepEqual(grouped.map(batch => [batch.key, batch.folded]), [["state:running",true]])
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
  assert.deepEqual(groups.map(x => x.items), [[error,question,review], [live], [accepted]])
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

test("only the closest edge inside the board competes with card reordering", () => {
  const area = {left:200,top:100,right:1400,bottom:900} as DOMRect
  assert.equal(splitEdge(area,207,300),"left")
  assert.equal(splitEdge(area,1390,300),"right")
  assert.equal(splitEdge(area,206,101),"top")
  assert.equal(splitEdge(area,678,882),undefined)
  assert.equal(splitEdge(area,678,883),"bottom")
  assert.equal(splitEdge(area,864,400),undefined)
  assert.equal(splitEdge(area,170,100),undefined)
})

test("recent actions separate completed steps from current work and preserve distinct calls with the same name", () => {
  const step = (id:string, action:string, label="", status="completed") =>
    ({id,kind:"command",action,label,status,completed_at_ms: status==="completed" ? Number(id)*1000 : undefined})
  const steps = [step("1","go-test"),step("2","edit","App.tsx"),step("3","read","main.go"),
    step("4","git-stat"),step("5","git-stat"),step("6","test","sidebar","inProgress")]
  const row = run("a",{steps})
  assert.deepEqual(recentSteps(row).map(s => s.id),["5","4","3"])
  assert.equal(activity(row),stepName(steps[5]))
  assert.notEqual(activity(run("a",{steps:steps.slice(0,5)})),stepName(steps[4]))
  assert.equal(recentSteps(run("b",{steps:[steps[0]]})).length,1)
  assert.equal(recentSteps(run("b")).length,0)
  const command = step("7","command","zsh -c hidden","inProgress")
  assert.equal(activity(run("a",{steps:[command]})), "正在执行命令")
  assert.equal(activity(run("a",{steps:[{...command,program:"git"}]})), "运行 git")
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

test("cards preserve calls with distinct IDs, include failures, and follow source order across clock skew", () => {
  const steps = Array.from({length: 105}, (_, index) => ({
    id: String(index), kind: "command", action: "git-stat", label: "",
    status: index === 103 ? "failed" : "completed", started_at_ms: (105 - index) * 1000,
  }))
  const row = run("many", {steps})
  assert.deepEqual(recentSteps(row).map(step => step.id), ["104", "103", "102"])
  assert.equal(activity(row), "运行中")
  assert.equal(stepCountLabel({...row,step_count:105,steps:steps.slice(-100)}), "最近 100 步 · 共 105 步")
})

test("completed questions preempt review, and old or cancelled requests cannot be revived", () => {
  const row = run("q", {status: "completed", request_kind: "question", request_id: "q1", review: "pending"})
  assert.equal(phase(row), "question")
  assert.equal(phase({...row, historical: true}), "ended")
  assert.equal(phase({...row, status: "interrupted"}), "ended")
  assert.equal(phase({...row, status: "stopping"}), "running")
  assert.equal(activity({...row, status: "stopping"}), "停止中")
  assert.equal(phase({...row, status: "failed"}), "failed")
})

test("unverified, cross-binding and cloud ports never attach previews to agent rows", () => {
  const agent = run("agent", {background_id: "server", ports: [9999]})
  const server = run("server", {kind: "process", ports: [5173]})
  for (const patch of [{cwd: "/other"}, {cloud_environment: "other"}, {ports: [-1, 0, 70000]}, {status: "exited"}])
    assert.equal(boardRows([agent, {...server, ...patch}])[0].ports?.length ?? 0, 0)
})

test("service totals count only distinct live instances and retain exited terminals and logs", () => {
  const running = run("same", {kind: "process"})
  const other = {...running, environment: "remote"}
  const terminal = run("same", {kind: "terminal", status: "exited"})
  const history = run("previous", {kind: "process", status: "failed", has_log: true})
  const rows = [running, other, {...running,session:"shadow"}, terminal, history]
  assert.equal(activeServiceCount(rows), 2)
  assert.deepEqual(serviceRows(rows), [running, other, terminal, history])
  assert.equal(activeServiceCount([...rows,{...running,status:"exited"}]), 1)
  assert.equal(activeServiceCount([{...running,status:"unknown"}]),0)
  assert.deepEqual(boardRows(rows), [])
})

test("latest started action shows concurrent count without displacing history, missing timestamps stay absent", () => {
  const first = {kind:"command", action:"read", label:"app.ts", id:"1", status:"running", started_at_ms:2900}
  const second = {...first, label:"ui.ts", id:"2", started_at_ms:undefined}
  const row = run("live", {steps:[first,second]})
  assert.equal(activeSteps(row)[0].id, "2")
  assert.equal(activeSteps({...row, steps:[first,{...second,started_at_ms:2200}]})[0].id, "1")
  assert.equal(activity(row), "读取 ui.ts · 另有 1 项运行中")
  assert.equal(stepTime({...first,completed_at_ms:3500}), 2900)
  assert.equal(stepTime({...second,completed_at_ms:3100}), 3100)
  assert.equal(stepTime({...second,completed_at_ms:-3}), undefined)
  assert.equal(stepTime({...second,started_at_ms:Infinity}), undefined)
})

test("a completed run uses measured time and never invents zero from rounded timestamps", () => {
  const row = run("closed", {status:"completed", started:100, ended:100})
  assert.equal(elapsed(row,170),"")
  assert.equal(elapsed({...row,ended:98,duration_ms:-2},170),"")
  assert.equal(elapsed({...row,duration_ms:258},170),"<1s")
  assert.equal(elapsed({...row,duration_ms:61301},170),"01:01")
})

const kit = resolve(process.env.NITRA_RUN_KIT || join(homedir(), "Downloads", "Nitra-Run-Kit"))
const source = join(kit, "fixtures.json")
test("Run Kit contracts project real Go actions, routing and concurrent event sequences into cards", {
  skip: !process.env.NITRA_RUN_KIT && !existsSync(source) && "Set NITRA_RUN_KIT to the extracted design kit",
}, t => {
  const dir = mkdtempSync(join(tmpdir(), "nitra-actions-"))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  const path = join(dir, "steps.json")
  // Feed static sample strings to the Go projector. Never invoke a fixture command.
  execFileSync("go", ["test", "./internal/session", "-count=1", "-run", "^TestRunKitCommands$"], {
    env: {...process.env, NITRA_RUN_KIT:kit, NITRA_RUN_COMMAND_STEPS:path},
  })
  const commands: Record<string, Step> = JSON.parse(readFileSync(path, "utf8"))
  const cases = JSON.parse(readFileSync(source,"utf8"))
  for (const {group, name, input, expected} of cases) {
    if (group === "command") {
      const step = commands[name]
      const recent = recentSteps(run("command",{steps:[step]}))
      assert.equal(recent.length, expected.steps, name)
      assert.equal(stepName(recent[0]), expected.title, name)
      for (const token of expected.forbidden) assert.ok(!JSON.stringify([step,stepName(step)]).includes(token),name)
    }
    if (group === "routing") assert.equal(destination(run(name,input)), expected.destination, name)
    if (group === "events" && expected.recent) {
      const steps = input.events.map((event: {id:string;status:string;started?:number}) =>
        ({id:event.id, kind:"command", label:"", status:event.status, started_at_ms:event.started}))
      const row = run(name, {steps, status:input.runStatus})
      assert.deepEqual(recentSteps(row).map(step => step.id), expected.recent, name)
      if (expected.current) assert.equal(activeSteps(row)[0].id, expected.current, name)
    }
  }
})

test("uncertain connection status has no pending action or made-up progress", () => {
  const row = run("offline",{status:"unknown", request_id:"stale", request_kind:"approval"})
  assert.equal(phase(row), "unknown")
  assert.equal(activity(row), "连接中断，状态待确认")
  assert.deepEqual(activeSteps(row), [])
})

test("recent, pending and running each own one row and pins stay within their group",()=>{
  const rows = [
    run("read", {status:"completed",ended:100,visible_until:1900}),
    run("failed",{status:"failed",ended:100}),
    run("verify",{status:"completed",verification:"failed",ended:100,review:"pending"}),
    run("review",{status:"completed",review:"pending"}),
    run("work"),
    run("question",{request_kind:"question"}),
    run("approval",{request_kind:"approval"}),
    run("unread",{status:"completed",ended:99,unread:true,visible_until:86499}),
    run("new",{status:"completed",ended:101,unread:true,visible_until:86501}),
    run("pin",{status:"completed",ended:10,pinned_at:20}),
  ]
  const prefs = {...defaults,pins:[keyOf(rows[9])]}
  const result = batches(ordered(boardRows(rows,500),prefs,500),prefs)
  assert.deepEqual(result.map(group=>group.items.map(row=>row.id)),
    [["approval","question","failed","verify","review"],["work"],["pin","new","unread","read"]])
  assert.equal(nextExpiry(rows,500),1900)
  assert.equal(nextExpiry(rows,1900),86499)
  assert.equal(nextExpiry(rows,86501),Infinity)
  assert.deepEqual(pinTarget(keyOf(rows[9])),{environment:"local",session:"s",id:"pin"})
  for (const invalid of ["[]","not JSON",'["delegation","group"]']) assert.equal(pinTarget(invalid),undefined)
})

test("absolute receipt deadlines expire exactly once without discarding attention or mutating read state",()=>{
  for (const [status,ttl] of [["stopped",600],["completed",1800],["completed",86400]] as const) {
    const row = run("item",{status,ended:100,visible_until:100+ttl,unread:ttl===86400})
    assert.equal(destination(row,99+ttl),"board")
    assert.equal(destination(row,100+ttl),"history")
    assert.equal(destination({...row,pinned_at:200},100+ttl),"board")
    assert.equal(destination({...row,dismissed_at:101},102),"history")
    assert.equal(destination({...row,status:"completed",review:"pending"},100+ttl),"board")
    assert.equal(row.unread,ttl===86400)
  }
  const failed = run("failure",{status:"failed",verification:"failed",read_at:100})
  assert.equal(phase(failed),"failed")
  assert.equal(phase({...failed,ignored:["execution_error"]}),"verification")
  assert.equal(phase({...failed,ignored:["verification_failed"]}),"failed")
  assert.equal(phase({...failed,ignored:["execution_error","verification_failed"]}),"ended")
  const review = run("manual",{status:"completed",verification:"failed",review:"pending",read_at:100})
  assert.equal(phase({...review,ignored:["verification_failed"]}),"review")
  assert.equal(phase({...review,review:"accepted"}),"verification")
})
