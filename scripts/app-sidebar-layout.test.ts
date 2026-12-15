import assert from "node:assert/strict"
import {test} from "node:test"
import {sidebarPreview, fitPanel, panelMinimum, shouldDock} from "../frontend/app/shell/sidebar-layout"

test("sidebar hysteresis remembers the last preview in both directions", () => {
  let width = 74
  for (const [raw,expected] of [[180,74],[181,220],[160,220],[150,220],[149,74],[165,74],[300,300]]) {
    width = sidebarPreview(raw,74,360,width,false).width
    assert.equal(width,expected)
  }
})

test("detach uses the constrained maximum and a separate return threshold", () => {
  for (const max of [270,360]) {
    for (const extra of [0,1,40]) {
      const next = sidebarPreview(max+extra,74,max,max,false)
      assert.equal(next.width,max)
      assert.equal(next.detach,false)
    }
    assert.equal(sidebarPreview(max+41,74,max,max,false).detach,true)
    assert.equal(sidebarPreview(max+24,74,max,max,true).detach,true)
    assert.equal(sidebarPreview(max+23,74,max,max,true).detach,false)
  }
  assert.equal(sidebarPreview(181,74,190,74,false).detach,true)
})

test("dock hysteresis and viewport clamping protect the rail and window controls", () => {
  assert.equal(shouldDock(8,false,0),false)
  assert.equal(shouldDock(8,false,5),false)
  assert.equal(shouldDock(8,false,6),true)
  assert.equal(shouldDock(24,false,12),false)
  assert.equal(shouldDock(23,false,12),true)
  assert.equal(shouldDock(36,true,0),true)
  assert.equal(shouldDock(37,true,0),false)
  assert.deepEqual(fitPanel({x:900,y:-12,width:700,height:960},{width:520,height:500},80,36),
    {x:88,y:36,width:424,height:456})
})

test("a constrained detach fits between rail and pointer through the return threshold", () => {
  for (const rail of [74,76]) {
    assert.equal(panelMinimum(rail,360),240)
    for (const max of [220,280,360]) {
      for (const raw of [max+41,max+24]) {
        const width = Math.min(320,raw-rail-8)
        const box = fitPanel({x:6+raw-width,y:60,width,height:500},{width:940,height:700},6+rail,8,panelMinimum(rail,max))
        assert.equal(box.x+box.width,6+raw)
      }
    }
  }
})
