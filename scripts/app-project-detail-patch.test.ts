import assert from "node:assert/strict"
import {test} from "node:test"
import {createElement} from "react"
import {renderToStaticMarkup} from "react-dom/server"
import {JSDOM} from "jsdom"
import {ProjectDetail, type ProjectDetailView} from "../frontend/features/projects/ui/detail"
import {patchProjectDetail} from "../frontend/features/projects/ui/patch-detail"
import type {Project} from "../frontend/entities/projects/model"

function fixture(t: {after: (callback: () => void) => void}) {
  const project: Project = {id:"project", name:"Project", path:"/repo", worktrees:[
    {path:"/repo", branch:"main", status_updated_at:"2026-12-02T00:00:00Z"},
    {path:"/worktrees/b", branch:"feature/b", status_updated_at:"2026-12-02T00:00:00Z"},
    {path:"/worktrees/a", branch:"feature/a", status_updated_at:"2026-12-02T00:00:00Z"},
  ]}
  const view: ProjectDetailView = {filter:"all", sort:"recent", cards:new Map(project.worktrees.map(tree => [tree.path, {expanded:true, section:"git"}])), conversations:{sessions:[]}}
  const dom = new JSDOM('<section id="detail"></section>', {url:"http://localhost"})
  t.after(() => dom.window.close())
  const target = dom.window.document.getElementById("detail")!
  const markup = () => renderToStaticMarkup(createElement(ProjectDetail, {project, view, tool:"vscode"}))
  target.innerHTML = markup()
  patchProjectDetail(target, target)
  const update = () => {
    const source = dom.window.document.createElement("section")
    source.innerHTML = markup()
    patchProjectDetail(target, source)
  }
  const card = (path: string) => [...target.querySelectorAll<HTMLElement>("[data-directory-path]")].find(node => node.dataset.directoryPath === path)!
  return {dom, project, view, target, update, card}
}

test("a directory status update retains heading, file reader and focused controls", t => {
  const h = fixture(t)
  const main = h.card("/repo")
  const heading = h.target.querySelector(".project-detail-heading")
  const workspace = h.target.querySelector("#projectDetailWorkspace")!
  workspace.setAttribute("data-files-open", "")
  const pane = h.target.querySelector("#projectFilesPane")!
  const mount = h.target.querySelector("#projectFilesMount")!
  mount.innerHTML = '<input value="Unfinished file search"><div class="browser-files"></div>'
  const input = mount.querySelector("input")!, files = mount.querySelector(".browser-files")!
  files.scrollTop = 127; input.focus()
  h.project.worktrees[0].dirty = 2
  h.update()
  assert.notEqual(h.card("/repo"), main)
  assert.equal(h.target.querySelector(".project-detail-heading"), heading)
  assert.equal(h.target.querySelector("#projectDetailWorkspace"), workspace)
  assert(workspace.hasAttribute("data-files-open"))
  assert.equal(h.target.querySelector("#projectFilesPane"), pane)
  assert.equal(h.target.querySelector("#projectFilesMount input"), input)
  assert.equal(h.dom.window.document.activeElement, input)
  assert.equal(files.scrollTop, 127)
  assert.match(h.target.querySelector(".project-detail-summary")!.textContent || "", /2项本地变更/)
})

test("selection shows one directory and falls back to main after removal", t => {
  const h = fixture(t)
  h.view.selectedDirectory = "/worktrees/b"
  h.update()
  assert.equal(h.target.querySelectorAll("[data-directory-path]").length, 1)
  assert(h.card("/worktrees/b"))
  h.project.worktrees = h.project.worktrees.filter(tree => tree.path !== "/worktrees/b")
  h.update()
  assert(h.card("/repo"))
  assert.equal(h.target.querySelectorAll("[data-directory-path]").length, 1)
})

test("identical source sections retain runtime menu enhancements without DOM mutations", t => {
  const h = fixture(t)
  const card = h.card("/repo")
  const host = h.dom.window.document.createElement("span")
  host.className = "ui-action-host"; host.textContent = "Enhanced menu"
  card.querySelector("details")!.before(host)
  const observer = new h.dom.window.MutationObserver(() => {})
  observer.observe(h.target, {childList:true, subtree:true})
  for (let index = 0; index < 5; index++) h.update()
  assert.equal(h.card("/repo"), card)
  assert.equal(host.isConnected, true)
  assert.equal(observer.takeRecords().length, 0)
  observer.disconnect()
})
