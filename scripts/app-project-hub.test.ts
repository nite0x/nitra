import assert from "node:assert/strict"
import {test} from "node:test"
import {createElement} from "react"
import {renderToStaticMarkup} from "react-dom/server"
import {JSDOM} from "jsdom"
import {Projects} from "../frontend/features/projects/ui/projects"
import {ProjectDetail, type ProjectDetailView} from "../frontend/features/projects/ui/detail"
import {sanitizeResourceViewState} from "../frontend/core/page-protocol"
import type {Project} from "../frontend/entities/projects/model"

const project: Project = {id:"one",name:"Repository",path:"/repo",worktrees:[
  {path:"/repo",branch:"main",status_updated_at:"2026-12-08T00:00:00Z"},
  {path:"/missing",missing:true,prunable:true},
  {path:"/error",error:"Permission denied"},
]}
const view = (): ProjectDetailView => ({filter:"all",sort:"recent",cards:new Map(),conversations:{sessions:[]}})

test("running filter deduplicates real conversations and cleanup ignores ordinary errors", () => {
  const markup = renderToStaticMarkup(createElement(Projects, {projects:[project],selectedID:null,detailView:view(),filter:"running",activity:{sessions:[
    {id:"run",name:"Run",cwd:"/repo",chat_status:"running"},
    {id:"run",name:"Run",cwd:"/repo",chat_status:"running"},
    {id:"old",name:"Archived",cwd:"/repo",chat_status:"running",archived:true},
  ]}}))
  const dom = new JSDOM(markup)
  try {
    assert.match(dom.window.document.querySelector(".project-list-activity")?.textContent || "", /1 个运行中 Agent/)
    assert.match(dom.window.document.querySelector(".project-cleanup-tag")?.textContent || "", /1 个待清理/)
    assert.equal(dom.window.document.querySelector("button button"), null)
  } finally {dom.window.close()}
})

test("missing directories start collapsed, expand explicitly and keep cleanup unavailable", () => {
  for (const expanded of [false,true]) {
    const dom = new JSDOM(renderToStaticMarkup(createElement(ProjectDetail,{project,tool:"vscode",view:{...view(),missingExpanded:expanded}})))
    try {
      assert.equal(dom.window.document.getElementById("projectMissingDirectories")?.hasAttribute("hidden"), !expanded)
      assert.equal(dom.window.document.querySelectorAll('[data-action="project-directory-cleanup-missing"]:disabled').length,2)
      assert.equal(dom.window.document.querySelectorAll('[data-directory-path]').length,1)
      assert(dom.window.document.querySelector('[data-action="project-directory-select"][data-path="/error"]'))
    } finally {dom.window.close()}
  }
})

test("project hub view preferences survive protocol sanitization", () => {
  const saved = {filter:"missing",listMode:"card",missingExpanded:true}
  assert.deepEqual(sanitizeResourceViewState(saved),saved)
  assert.deepEqual(sanitizeResourceViewState({listMode:"invalid",missingExpanded:"true"}),{})
})
