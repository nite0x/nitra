import assert from "node:assert/strict"
import {test} from "node:test"
import {SIDEBAR_STORAGE_KEY, effectiveSidebarMode, sidebarDragWidth, fitToolbar, readSidebarLayout, snapToolbar, toolbarTarget} from "../frontend/app/shell/sidebar-layout"

const storage = (initial: Record<string,string> = {}) => {
  const values = new Map(Object.entries(initial))
  return {getItem:(key:string) => values.get(key) ?? null,setItem:(key:string,value:string) => {values.set(key,value)},removeItem:(key:string) => {values.delete(key)}}
}
test("only leftward targets below 150 switch to compact; rightward drag stops at 360", () => {
  for (const raw of [0,100,149]) assert.equal(sidebarDragWidth(raw,360),68)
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
  assert.deepEqual(readSidebarLayout(storage()),{mode:"docked",dockedWidth:260,toolbarPosition:null})
})
test("invalid geometry is discarded and stored layouts contain no transient popover state", () => {
  assert.deepEqual(readSidebarLayout(storage({[SIDEBAR_STORAGE_KEY]:JSON.stringify({mode:"floating",dockedWidth:900,toolbarPosition:{x:-100,y:500},conversationPopoverOpen:true})})),{mode:"floating",dockedWidth:360,toolbarPosition:{x:-100,y:500}})
  assert.equal(readSidebarLayout(storage({[SIDEBAR_STORAGE_KEY]:'invalid'})).mode,"docked")
})
test("toolbar stays in resized windows and clears macOS window controls", () => {
  assert.deepEqual(fitToolbar({x:900,y:-20},{width:520,height:700},440,false),{x:460,y:8})
  assert.deepEqual(fitToolbar({x:-50,y:-20},{width:520,height:700},440,true),{x:8,y:44})
  assert.deepEqual(fitToolbar({x:400,y:900},{width:520,height:700},440,true),{x:400,y:252})
})

test("narrow windows step down through compact to floating", () => {
  assert.equal(effectiveSidebarMode("docked",219),"compact")
  assert.equal(effectiveSidebarMode("compact",67),"floating")
  assert.equal(effectiveSidebarMode("compact",68),"compact")
  assert.equal(effectiveSidebarMode("docked",220),"docked")
  assert.equal(effectiveSidebarMode("floating",900),"floating")
})

test("Windows toolbar clears native minimize, maximize and close controls", () => {
  assert.deepEqual(fitToolbar({x:950,y:0},{width:1000,height:700},440,false,true),{x:940,y:40})
  assert.deepEqual(fitToolbar({x:100,y:0},{width:1000,height:700},440,false,true),{x:100,y:8})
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
  assert.equal(snapToolbar({x:603,y:270},viewport,"top-left"),"top-left")
  assert.equal(snapToolbar({x:597,y:630},viewport,"bottom-right"),"bottom-right")
  const invalid = {mode:"floating",toolbarPosition:{x:5,y:6,anchor:"rail"}}
  assert.deepEqual(readSidebarLayout(storage({[SIDEBAR_STORAGE_KEY]:JSON.stringify(invalid)})).toolbarPosition,{x:5,y:6})
})

test("compact drag restores the saved width or resizes directly beyond 220", () => {
  assert.equal(sidebarDragWidth(140,360,310),68)
  assert.equal(sidebarDragWidth(150,360,310),310)
  assert.equal(sidebarDragWidth(270,360,310),270)
  assert.equal(sidebarDragWidth(190,250,310),250)
})

test("all three preferences and the return mode survive reload", () => {
  for (const mode of ["compact","docked","floating"]) {
    const saved = {mode,lastFixed:"docked",dockedWidth:320,toolbarPosition:null}
    assert.deepEqual(readSidebarLayout(storage({[SIDEBAR_STORAGE_KEY]:JSON.stringify(saved)})),saved)
  }
})
