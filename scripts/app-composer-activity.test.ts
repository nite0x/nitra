import assert from "node:assert/strict"
import test from "node:test"
import {defaults, parseActivity} from "../frontend/entities/conversations/composer-activity"

test("composer activity restores legacy defaults and bounds invalid saved values", () => {
  for (const raw of ["", "null", "{}", "invalid", '{"effect":"unknown","speed":null,"brightness":"high","enabled":1}']) {
    assert.deepEqual(parseActivity(raw), defaults)
  }
  assert.deepEqual(parseActivity('{"effect":"wave","speed":3,"brightness":-1,"enabled":false}'),
    {effect:"wave",speed:2,brightness:0.1,enabled:false})
  assert.deepEqual(parseActivity('{"effect":"breathe","speed":0.1,"brightness":2}'),
    {effect:"breathe",speed:0.5,brightness:1,enabled:true})
})
