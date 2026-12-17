import {test} from "node:test"
import assert from "node:assert/strict"
import {NavigationHistory} from "../frontend/app/shell/navigation-history"

test("bounded visits retain absolute indices and isolate windows",()=>{
  const h = new NavigationHistory()
  for (let i=0;i<105;i++) h.push({key:String(i)})
  assert.equal(h.getHistory().length,100)
  assert.equal(h.goTo(4),undefined)
  assert.equal(h.index,104)
  assert.equal(h.goTo(5)?.key,"5")
  assert.equal(h.canGoBack(),false)
  assert.equal(h.back(),undefined)
  assert.equal(h.forward()?.key,"6")
  assert.equal(new NavigationHistory().index,-1)
  h.clear()
  assert.deepEqual(h.getHistory(),[])
  assert.equal(h.canGoForward(),false)
})

test("replace and duplicate visits preserve Forward until a new destination",()=>{
  const h = new NavigationHistory<{key:string; title?:string}>()
  h.replace({key:"a"})
  h.push({key:"b"})
  h.push({key:"c"})
  h.back()
  h.push({key:"b",title:"renamed"})
  assert.equal(h.getHistory()[1].title,"renamed")
  assert.ok(h.canGoForward())
  h.replace({key:"d"})
  assert.ok(h.canGoForward())
  h.push({key:"e"})
  assert.deepEqual(h.getHistory().map(item=>item.key),["a","d","e"])
  assert.equal(h.forward(),undefined)
})
