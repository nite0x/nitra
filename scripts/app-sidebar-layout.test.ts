import assert from "node:assert/strict"
import {test} from "node:test"
import {SIDEBAR_STORAGE_KEY, effectiveSidebarMode, sidebarDragWidth, fitToolbar, readSidebarLayout, snapToolbar, toolbarTarget} from "../frontend/app/shell/sidebar-layout"

const storage = (initial: Record<string,string> = {}) => {
  const values = new Map(Object.entries(initial))
  return {getItem:(key:string) => values.get(key) ?? null,setItem:(key:string,value:string) => {values.set(key,value)},removeItem:(key:string) => {values.delete(key)}}
}
test("only leftward targets below 150 switch to floating; rightward drag stops at 360", () => {
  for (const raw of [0,100,149]) assert.equal(sidebarDragWidth(raw,360),0)
  for (const raw of [150,180,219,220,260,360,400,900]) assert.equal(sidebarDragWidth(raw,360),Math.max(220,Math.min(raw,360)))
  assert.equal(sidebarDragWidth(800,280),280)
})
test("layout migration changes preferences only and never restores a list window", () => {
  for (const [legacy,mode] of [["expanded","docked"],["collapsed","floating"],["floating","floating"]] as const) {
    const data=storage({"workhub:sidebar-collapsed:v1":String(legacy!=="expanded"),"workhub:collapsed-mode:v1":legacy,"workhub:desktop-list-width:v1":"310","workhub:sidebar-floating-bounds:v1":'{"x":400,"width":500}',"business":"keep"})
    assert.deepEqual(readSidebarLayout(data),{mode,dockedWidth:310,toolbarPosition:null})
    assert.equal(data.getItem("workhub:sidebar-floating-bounds:v1"),null)
    assert.equal(data.getItem("business"),"keep")
    assert.equal(JSON.parse(data.getItem(SIDEBAR_STORAGE_KEY)!).mode,mode)
  }
  assert.deepEqual(readSidebarLayout(storage()),{mode:"floating",dockedWidth:260,toolbarPosition:null})
})
test("invalid geometry is discarded and stored layouts contain no transient popover state", () => {
  assert.deepEqual(readSidebarLayout(storage({[SIDEBAR_STORAGE_KEY]:JSON.stringify({mode:"floating",dockedWidth:900,toolbarPosition:{x:-100,y:500},conversationPopoverOpen:true})})),{mode:"floating",dockedWidth:360,toolbarPosition:{x:-100,y:500}})
  assert.equal(readSidebarLayout(storage({[SIDEBAR_STORAGE_KEY] :'invalid'})).mode,"floating")
})
test("toolbar stays in resized windows and clears pane headers on both edges", () => {
  assert.deepEqual(fitToolbar({x:900,y:-20},{width:520,height:700,top:48},440),{x:460,y:48})
  assert.deepEqual(fitToolbar({x:-50,y:-20},{width:520,height:700,top:48},440),{x:8,y:48})
  assert.deepEqual(fitToolbar({x:400,y:900},{width:520,height:700,top:48},440),{x:400,y:252})
})

test("narrow windows temporarily float the wide sidebar", () => {
  assert.equal(effectiveSidebarMode("docked",219),"floating")
  assert.equal(effectiveSidebarMode("docked",220),"docked")
  assert.equal(effectiveSidebarMode("floating",900),"floating")
})

test("Windows toolbar clears native minimize, maximize and close controls", () => {
  assert.deepEqual(fitToolbar({x:950,y:0},{width:1000,height:700,top:48},440),{x:940,y:48})
  assert.deepEqual(fitToolbar({x:100,y:0},{width:1000,height:700,top:48},440),{x:100,y:48})
})

test("six pointer zones persist independently of window and toolbar size", () => {
  const viewport = {width:1200,height:900}
  for (const [side,x,left] of [["left",180,12],["right",1020,736]] as const) {
    for (const [band,y,top] of [["top",100,12],["middle",450,140],["bottom",800,268]] as const) {
      const anchor = snapToolbar({x,y},viewport)
      assert.equal(anchor,`${band}-${side}`)
      const position = {x,y,anchor}
      const layout = readSidebarLayout(storage({[SIDEBAR_STORAGE_KEY]:JSON.stringify({mode:"floating",toolbarPosition:position})}))
      assert.deepEqual(layout.toolbarPosition,position)
      assert.deepEqual(toolbarTarget(anchor,{width:800,height:680},400),{x:left,y:top})
    }
  }
  assert.equal(snapToolbar({x:603,y:270},viewport,"top-left"),"top")
  assert.equal(snapToolbar({x:597,y:630},viewport,"bottom-right"),"bottom")
  const invalid = {mode:"floating",toolbarPosition:{x:5,y:6,anchor:"rail"}}
  assert.deepEqual(readSidebarLayout(storage({[SIDEBAR_STORAGE_KEY]:JSON.stringify(invalid)})).toolbarPosition,{x:5,y:6})
})

test("migration persists a valid layout once, preserving width, avoidance and anchor", () => {
  for (const mode of ["compact","docked","floating","unknown",null]) {
    const saved = {mode,lastFixed:"compact",avoid:false,dockedWidth:320,toolbarPosition:{x:350,y:48,anchor:"top"}}
    const data = storage({[SIDEBAR_STORAGE_KEY]:JSON.stringify(saved),"nitra:focus-toolbar":"true"})
    const expected = {mode:mode==="docked"?"docked":"floating",avoid:false,dockedWidth:320,toolbarPosition:saved.toolbarPosition}
    assert.deepEqual(readSidebarLayout(data),expected)
    assert.deepEqual(JSON.parse(data.getItem(SIDEBAR_STORAGE_KEY)!),expected)
    assert.equal(data.getItem("nitra:focus-toolbar"),"true")
    let writes = 0
    assert.deepEqual(readSidebarLayout({...data,setItem:()=>{writes++}}),expected)
    assert.equal(writes,0)
  }
})

test("horizontal toolbar uses measured dimensions and title clearance", () => {
  const area = {width:800,height:600,top:62}
  for (const anchor of ["top","bottom"] as const) {
    assert.deepEqual(fitToolbar(toolbarTarget(anchor,area,52,360),area,52,360),{x:220,y:anchor==="top"?62:536})
  }
})
