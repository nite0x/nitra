import assert from "node:assert/strict"
import { test } from "node:test"
import { historyRows, reviewFiles } from "../frontend/features/runs/detail-model"
import { keyOf, type Entry, type Run } from "../frontend/features/runs/model"

const base: Run = {
  id: "run", session: "session", kind: "agent", environment: "local", project: "web",
  title: "Fix navigation", status: "completed", started: 50, ended: 150, cwd: "/test", commands: 0, failures: 0,
}

test("history keeps separate turns and environments, skips active requests and sorts by completion", () => {
  const rows: Run[] = [
    {...base, id: "first", branch: "fix/nav", historical: true, review: "accepted"},
    {...base, id: "second", ended: 180, status: "interrupted"},
    {...base, id: "first", environment: "wsl", environment_name: "Debian", ended: 160, status: "failed", historical: true},
    {...base, id: "other", status: "running"},
    {...base, id: "question", request_kind: "question"},
    {...base, id: "failed", status: "failed"},
    {...base, id: "review", review: "pending"},
  ]
  assert.deepEqual(historyRows(rows, "").map(keyOf), [rows[1], rows[2], rows[0]].map(keyOf))
  assert.deepEqual(historyRows(rows, "Fix/nAV"), [rows[0]])
  assert.deepEqual(historyRows(rows, " debian "), [rows[2]])
  assert.deepEqual(historyRows(rows, " web ").length, 3)
  assert.deepEqual(historyRows(rows, "unknown project"), [])
})

test("review groups captured patches by path, keeps server totals, ignores failed attempts and never invents truncated content", () => {
  const files = [{path:"src/a", additions:12, deletions:2}, {path:"src/b", additions:20, deletions:10}]
  const edit: Entry = {id:"one", turn_id:"a", kind:"change", status:"completed", file_changes:files,
    text:"src/a\n@@ -10,1 +10,1 @@\n-old\n+new"}
  const entries = [
    edit,
    {...edit,id:"two",text:"src/a\n@@ -12,1 +12,1 @@\n-more\n+done"},
    {...edit,id:"three",text:"src/b\n+failed",status:"failed"},
    {...edit,id:"four",text:"src/b\n+pending",status:"inProgress"},
    {...edit,id:"five",text:"src/b\n+unrelated",kind:"assistant"},
  ]
  assert.deepEqual(reviewFiles({...base, files, entries}), [
    {...files[0],line:10,patches:["@@ -10,1 +10,1 @@\n-old\n+new","@@ -12,1 +12,1 @@\n-more\n+done"]},
    {...files[1],line:1,patches:[]},
  ])
  assert.deepEqual(reviewFiles({...base, files})[0].patches, [])
  assert.deepEqual(reviewFiles({...base, entries}), [])
})

test("drawer binds service controls to a local terminal, confirms once and discards a stale response", async t => {
  const { build } = await import("esbuild")
  const { JSDOM } = await import("jsdom")
  const result = await build({
    stdin: {
      contents: `
        import {createRoot} from "react-dom/client"
        import {flushSync} from "react-dom"
        import {Inspector} from "./frontend/features/runs/detail"
        const root = createRoot(document.querySelector("main"))
        export const render = props => flushSync(() => root.render(<Inspector {...props} />))
        export const dispose = () => root.unmount()
      `,
      resolveDir: process.cwd(), loader: "tsx",
    },
    bundle: true, jsx: "automatic", write: false, outfile: "run-detail.js",
    format: "iife", globalName: "detailTest", define: {"process.env.NODE_ENV": '"production"'},
  })
  const {window} = new JSDOM('<meta name="csrf-token" content="secret"><main></main>', {
    runScripts: "outside-only", url: "http://localhost/", pretendToBeVisual: true,
  })
  const calls: ((id: string) => void)[] = []
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal() { this.open = true },
    close() { this.open = false },
  })
  Object.assign(window, {Headers, fetch: (path: string, options: RequestInit) => {
    assert.equal(path, "/api/terminals/term%2F1/stop")
    assert.equal(options.method, "POST")
    const headers = new Headers(options.headers)
    assert.equal(headers.get("X-CSRF-Token"), "secret")
    assert.equal(headers.get("X-Environment-ID"), "local")
    return new Promise(resolve => calls.push(id => resolve({ok:true, json:async () => ({id, state:"exited"})})))
  }})
  const app = window.eval(result.outputFiles.find(f=>f.path.endsWith(".js"))!.text + "\ndetailTest")
  t.after(() => { app.dispose(); window.close() })
  const row: Run = {...base, kind:"terminal", status:"running", id:"term/1", ports:[4444]}
  let refreshed = 0
  const render = (value: Run, panel = "services", props: object = {}) => app.render({
    row: panel === "services" ? undefined : value,
    rows: [value], panel, close: () => {}, controls: {refresh: () => refreshed++}, ...props,
  })
  const button = (label: string) => [...window.document.querySelectorAll("button")].find(b => b.textContent?.trim() === label)
  const settle = () => new Promise(resolve=>setTimeout(resolve,20))
  render({...row,environment:"remote"})
  assert.equal(button("停止终端"), undefined)
  assert.equal(button("localhost:4444"), undefined)
  render({...row,cloud_environment:"test"})
  assert.equal(button("停止终端"), undefined)
  assert.equal(button("localhost:4444"), undefined)
  render({...row,read_only:true})
  assert.equal(button("停止终端"), undefined)
  render(row)
  assert.ok(button("localhost:4444"))
  button("停止终端")!.click()
  assert.equal(calls.length,0)
  await settle()
  button("确认停止")!.click()
  button("确认停止")?.click()
  assert.equal(calls.length,1)
  render({...row,id:"term/2"})
  calls[0]("term/1")
  await settle()
  assert.equal(refreshed,0)
  assert.equal(button("确认停止"), undefined)
  render({...base,review:"pending"}, "review",{loading:true})
  assert.equal(button("验收并归档"), undefined)
  render({...base,review:"pending"}, "review",{error:"Unavailable"})
  assert.equal(window.document.querySelector("[role=alert] span")?.textContent,"Unavailable")
  assert.equal(button("验收并归档"), undefined)
  render({...base,review:"pending"}, "review")
  // Without a matching reader turn, the drawer must offer navigation only.
  assert.equal(button("验收并归档"), undefined)
  assert.equal(button("确认通过"), undefined)
  assert.ok(button("打开对话"))
})
