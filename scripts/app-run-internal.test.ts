import assert from "node:assert/strict"
import {test} from "node:test"
import {build} from "esbuild"
import {JSDOM} from "jsdom"
import {internalBranches} from "../frontend/features/runs/internal-branches"
import type {Run} from "../frontend/features/runs/model"

const owner: Run = {
  environment:"local",kind:"agent",session:"owner",id:"r1",turn_id:"t1",title:"Test",
  cwd:"/tmp",started:1,commands:0,failures:0,status:"running",read_only:true,
  steps:[{id:"t1|spawn",kind:"activity",action:"spawn-agent",label:"",status:"completed"}],
  children:[
    {id:"self",path:"analysis",status:"completed",step_id:"t1|spawn",duration:1250,summary:"Checked files PASSWORD=hidden"},
    {id:"self",status:"running"},
    {id:"owner",status:"failed"},
    {id:"worker",path:"/Users/private/test",status:"running"},
  ],
}

test("provider labels deduplicate within a turn, redact and distinguish retry from failure", () => {
  const children = internalBranches([...(owner.children || []),
    {id:"retry",status:"retrying"},{id:"error",status:"errored"},{id:"",status:"completed"}],owner.session)
  assert.deepEqual(children.map(c => c.state),["complete","running","retrying","failed"])
  assert.equal(children[0].duration,"1.3s")
  assert.doesNotMatch(children[1].name,/private/)
})

test("read-only internal rows restore only the same owner turn and close the last visible tree first", async t => {
  const result = await build({
    stdin:{
      contents:`
        import {createRoot} from "react-dom/client"
        import {flushSync} from "react-dom"
        import {InternalTree, InternalTrees, useCollapseInternal} from "./frontend/features/runs/internal-tree"
        const root = createRoot(document.querySelector("main"))
        function Cards({rows}) {
          const close = useCollapseInternal()
          return <><button id="close" onClick={close}/>{rows.map(r=><article key={r.environment}><InternalTree row={r}/></article>)}</>
        }
        export const render = (rows,visible=rows) => flushSync(() => root.render(
          <InternalTrees rows={rows}><Cards rows={visible}/></InternalTrees>))
        export const click = button => flushSync(() => button.click())
        export const dispose = () => root.unmount()
      `,
      resolveDir:process.cwd(),loader:"tsx",
    },
    bundle:true, jsx:"automatic",write:false,outfile:"internal-test.js",format:"iife",globalName:"treeTest",
    define:{"process.env.NODE_ENV":'"production"'},
  })
  const dom = new JSDOM("<main></main>",{runScripts:"outside-only"})
  const w = dom.window
  w.HTMLElement.prototype.scrollIntoView = () => {}
  const app = w.eval(result.outputFiles.find(file => file.path.endsWith(".js"))!.text+"\ntreeTest")
  t.after(() => {app.dispose(); w.close()})
  const doc = w.document
  const toggles = () => [...doc.querySelectorAll(".rc-tree-toggle")]
  const expanded = () => toggles().map(el => el.getAttribute("aria-expanded"))
  app.render([{...owner,children:undefined}])
  assert.equal(toggles().length,0)
  const remote = {...owner,environment:"remote"}
  const rows = [owner,remote]
  app.render(rows)
  assert.deepEqual(expanded(),["false","false"])
  app.click(toggles()[0])
  assert.equal(doc.querySelectorAll(".rc-tree-branch").length,2)
  assert.equal(doc.querySelectorAll("article input,article a").length,0)
  app.click(doc.querySelector(".rc-tree-branch"))
  assert.match(doc.querySelector(".rc-tree-details")!.textContent!,/Checked files/)
  assert.doesNotMatch(doc.body.innerHTML,/PASSWORD=hidden|private/)
  app.click(toggles()[1])
  app.click(doc.querySelector("#close"))
  assert.equal(doc.activeElement,toggles()[1])
  assert.deepEqual(expanded(),["true","false"])
  app.render(rows,[remote])
  app.click(doc.querySelector("#close"))
  app.render(rows)
  assert.deepEqual(expanded(),["true","false"])
  assert.ok(doc.querySelector(".rc-tree-details"))
  app.render([{...owner,turn_id:"t2"},remote])
  assert.deepEqual(expanded(),["false","false"])
})
