import {before, test, type TestContext} from "node:test"
import assert from "node:assert/strict"
import {build} from "esbuild"
import {JSDOM} from "jsdom"
import {canReview,acceptRun} from "../frontend/features/conversations/ui/run-focus"
import {idleChat} from "../frontend/features/conversations/model/messages"
import type {Run} from "../frontend/features/runs/model"

let bundle: string

before(async () => {
  const result = await build({
    stdin: {
      contents: `
        import {createRoot} from "react-dom/client"
        import {flushSync} from "react-dom"
        import {RunActions} from "./frontend/features/runs/actions"
        const root = createRoot(document.querySelector("main"))
        export const render = props => flushSync(() => root.render(<RunActions {...props} />))
        export const dispose = () => root.unmount()
      `,
      resolveDir: process.cwd(), loader: "tsx",
    },
    bundle: true, jsx: "automatic", write: false, outfile: "actions-test.js",
    format: "iife", globalName: "runTest", define: {"process.env.NODE_ENV": '"production"'},
  })
  bundle = result.outputFiles.find(file => file.path.endsWith(".js"))!.text
})

async function until(check: () => unknown) {
  for (let i = 0; i < 100 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(check())
}

const base: Run = {
  environment: "wsl:test", session: "one/two", id: "run-a", kind: "agent", provider: "codex",
  started: 10, status: "waiting", cwd: "/tmp/test", failures: 0, commands: 0, title: "Task",
}

function fixture(t: TestContext) {
  const dom = new JSDOM('<meta name="csrf-token" content="test"><main></main>', {
    runScripts: "outside-only", url: "http://localhost/", pretendToBeVisual: true,
  })
  const w = dom.window
  const calls: {path: string; body: unknown; reply: (data: unknown, status?: number) => void}[] = []
  const state = {closed: 0, refreshed: 0, selected: ""}
  Object.assign(w, {Headers, TextEncoder, AbortSignal, fetch: (path: string, init: RequestInit) => {
    assert.equal(init.method, "POST")
    const headers = new Headers(init.headers)
    assert.equal(headers.get("x-environment-id"), base.environment)
    assert.equal(headers.get("x-csrf-token"), "test")
    return new Promise(resolve => calls.push({
      path, body: JSON.parse(String(init.body)), reply(data, status = 200) {
        resolve({ok: status < 400, status, json: async () => data})
      },
    }))
  }})
  const app = w.eval(bundle + "\nrunTest")
  t.after(() => {app.dispose(); w.close()})
  const doc = w.document
  return {
    calls, state, doc,
    render(row: Partial<Run>, panel = "handle") {
      const controls = {
        refresh: () => state.refreshed++,
        select: (_row: Run, action: string) => {state.selected = action},
      }
      app.render({row: {...base, ...row}, controls, close: () => state.closed++, panel})
    },
    button(text: string) {
      const result = Array.from(doc.querySelectorAll("button")).find(b => b.textContent === text)
      assert.ok(result, text)
      return result
    },
  }
}

test("missing question previews can still open the original conversation without posting", async t => {
  const h = fixture(t)
  h.render({request_kind:"question",request_id:"outside-preview",turn_id:"turn"})
  h.button("打开原对话").click()
  assert.equal(h.state.selected,"conversation")
  assert.equal(h.calls.length,0)
})

test("run approvals use only offered choices and ignore late receipts after a request replacement", async t => {
  const h = fixture(t)
  const approval = {kind: "acp_permission", id: "permission-a", title: "Review access", details: "/one",
    can_accept: false, choices: [{id: "opaque-yes", label: "Read /one", accepts: true}]}
  h.render({request_kind: "approval", request_id: approval.id, approvals: [approval]})
  assert.equal(h.doc.querySelectorAll("button").length, 1)
  h.button("Read /one").click()
  await until(() => h.doc.querySelector("strong") && h.doc.body.textContent.includes("确认选择"))
  assert.equal(h.calls.length, 0)
  const confirm = h.button("确认")
  confirm.click()
  confirm.click()
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].path, "/api/sessions/one%2Ftwo/chat/approval")
  assert.deepEqual(h.calls[0].body, {
    run_id: "run-a", approval_id: "permission-a", decision: "opaque-yes", answers: {},
  })
  h.render({request_kind: "approval", request_id: "permission-b", approvals: [{...approval, id: "permission-b"}]})
  h.button("Read /one").click()
  await until(() => h.doc.body.textContent.includes("确认选择"))
  h.button("确认").click()
  assert.equal(h.calls.length, 1)
  h.calls[0].reply({id: "run-a", approvals: []})
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.state.closed, 0)
  assert.ok(!h.button("确认").disabled)
  h.render({request_kind: "approval", request_id: "permission-c", approvals: [approval]})
  assert.equal(h.doc.querySelectorAll("button").length, 0)
})

test("tool forms preserve value types and opening a tool URL does not grant approval", async t => {
  const h = fixture(t)
  const approval = {
    id: "form", title: "Test", details: "", kind: "elicitation", can_accept: true,
    choices: [{id: "accept", label: "OK", accepts: true}],
    elicitation: {mode: "form", server_name: "Tool", fields: [
      {name: "count", title: "Count", type: "integer", required: true},
      {name: "enabled", title: "Enabled", type: "boolean", required: true},
    ]},
  }
  h.render({request_id: approval.id, approvals: [approval]})
  h.button("OK").click()
  assert.equal(h.calls.length, 0)
  h.doc.querySelector("input")!.value = "5"
  h.doc.querySelector("select")!.value = "false"
  h.button("OK").click()
  assert.deepEqual(h.calls[0].body, {
    run_id: "run-a", approval_id: "form", decision: "accept", answers: {}, content: {count: 5, enabled: false},
  })
  h.calls[0].reply({id: "run-a", approvals: []})
  await until(() => h.state.closed === 1)
  h.render({request_id: "link", approvals: [{
    ...approval, id: "link", elicitation: {mode: "url", server_name: "Tool", url: "https://example.invalid"},
  }]})
  h.doc.querySelector("a")!.click()
  assert.equal(h.calls[1].path, "/api/sessions/one%2Ftwo/chat/approval/open")
  assert.deepEqual(h.calls[1].body, {run_id: "run-a", approval_id: "link"})
  h.calls[1].reply({message: "Opened"})
  await until(() => !h.doc.querySelector("button")!.disabled)
  assert.equal(h.calls.length, 2)
  assert.equal(h.state.closed, 1)
})

test("blocking answers preserve all fields after failure and survive snapshot changes", async t => {
  const h = fixture(t)
  const questions = [
    {id: "first", header: "", question: "Which?", options: [{label: "One", description: "Option 1"}], isOther: false},
    {id: "second", header: "", question: "Why?", isSecret: true},
  ]
  const approval = {kind: "questions", id: "ask", title: "Your answer", details: "", can_accept: true, questions}
  const row = {request_id: approval.id, approvals: [approval]}
  h.render(row)
  assert.equal(h.doc.querySelectorAll("input[type=radio]").length, 1)
  h.button("提交回答").click()
  assert.equal(h.calls.length, 0)
  h.doc.querySelector<HTMLInputElement>("input[type=radio]")!.click()
  const secret = h.doc.querySelector<HTMLInputElement>("input[type=password]")!
  secret.value = "test-only"
  h.render({...row, revision: 3})
  h.button("提交回答").click()
  assert.deepEqual(h.calls[0].body, {
    run_id: "run-a", approval_id: "ask", decision: "accept", answers: {first: ["One"], second: ["test-only"]},
  })
  h.calls[0].reply({error: "Not delivered"}, 503)
  await until(() => h.doc.querySelector("[role=alert]")?.textContent === "Not delivered")
  assert.equal(h.state.closed, 0)
  assert.equal(secret.value, "test-only")
  h.button("提交回答").click()
  h.calls[1].reply({id: "run-a", approvals: []})
  await until(() => h.state.closed === 1)
})

test("an async custom answer binds the exact turn, skips superseded prompts and respects uncertain delivery", async t => {
  const h = fixture(t)
  const entry = {
    id: "latest", kind: "assistant", delivery: "async", turn_id: "turn-a",
    questions: [{id: "q", header: "", question: "What?", isOther: true, options: [{label: "A", description: ""}]}],
  }
  const row = {request_id: entry.id, turn_id: entry.turn_id, status: "completed", request_kind: "question" as const}
  h.render({...row, entries: [{...entry, turn_id: "other"}]})
  assert.equal(h.doc.querySelectorAll("button").length, 0)
  h.render({...row, entries: [entry, {kind: "user", id: "next", turn_id: "turn-b"}]})
  assert.equal(h.doc.querySelectorAll("button").length, 0)
  h.render({...row, entries: [{...entry, question_status: "pending"}]})
  assert.ok(h.button("提交回答").disabled)
  h.render({...row, entries: [{...entry, id: "earlier"}, entry]})
  h.doc.querySelector<HTMLInputElement>('input[type=radio][value=""]')!.click()
  await until(() => !h.doc.querySelector("textarea")?.disabled)
  h.doc.querySelector("textarea")!.value = "Different"
  h.button("提交回答").click()
  assert.equal(h.calls[0].path, "/api/sessions/one%2Ftwo/chat/question")
  assert.deepEqual(h.calls[0].body, {
    run_id: "run-a", turn_id: "turn-a", item_id: "latest", decision: "accept", answers: {q: ["Different"]},
  })
  h.calls[0].reply({id: "run-b", status: "running"})
  await until(() => h.state.closed === 1)
})

test("stop, retry and review require explicit action and matching receipts", async t => {
  const h = fixture(t)
  h.render({can_stop: true}, "stop")
  assert.equal(h.calls.length, 0)
  h.button("确认停止").click()
  assert.equal(h.calls[0].path, "/api/sessions/one%2Ftwo/chat/stop")
  assert.deepEqual(h.calls[0].body, {run_id: "run-a"})
  h.calls[0].reply({id: "wrong", status: "stopping"})
  await until(() => h.doc.querySelector("[role=alert]"))
  assert.equal(h.state.closed, 0)
  const failure = {can_retry: true, status: "failed", error: "Test error"}
  h.render(failure)
  h.button("重试").click()
  assert.equal(h.state.selected, "retry")
  h.render(failure, "retry")
  assert.equal(h.calls.length, 1)
  h.button("确认重试").click()
  assert.equal(h.calls[1].path, "/api/sessions/one%2Ftwo/chat/retry")
  assert.deepEqual(h.calls[1].body, {run_id: "run-a"})
  h.calls[1].reply({id: "new", status: "starting"}, 202)
  await until(() => h.state.closed === 1)
  const state = {session:{id:base.session,name:"Session",cwd:base.cwd},chat:{...idleChat(),id:base.id,turn_id:"native-turn"},submitting:false}
  const row = {...base,review:"pending" as const,status:"completed",turn_id:"native-turn",files:[{path:"main.go",additions:1,deletions:0}]}
  assert.equal(canReview({...row, files:[]},state), true)
  for (const blocked of [{review:undefined},{historical:true},{read_only:true},{request_id:"new"},{status:"failed"},{superseded:true},{turn_id:"another"},{kind:"process"}]) {
    assert.equal(canReview({...row,...blocked},state),false)
  }
  assert.equal(canReview(row,state),true)
  const posts: unknown[] = []
  const request = async <T>(path:string, options?: RequestInit) => {
    posts.push({path,body:JSON.parse(String(options?.body))})
    return {review:"accepted"} as T
  }
  await acceptRun(row,request)
  assert.deepEqual(posts,[{path:"/api/runs/review",body:{session:"one/two",id:"run-a",kind:"agent",turn_id:"native-turn"}}])
  await assert.rejects(acceptRun(row,async <T>() => ({review:"pending"} as T)), /未收到操作回执/)
})

test("redacted permissions retain denial and disable grants and network amendments", async t => {
  const h=fixture(t)
  h.render({request_id:"secret",approvals:[{
    id:"secret",kind:"decision",title:"Test",details:"Authorization: Bearer DEMO_SECRET",redacted:true,can_accept:false,
    choices:[{id:"accept",label:"Grant",accepts:true},{id:"decline",label:"Deny",accepts:false},{id:"amendment-0",label:"Rule",accepts:false}],
  }]})
  assert.ok(h.button("Grant").disabled)
  assert.ok(h.button("Rule").disabled)
  assert.doesNotMatch(h.doc.body.textContent || "",/DEMO_SECRET/)
  h.button("Deny").click()
  assert.equal(h.calls.length,1)
  h.calls[0].reply({error:"old request"},409)
  await until(() => h.doc.body.textContent?.includes("已过期"))
  assert.equal(h.state.refreshed,1)
  assert.equal(h.calls.length,1)
})
