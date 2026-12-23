import assert from "node:assert/strict"
import {createRequire} from "node:module"
import {test} from "node:test"
import {build} from "esbuild"

const {JSDOM, VirtualConsole} = createRequire(import.meta.url)("jsdom")
const output = build({
  stdin: {
    contents: `import {createRoot} from 'react-dom/client'; import {flushSync} from 'react-dom';
      import {TaskDetail} from './frontend/features/tasks/ui/detail';
      import {TasksPage} from './frontend/features/tasks/ui/page';
      import {PlanView} from './frontend/features/tasks/ui/plan';
      import {ResultsView} from './frontend/features/tasks/ui/results';
      window.root = createRoot(document.getElementById('pane'));
      window.mount = view => {const context = {request: window.request, environment: 'local', surface: window.surface || 'main', route:window.route || (view === 'list' ? '/tasks' : '/tasks/t'), active:true, projects:window.projects || [], navigate() {}, openConversation(...args) {window.openedConversations?.push(args)}, openTaskWorkspace(...args) {window.openedWorkspaces?.push(args)}, dockInSidePanel(...args) {window.dockedPanels?.push(args)}, openInMainPage(...args) {window.openedMainPages?.push(args)}};
      const props = {context, data:window.data, busy:false, mutate:window.mutate, refresh() {}};
      flushSync(() => window.root.render(view === 'list' ? <TasksPage context={context} /> : view === 'plan' ? <PlanView {...props} /> : view === 'results' ? <ResultsView {...props} /> : <TaskDetail id="t" context={context} />));};`,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  bundle: true,
  write: false,
  format: "iife",
  jsx: "automatic",
  define: {"process.env.NODE_ENV": '"production"'},
})
const settle = () => new Promise((resolve) => setTimeout(resolve, 25))
function taskContext(status = "pending") {
  return {
    task: {
      id: "t",
      title: "Fixture task",
      objective: "Verify the flow",
      acceptance_criteria: ["Tests pass", "Tests pass"],
      status,
      stage: "planning",
      archived: false,
      revision: 1,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    },
    issues: [],
    requirements: [],
    subtasks: [],
    dependencies: [],
    projects: [],
    worktrees: [],
    conversations: [],
    runs: [],
    artifacts: [],
    memory_refs: [],
    acceptance: [],
    events: [],
    deliveries: [],
  }
}
async function fixture(view: string, data: Record<string, unknown> = taskContext()) {
  const dom = new JSDOM('<div id="pane"></div>', {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
    url: "http://localhost/",
  })
  const w = dom.window
  let sequence = 0
  Object.defineProperty(w.crypto, "randomUUID", {value: () => `fixture-${++sequence}`})
  const requests: {path: string; options: RequestInit & {environment?: string}}[] = []
  const mutations: {suffix: string; body: Record<string, unknown>; method: string}[] = []
  w.data = data
  w.request = async (path: string, options: RequestInit & {environment?: string} = {}) => {
    requests.push({path, options})
    if (path.endsWith("/context")) return w.data
    if (path === "/api/tasks" && options.method === "POST") {
      if (w.failCreate) throw new Error("Fixture create failed")
      return {...w.data.task, id: "created-task"}
    }
    if (path.endsWith("/delivery/capabilities"))
      return {
        issues: [
          {issue_id: "read-only", capabilities: []},
          {issue_id: "writable", capabilities: ["comment.create", "issue.transition"]},
        ],
      }
    if (path.endsWith("/delivery/preview"))
      return {
        hash: "reviewed-preview",
        deliveries: [{issue_id: "writable", comment: "Verified task delivery"}],
      }
    if (path.endsWith("/runs/uncertain-run/resolve")) return {ok: true}
    throw new Error(`Unexpected fixture request: ${path}`)
  }
  w.mutate = async (suffix: string, body: Record<string, unknown>, method = "POST") => {
    mutations.push({suffix, body, method})
    return {}
  }
  w.eval((await output).outputFiles[0].text)
  w.mount(view)
  await settle()
  return {
    w,
    requests,
    mutations,
    close: () => {
      w.root.unmount()
      w.close()
    },
  }
}
function change(
  w: Window & typeof globalThis,
  control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
) {
  const prototype =
    control.tagName === "SELECT"
      ? w.HTMLSelectElement.prototype
      : control.tagName === "TEXTAREA"
        ? w.HTMLTextAreaElement.prototype
        : w.HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(control, value)
  control.dispatchEvent(new w.Event(control.tagName === "SELECT" ? "change" : "input", {bubbles: true}))
}

test("reviewed plans use the plan contract and supported assignment permissions", async () => {
  const {w, mutations, close} = await fixture("plan")
  try {
    change(w, w.document.querySelector("#taskPlanText"), "Review the implementation")
    await settle()
    w.document
      .querySelector("#taskPlanText")
      .closest("form")
      .dispatchEvent(new w.Event("submit", {bubbles: true, cancelable: true}))
    await settle()
    assert.equal(mutations[0].suffix, "/plan")
    assert.equal(mutations[0].method, "PUT")
    assert.equal(mutations[0].body.confirmed, false)
    assert.deepEqual(
      [...w.document.querySelectorAll("#taskAgentPermission option")].map((option) => option.value),
      ["ask", "auto", "full"],
    )
    change(w, w.document.querySelector("#taskAgentProvider"), "agy")
    await settle()
    assert.deepEqual(
      [...w.document.querySelectorAll("#taskAgentPermission option")].map((option) => option.value),
      ["ask", "full"],
    )
  } finally {
    close()
  }
})

test("saved draft subtasks survive leaving the plan and can be confirmed after reopening", async () => {
  const subtasks = [
    {
      title: "Implement adapter",
      objective: "Add the provider",
      acceptance_criteria: ["Contract passes"],
      depends_on: [],
    },
  ]
  const data = {
    ...taskContext(),
    plan: {id: "draft", version: 1, text: "Saved plan", confirmed: false, subtasks},
  }
  const {w, mutations, close} = await fixture("plan", data)
  try {
    assert.deepEqual(JSON.parse(w.document.querySelector("#taskPlanSubtasks").value), subtasks)
    w.mount("results")
    await settle()
    w.mount("plan")
    await settle()
    const editor = w.document.querySelector("#taskPlanSubtasks")
    assert.deepEqual(JSON.parse(editor.value), subtasks)
    const form = editor.closest("form")
    form.querySelector('input[type="checkbox"]').click()
    await settle()
    form.dispatchEvent(new w.Event("submit", {bubbles: true, cancelable: true}))
    await settle()
    assert.equal(mutations[0].body.confirmed, true)
    assert.deepEqual(JSON.parse(JSON.stringify(mutations[0].body.subtasks)), subtasks)
  } finally {
    close()
  }
})

test("artifact input records a change reference without claiming verification", async () => {
  const {w, mutations, close} = await fixture("results")
  try {
    change(w, w.document.querySelector("#taskArtifactKind"), "change")
    change(w, w.document.querySelector("#taskArtifactTitle"), "Implementation diff")
    await settle()
    w.document
      .querySelector("#taskArtifactTitle")
      .closest("form")
      .dispatchEvent(new w.Event("submit", {bubbles: true, cancelable: true}))
    await settle()
    assert.equal(mutations[0].suffix, "/artifacts")
    assert.equal(mutations[0].body.kind, "change")
    assert.equal(mutations[0].body.verified, false)
  } finally {
    close()
  }
})

test("uncertain runs block dispatch and require inspection before resolution", async () => {
  const data = {
    ...taskContext("waiting"),
    runs: [
      {
        id: "uncertain-run",
        task_id: "t",
        purpose: "execute",
        provider: "codex",
        conversation_id: "",
        status: "uncertain",
        started_at: "2026-12-01T00:00:00Z",
      },
    ],
  }
  const {w, requests, close} = await fixture("detail", data)
  try {
    const buttons = [...w.document.querySelectorAll("button")]
    assert.equal(buttons.find((button) => /启动执行|重试执行/.test(button.textContent)).disabled, true)
    assert.equal(buttons.find((button) => button.textContent.includes("确认验收")).disabled, true)
    const resolve = buttons.find((button) => button.textContent.includes("解除执行状态待确认"))
    assert.equal(resolve.disabled, true)
    const inspect = [...w.document.querySelectorAll("label")].find((label) =>
      label.textContent.includes("我已检查原生 Agent"),
    )
    inspect.querySelector("input").click()
    await settle()
    assert.equal(resolve.disabled, false)
    resolve.click()
    await settle()
    const request = requests.find((request) => request.path.endsWith("/runs/uncertain-run/resolve"))
    assert(request)
    assert.equal(request.options.method, "POST")
    assert.deepEqual(JSON.parse(String(request.options.body)), {confirmed: true})
  } finally {
    close()
  }
})

test("delivery honors source capabilities and needs preview plus explicit confirmation", async () => {
  const data = {
    ...taskContext("completed"),
    issues: [
      {issue_id: "read-only", identifier: "READ-1", title: "Read source", status: "open", url: ""},
      {issue_id: "writable", identifier: "WRITE-1", title: "Write source", status: "open", url: ""},
    ],
  }
  const {w, requests, mutations, close} = await fixture("results", data)
  try {
    const targets = [...w.document.querySelectorAll(".task-delivery-issues input")]
    assert.equal(targets[0].disabled, true)
    assert.equal(targets[1].disabled, false)
    assert.equal(w.document.querySelector("#taskDeliveryStatus"), null)
    targets[1].click()
    await settle()
    assert(w.document.querySelector("#taskDeliveryStatus"))
    change(w, w.document.querySelector("#taskDeliverySummary"), "The acceptance criteria have been checked")
    await settle()
    const form = w.document.querySelector("#taskDeliverySummary").closest("form")
    form.dispatchEvent(new w.Event("submit", {bubbles: true, cancelable: true}))
    await settle()
    assert(requests.some((request) => request.path.endsWith("/delivery/preview")))
    assert.equal(mutations.length, 0)
    const submit = form.querySelector('button[type="submit"]')
    assert.equal(submit.disabled, true)
    form.querySelector(".task-delivery-preview input").click()
    await settle()
    assert.equal(submit.disabled, false)
    form.dispatchEvent(new w.Event("submit", {bubbles: true, cancelable: true}))
    await settle()
    assert.equal(mutations[0].suffix, "/delivery")
    assert.equal(mutations[0].body.confirmed, true)
    assert.equal(mutations[0].body.preview_hash, "reviewed-preview")
    assert.deepEqual(Array.from(mutations[0].body.issue_ids as string[]), ["writable"])
    assert(mutations[0].body.request_id)
  } finally {
    close()
  }
})

test("internal task tabs retain unsaved plan and assignment edits without publishing a plan", async () => {
  const {w, requests, mutations, close} = await fixture("detail")
  try {
    w.document.querySelector("#task-view-plan").click()
    await settle()
    const text = w.document.querySelector("#taskPlanText")
    const subtasks = w.document.querySelector("#taskPlanSubtasks")
    const draft = "Unpublished investigation plan"
    const subtaskDraft = '[{"title":"Review","objective":"Inspect the adapter","acceptance_criteria":[]}]'
    change(w, text, draft)
    change(w, subtasks, subtaskDraft)
    change(w, w.document.querySelector("#taskAgentModel"), "draft-model-choice")
    await settle()
    for (const tab of ["overview", "context", "plan"]) {
      w.document.querySelector(`#task-view-${tab}`).click()
      await settle()
      assert.equal(w.document.querySelector(`#task-panel-${tab}`).hidden, false)
    }
    assert.equal(w.document.querySelector("#taskPlanText"), text)
    assert.equal(text.value, draft)
    assert.equal(subtasks.value, subtaskDraft)
    assert.equal(w.document.querySelector("#taskAgentModel").value, "draft-model-choice")
    assert.equal(mutations.length, 0)
    assert.equal(
      requests.some((request) => request.options.method === "PUT" || request.options.method === "POST"),
      false,
    )
  } finally {
    close()
  }
})

test("retained task creation honors new create scopes and keeps each form draft and request identity", async () => {
  const {w, requests, close} = await fixture("list")
  const activeForm = () =>
    w.document.querySelector(".task-resource-page > div:not([hidden]) > form.task-editor")
  try {
    assert.equal(activeForm(), null)
    w.projects = [
      {id: "project-a", name: "Project A", path: "/a", worktrees: []},
      {id: "project-b", name: "Project B", path: "/b", worktrees: []},
    ]
    const routeA = "/tasks/new?project=project-a&conversation=conversation-a"
    const routeB = "/tasks/new?project=project-b&conversation=conversation-b"
    w.route = routeA
    w.mount("list")
    await settle()
    const first = activeForm()
    assert(first)
    assert.equal(first.querySelector("select").value, "project-a")
    change(w, first.querySelector('input[id$="Title"]'), "First retained draft")
    change(w, first.querySelector('textarea[id$="Objective"]'), "First task objective")
    await settle()
    w.failCreate = true
    first.dispatchEvent(new w.Event("submit", {bubbles: true, cancelable: true}))
    await settle()
    assert(first.querySelector('[role="alert"]').textContent.includes("Fixture create failed"))
    const firstAttempt = requests.find(
      (request) => request.path === "/api/tasks" && request.options.method === "POST",
    )
    assert(firstAttempt)
    const firstRequestID = JSON.parse(String(firstAttempt.options.body)).request_id

    w.route = routeB
    w.mount("list")
    await settle()
    const second = activeForm()
    assert(second)
    assert.notEqual(second, first)
    assert.equal(first.parentElement.hidden, true)
    assert.equal(second.querySelector("select").value, "project-b")
    change(w, second.querySelector('input[id$="Title"]'), "Second retained draft")
    change(w, second.querySelector('textarea[id$="Objective"]'), "Second task objective")
    await settle()
    const ids = [...w.document.querySelectorAll("[id]")].map((element) => element.id)
    assert.equal(new Set(ids).size, ids.length, "retained forms keep unique control and help IDs")
    for (const label of w.document.querySelectorAll("label[for]"))
      assert(w.document.getElementById(label.htmlFor))

    w.route = routeA
    w.mount("list")
    await settle()
    assert.equal(activeForm(), first)
    assert.equal(first.querySelector('input[id$="Title"]').value, "First retained draft")
    assert.equal(first.querySelector('textarea[id$="Objective"]').value, "First task objective")
    w.failCreate = false
    first.dispatchEvent(new w.Event("submit", {bubbles: true, cancelable: true}))
    await settle()
    const attempts = requests
      .filter((request) => request.path === "/api/tasks" && request.options.method === "POST")
      .map((request) => JSON.parse(String(request.options.body)))
    assert.equal(attempts[1].request_id, firstRequestID)
    assert.equal(attempts[1].conversation_id, "conversation-a")
    assert.deepEqual(attempts[1].project_ids, ["project-a"])

    w.route = routeB
    w.mount("list")
    await settle()
    assert.equal(activeForm(), second)
    assert.equal(second.querySelector('input[id$="Title"]').value, "Second retained draft")
    second.dispatchEvent(new w.Event("submit", {bubbles: true, cancelable: true}))
    await settle()
    const last = requests
      .filter((request) => request.path === "/api/tasks" && request.options.method === "POST")
      .at(-1)
    assert(last)
    const secondBody = JSON.parse(String(last.options.body))
    assert.equal(secondBody.conversation_id, "conversation-b")
    assert.deepEqual(secondBody.project_ids, ["project-b"])
    assert.notEqual(secondBody.request_id, firstRequestID)
  } finally {
    close()
  }
})

test("task console surfaces active conversations first and supports parallel workspace launch and dual-mode switching", async () => {
  const data = {
    ...taskContext("running"),
    conversations: [
      {conversation_id: "conv-old", name: "Earlier investigation", provider: "codex"},
      {conversation_id: "conv-run-1", name: "Backend refactor", provider: "codex"},
      {conversation_id: "conv-run-2", name: "Frontend integration", provider: "agy"},
    ],
    runs: [
      {
        id: "r1",
        task_id: "t",
        request_id: "req1",
        conversation_id: "conv-old",
        provider: "codex",
        status: "succeeded",
        purpose: "plan",
        started_at: "2026-12-01T00:00:00Z",
      },
      {
        id: "r2",
        task_id: "t",
        request_id: "req2",
        conversation_id: "conv-run-1",
        provider: "codex",
        status: "running",
        purpose: "execute",
        started_at: "2026-12-01T01:00:00Z",
      },
      {
        id: "r3",
        task_id: "t",
        request_id: "req3",
        conversation_id: "conv-run-2",
        provider: "agy",
        status: "starting",
        purpose: "execute",
        started_at: "2026-12-01T02:00:00Z",
      },
    ],
  }
  const {w, close} = await fixture("detail", data)
  try {
    w.openedConversations = []
    w.openedWorkspaces = []
    w.dockedPanels = []
    w.openedMainPages = []
    w.surface = "main"
    w.mount("detail")
    await settle()

    const titles = [...w.document.querySelectorAll(".task-conversation-title span")].map(
      (node) => node.textContent,
    )
    assert.deepEqual(titles, ["Frontend integration", "Backend refactor", "Earlier investigation"])

    const parallelBtn = [...w.document.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("并行查看 (2)"),
    )
    assert(parallelBtn, "parallel launch button targets the active conversations")
    parallelBtn.click()
    assert.deepEqual(JSON.parse(JSON.stringify(w.openedWorkspaces)), [
      [{id: "t", title: "Fixture task"}, ["conv-run-2", "conv-run-1"]],
    ])

    const openBtn = [...w.document.querySelectorAll(".task-conversation-card button")].find(
      (button) => button.textContent === "打开",
    )
    assert(openBtn)
    openBtn.click()
    assert.deepEqual(JSON.parse(JSON.stringify(w.openedConversations[0])), [
      "conv-run-2",
      {dockTask: {id: "t", title: "Fixture task"}},
    ])

    const dockBtn = [...w.document.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("右侧伴随查看"),
    )
    assert(dockBtn)
    dockBtn.click()
    assert.deepEqual(JSON.parse(JSON.stringify(w.dockedPanels)), [["/tasks/t", "Fixture task"]])

    w.surface = "side"
    w.mount("detail")
    await settle()
    const fullBtn = [...w.document.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("全屏打开"),
    )
    assert(fullBtn)
    fullBtn.click()
    assert.deepEqual(JSON.parse(JSON.stringify(w.openedMainPages)), [["/tasks/t", "Fixture task"]])
  } finally {
    close()
  }
})
