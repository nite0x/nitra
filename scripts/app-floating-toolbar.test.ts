import assert from "node:assert/strict"
import {test} from "node:test"
import {normalize, placement, positions, restore, snap, variants, type Preferences} from "../frontend/app/shell/floating-geometry"

const area = {width:1000,height:836,header:36,obstacles:[]}
for (const variant of variants) for (const position of positions) {
  for (const orientation of ["horizontal","vertical"] as const) {
    const middle = position.startsWith("middle")
    if (middle && orientation === "horizontal") continue
    test(`${variant} ${position} ${orientation} keeps the same anchor after restart`, () => {
      const pref = {variant,position,orientation}
      assert.deepEqual(restore(JSON.stringify(pref)),pref)
      const {x,y,width,height} = placement(pref,area)
      const length = {mini:68,compact:305,full:434}[variant]
      assert.deepEqual([width,height],orientation === "vertical" ? [44,length] : [length,44])
      assert.equal(x,position.endsWith("left") ? 12 : 988-width)
      assert.equal(y,middle ? 436-height/2 : position.startsWith("top") ? 48 : 824-height)
    })
  }
}

test("pointer edges and hysteresis use the content origin", () => {
  const at = (x:number,y:number,prev:Preferences=normalize()) => snap({x,y:y+36},area,prev)
  const horizontal = at(80,10)
  assert.equal(horizontal.orientation,"horizontal")
  assert.equal(at(10,80,horizontal).orientation,"vertical")
  assert.equal(at(40,24).orientation,"vertical")
  assert.equal(at(24,40,horizontal).orientation,"horizontal")
  assert.equal(at(23,40,horizontal).orientation,"vertical")
  assert.equal(at(990,720).orientation,"vertical")
  assert.deepEqual(at(900,790),{...horizontal,position:"bottom-right"})
  assert.equal(at(512,4).position,"top-left")
  assert.equal(at(520,4).position,"top-right")
  assert.equal(at(4,250).position,"top-left")
  assert.equal(at(4,260).position,"middle-left")
  assert.equal(at(996,400,horizontal).position,"middle-right")
})

test("repair invalid combinations and migrate saved corners", () => {
  assert.equal(restore("bottom-right").position,"bottom-right")
  for (const value of ["{","null",null,"{}","unknown"]) assert.deepEqual(restore(value),normalize())
  for (const position of ["middle-left","middle-right"]) {
    assert.equal(restore(JSON.stringify({position,orientation:"horizontal"})).orientation,"vertical")
  }
})

test("avoid intersecting composers and adapt to small windows without mutating preferences", () => {
  const obstacles = [{left:16,right:480,top:680,bottom:820}]
  const pref = normalize({position:"bottom-left",variant:"full"})
  assert.equal(placement(pref,{...area,obstacles}).y,234)
  assert.equal(placement({...pref,position:"bottom-right"},{...area,obstacles}).y,390)
  assert.equal(placement({...pref,orientation:"horizontal"},{...area,obstacles}).x,492)
  assert.equal(placement(pref,{...area,height:480}).tight,true)
  assert.equal(placement(pref,{...area,height:275}).horizontal,true)
  assert.equal(placement(pref,{...area,width:300,height:275}).height,215)
  assert.equal(placement({...pref,position:"middle-left"},{...area,height:275}).height,215)
  assert.equal(placement(pref,area).horizontal,false)
})
