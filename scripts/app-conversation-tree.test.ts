import {test} from "node:test"
import assert from "node:assert/strict"
import {conversationTree} from "../frontend/features/conversations/list/tree"
import type {Session} from "../frontend/entities/conversations/catalog"

const directory = (projectID: string, environment = "local") => ({
  key:JSON.stringify([environment,projectID]), cwd:"/repo/" + projectID, environment,
  environmentName:environment, name:projectID, projectID, projectRoot:true,
})
const session = (id: string, primary_project_id?:string, extra:Partial<Session> = {}): Session => ({
  id, name:id, cwd:primary_project_id ? "/repo/" + primary_project_id : "/temp/independent",
  primary_project_id, ...extra,
})
const setup = (overrides:Partial<Parameters<typeof conversationTree>[1]> = {}) => ({
  navigator:{directories:[directory("app"),directory("api")]}, limits:{}, collapsed:[], filtered:false, ...overrides,
})
const listed = (rows:ReturnType<typeof conversationTree>) => rows.flatMap(row => row.kind === "session" ? [row] : [])

test("project previews prioritize active and selected sessions before filling available slots", () => {
  const items = [
    ...["first","second","third","fourth","fifth","hidden"].map(id => session(id,"app")),
    session("running","app",{chat_status:"running"}),session("unread","app",{unread:true}),session("pinned","app",{pinned:true}),session("selected","app"),
  ]
  const rows = conversationTree(items,setup({selected:"selected"}))
  assert.deepEqual(listed(rows).map(row => row.session.id), ["first","second","third","running","selected"])
  assert.equal(rows.find(row => row.kind === "more")?.group.total,10)
  assert.deepEqual(listed(conversationTree(items,setup())).map(row => row.session.id), ["first","second","third","fourth","running"])
  const active = [
    ...items,
    ...["r1","r2","r3","r4"].map(id => session(id,"app",{chat_status:"running"})),
    session("starting","app",{chat_status:"starting"}),
  ]
  assert.deepEqual(listed(conversationTree(active,setup({selected:"selected"}))).map(row => row.session.id), ["running","selected","r1","r2","r3","r4","starting"])
})

test("grouping claims a session only once using its primary project across multiple bindings", () => {
  const items = [session("same","api",{cwd:"/repo/app",project_ids:["app","api"]}),session("outside",undefined)]
  const rows = conversationTree(items,setup())
  assert.deepEqual(listed(rows).map(row => [row.session.id,row.group.collection]), [["same","project"],["outside","independent"]])
})

test("identical project and session identifiers in separate environments remain independent", () => {
  const rows = conversationTree([session("one","app"),session("one","app",{environment_id:"wsl"})], setup({navigator:{directories:[directory("app"),directory("app","wsl")]}}))
  assert.deepEqual(listed(rows).map(row => row.group.environment),["local","wsl"])
  assert.notEqual(listed(rows)[0].key,listed(rows)[1].key)
})

test("older imported sessions appear with their inferred repository and worktree", () => {
  const items = [session("imported",undefined,{cwd:"/worktrees/branch",context:{project:"app",projectID:"app",branch:"feature/ui",kind:"Worktree",cwd:"/worktrees/branch"}})]
  assert.equal(listed(conversationTree(items,setup()))[0]?.group.href,"#/projects/app")
})

test("project groups reveal selected conversations and honor limits, collapse and search", () => {
  const items = ["a","b","c","d","e","f","g"].map(id => session(id,"app"))
  const key = conversationTree(items,setup()).find(row => row.kind === "group" && row.group.collection === "project")!.group.key
  assert.equal(listed(conversationTree(items,setup({collapsed:[key]}))).length,0)
  assert(listed(conversationTree(items,setup({collapsed:[key],reveal:"g",selected:"g"}))).some(row => row.session.id === "g"))
  assert.equal(listed(conversationTree(items,setup({limits:{[key]:6}}))).length,6)
  assert.equal(listed(conversationTree(items,setup({filtered:true}))).length,7)
  const filtered = conversationTree(items,setup({collapsed:[key],filtered:true,selectedSession:session("outside the results","app")}))
  assert.equal(listed(filtered).length,0)
  assert.equal(filtered.find(row => row.kind === "group" && row.group.collection === "project")?.group.containsSelection,true)
})

test("grouping omits empty projects and recent mode uses registered project name", () => {
  const item = session("existing","app",{context:{project:"Application",projectID:"app",cwd:"/repo/app",kind:"Project",branch:"main"}})
  const grouped = conversationTree([item],setup())
  assert(!grouped.some(row => row.kind === "group" && row.group.name === "api"))
  const recent = listed(conversationTree([item],setup({recent:true})))
  assert.equal(recent[0].projectName,"Application")
})

test("unbound conversations are automatically grouped into one collapsible empty project group", () => {
  const items = [
    session("app", "app"),
    session("standalone-1", undefined, {updated_at: 60}),
    session("standalone-2", undefined, {updated_at: 50, unread: true}),
    session("standalone-3", undefined, {updated_at: 40, chat_status: "waiting"}),
    session("standalone-4", undefined, {updated_at: 30, chat_status: "failed"}),
    session("standalone-5", undefined, {updated_at: 20}),
    session("standalone-6", undefined, {updated_at: 10, chat_status: "running"}),
  ]
  const expanded = conversationTree(items, setup())
  const header = expanded.find(row => row.kind === "group" && row.group.collection === "independent")
  assert(header)
  assert.equal(header.group.key, "independent")
  assert.equal(header.group.href, undefined)
  assert.equal(header.group.total, 6)
  assert.equal(header.group.shown, 5)
  assert.deepEqual(listed(expanded).filter(row => row.group.collection === "independent").map(row => row.session.id), ["standalone-1", "standalone-2", "standalone-3", "standalone-4", "standalone-6"])
  assert(expanded.some(row => row.kind === "more" && row.group.key === "independent"))

  const collapsed = conversationTree(items, setup({collapsed: ["independent"], selected: "standalone-5"}))
  const collapsedHeader = collapsed.find(row => row.kind === "group" && row.group.collection === "independent")
  assert(collapsedHeader)
  assert.equal(collapsedHeader.group.collapsed, true)
  assert.equal(collapsedHeader.group.containsSelection, true)
  assert.equal(collapsedHeader.group.running, true)
  assert.equal(collapsedHeader.group.waiting, true)
  assert.equal(collapsedHeader.group.failed, true)
  assert.equal(collapsedHeader.group.unread, true)
  assert.equal(listed(collapsed).some(row => row.group.collection === "independent"), false)

  const revealed = conversationTree(items, setup({collapsed: ["independent"], reveal: "standalone-5", selected: "standalone-5"}))
  assert.equal(listed(revealed).some(row => row.session.id === "standalone-5"), true)
})

test("projects defer defaults to the shared icon and preserve explicit custom icons", () => {
  const directories = [
    {...directory("a"), name:"North Market"},
    {...directory("b"), name:"North Maps", appearance:{icon:"rocket", color:"theme"}},
    {...directory("c"), name:"North Mail"},
  ]
  const options = setup({navigator:{directories}})
  const badges = (items: Session[]) => conversationTree(items,options).filter(row => row.kind === "group" && row.group.collection === "project").map(row => row.group.icon)
  const first = session("one","a")
  const second = session("two","b")
  const third = session("three","c")
  const [firstIcon, secondIcon, thirdIcon] = badges([first, second, third])
  assert.deepEqual(firstIcon, undefined)
  assert.deepEqual(secondIcon, {icon:"rocket", color:"theme"})
  assert.deepEqual(thirdIcon, undefined)
  assert.deepEqual(badges([first]), [firstIcon])
})

test("grouped navigation lists each conversation once and keeps active rows in the preview", () => {
  const now = 1_750_000_000_000
  const nowSec = Math.floor(now / 1000)
  const fresh = Array.from({length: 8}, (_, index) => session(`fresh-${index}`, "app", {updated_at: nowSec - index * 60, context: {project: "Application", projectID: "app", cwd: "/repo/app", kind: "Project", branch: "main"}}))
  const stale = session("stale-idle", "app", {updated_at: nowSec - 25 * 3600})
  const rows = conversationTree([...fresh, stale], setup({}))
  assert.deepEqual(listed(rows).map(row => row.session.id), fresh.slice(0, 5).map(item => item.id))
  assert(rows.some(row => row.kind === "more"))
  const manyRunning = Array.from({length: 7}, (_, index) => session(`run-${index}`, "app", {chat_status: "running", updated_at: nowSec - 48 * 3600 - index}))
  const activeRows = listed(conversationTree([...manyRunning, ...fresh], setup({})))
  assert.deepEqual(activeRows.map(row => row.session.id), manyRunning.map(item => item.id))

  const filtered = conversationTree(fresh, setup({filtered: true}))
  assert.equal(listed(filtered).length, fresh.length)
})

test("grouped navigation omits retired legacy Bot sessions and flattens projects, cloud environments and unbound groups", () => {
  const now = 1_750_000_000_000
  const nowSec = Math.floor(now / 1000)
  const items = [
    session("cloud-apix", undefined, {provider: "codex-cloud", cloud_environment: "apix", updated_at: nowSec - 10}),
    session("cloud-infra", undefined, {provider: "codex-cloud", cloud_environment: "infra", updated_at: nowSec - 20}),
    session("cloud-default", undefined, {provider: "codex-cloud", updated_at: nowSec - 30}),
    session("assistant-1", undefined, {yolu_assistant: true, updated_at: nowSec - 15}),
    session("app-1", "app", {updated_at: nowSec - 40}),
    session("free-1", undefined, {updated_at: nowSec - 50}),
  ]
  const rows = conversationTree(items, setup({}))
  const headers = rows.filter(row => row.kind === "group").map(row => [row.group.collection, row.group.name, row.group.key])
  assert.deepEqual(headers, [
    ["project", "app", JSON.stringify(["local", "project", "app"])],
    ["cloud", "apix", "codex-cloud:apix"],
    ["cloud", "infra", "codex-cloud:infra"],
    ["cloud", "Codex Cloud", "codex-cloud"],
    ["independent", "未绑定项目", "independent"],
  ])
  assert.equal(listed(rows).length, 5)
  assert.equal(rows.some(row => row.kind === "session" && row.session.id === "assistant-1"), false)
})

test("rail omits empty projects and retains scoped worktrees and attention in both list modes", () => {
  const sessions = [
    ...Array.from({length:8},(_,i)=>session(String(i),"app")),
    session("selected","app",{cwd:"/outside/worktree", chat_status:"waiting"}),
    session("remote","app",{environment_id:"remote",chat_status:"failed"}),
    session("solo"),
    session("cloud",undefined,{provider:"codex-cloud",cloud_environment:"infra"}),
  ]
  for (const recent of [false,true]) {
    const projects: import("../frontend/features/conversations/list/tree").RailProject[] = []
    const options = setup({recent,selected:"selected",navigator:{directories:[directory("app"),directory("api"),directory("app","remote")]}})
    const rows = conversationTree(sessions,{...options,projects})
    assert.deepEqual(rows,conversationTree(sessions,options))
    const grouped = conversationTree(sessions, {...options, recent:false})
    assert.deepEqual(projects.map(p => p.group.key), grouped
      .filter(row => row.kind === "group")
      .map(row => row.group.key))
    assert.deepEqual(projects.map(p=>[p.sessions.length,p.focused,p.waiting,!!p.group.failed]),[
      [9,true,1,false],[1,false,0,true],[1,false,0,false],[1,false,0,false],
    ])
  }
})
