import assert from "node:assert/strict"
import test from "node:test"
import { groupProjects, layoutCanvas, nextRun, zoomLevel } from "../frontend/features/runs/canvas-layout"
import { keyOf, projectKey, type Run } from "../frontend/features/runs/model"

function row(id: string, fields: Partial<Run> = {}): Run {
  return {
    id, session: "s", title: id, cwd: "/repo", project: "api", project_id: "p", kind: "agent",
    environment: "local", status: "running", started: 100, commands: 1, failures: 0, ...fields,
  }
}

test("canvas keeps filtered ordering within the correct environment and project", () => {
  const a = row("a")
  const b = row("b", { environment: "remote" })
  const c = row("c", { cloud_environment: "cloud" })
  const d = row("d", { project_id: "p2" })
  const e = row("e", { cwd: "/worktree" })
  const rows = [a, b, c, d, e]
  const groups = groupProjects(rows)
  assert.deepEqual(groups.map(group => group.runs), [[a, e], [b], [c], [d]])
  const scene = layoutCanvas(groups, new Set([projectKey(a)]), { width: 900, height: 800 }, 1)
  assert.deepEqual(scene.hubs.flatMap(hub => hub.leaves.map(leaf => leaf.row)), [b, c, d])
  assert.deepEqual(groupProjects(rows), groups)
})

test("canvas wraps keyboard navigation and cycles through actionable turns only", () => {
  const a = row("a")
  const b = row("b", { request_kind: "question" })
  const c = row("c", { status: "completed", review: "accepted" })
  const d = row("d", { status: "completed", review: "pending" })
  const e = row("e", { status: "failed" })
  const rows = [a, b, c, d, e]
  assert.equal(nextRun(rows, keyOf(a), -1, false), e)
  assert.equal(nextRun(rows, keyOf(b), 1, true), d)
  assert.equal(nextRun(rows, keyOf(e), 1, true), b)
  assert.equal(nextRun(rows, keyOf(b), -1, true), e)
  assert.equal(nextRun(rows, "expired", 1, true), b)
  assert.equal(nextRun([a, c], keyOf(a), 1, true), undefined)
  assert.equal(nextRun([], keyOf(a), 1, false), undefined)
})

test("canvas leaves room for simultaneous real requests, services and child agents", () => {
  const rows = Array.from({length: 200}, (_, i) => row(String(i), {
    project_id: String(i % 8),
    ports: [3921],
    request_kind: "approval",
    children: [{ id: "c", status: "running" }, { id: "d", status: "completed" }],
  }))
  for (const width of [320, 640, 1024, 1856]) for (const scale of [0.35, 1, 1.6]) {
    const viewport = { width, height: 640 }
    const scene = layoutCanvas(groupProjects(rows), new Set(), viewport, scale)
    const leaves = scene.hubs.flatMap(hub => hub.leaves)
    assert.equal(leaves.length, rows.length)
    assert.ok(scene.project.left + scene.project.width < scene.run.left)
    assert.ok(scene.run.left + scene.run.width < scene.tip.left)
    assert.ok(scene.tip.left + scene.tip.width < scene.width)
    const tips = leaves.flatMap(leaf => leaf.tips)
    assert.deepEqual(leaves[0].tips.map(t => t.key), ["request", "child:c", "child:d", "port:3921"])
    assert.ok(tips.every((tip, i) => i === 0 || tip.y - tips[i - 1].y > 32))
    assert.ok(tips[0].y > 16 && tips.at(-1)!.y + 16 < scene.height)
    assert.equal(layoutCanvas([], new Set(), viewport, scale).hubs.length, 0)
  }
  assert.equal(zoomLevel(2), 1.6)
  assert.equal(zoomLevel(0), 0.35)
  assert.equal(zoomLevel(0.9999), 1)
})
