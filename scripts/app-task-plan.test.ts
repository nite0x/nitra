import {test} from "node:test"
import assert from "node:assert/strict"
import {parseReviewedPlan} from "../frontend/features/tasks/model/plan"
import {isPageSnapshot} from "../frontend/core/page-protocol"
import {resourceFromSnapshot, resourceSnapshot} from "../frontend/app/right-panel/registry"
import {createRightPanelStore} from "../frontend/app/right-panel/store"

test("reviewed plans retain dependency indexes while rejecting invalid structure", () => {
  const plan = parseReviewedPlan("Review before executing", JSON.stringify([{title:"Analyze",objective:"Read requirements",acceptance_criteria:["Report evidence"]},{title:"Build",objective:"Implement",acceptance_criteria:[],depends_on:[0]}]))
  assert.deepEqual(plan.subtasks[1].depends_on,[0])
  assert.throws(() => parseReviewedPlan("x", JSON.stringify([{title:"Loop",objective:"x",acceptance_criteria:[],depends_on:[0]}])), /dependencies/)
  assert.throws(() => parseReviewedPlan("x", JSON.stringify([{title:"Bad",objective:"x",acceptance_criteria:[false]}])), /criteria/)
  assert.throws(() => parseReviewedPlan("x", JSON.stringify({title:"Not an array"})), /subtasks/)
})

test("Task and Issue snapshots restore explicit resource routes without conversation placement", () => {
  assert.equal(isPageSnapshot({route:"/tasks"}), false)
  assert.equal(resourceFromSnapshot({route:"/tasks", environment:"local"}), null)
  for (const route of ["/tasks/new?project=p", "/tasks/task-1", "/issues", "/issues/issue-1"]) {
    assert(isPageSnapshot({route,environment:"local"}))
    const input = resourceFromSnapshot({route,environment:"local"})!
    const tab = createRightPanelStore().openTab(input)!
    assert.equal(resourceSnapshot(tab).route, route)
    assert.equal(tab.sessionId, undefined)
  }
  assert.equal(isPageSnapshot({route:"/tasks/../sessions"}), false)
  assert.equal(isPageSnapshot({route:"/issues/bad#route"}), false)
})
