import test from "node:test"
import assert from "node:assert/strict"
import {assignIcon, projectColors, projectIcons, iconFor} from "../frontend/shared/lib/project-icons"

test("project identity uses distinct stable presets, semantic defaults and legacy icons", () => {
  assert.equal(new Set(projectColors.map((c) => c.id)).size, 16)
  assert.equal(new Set(projectIcons.map((i) => i.id)).size, projectIcons.length)
  assert.ok(projectIcons.length >= 64)
  for (const [names, expected] of Object.entries({
    "api gateway": "network",
    "frontend web": "appwindow",
    "server backend": "server",
    service: "layers",
    admin: "layoutgrid",
    "agent bot": "bot",
    "ai llm": "sparkles",
    memory: "brain",
    "knowledge docs": "book",
    "database db": "database",
    cli: "terminal",
    mobile: "smartphone",
    "trade finance": "trendingup",
    crm: "users",
  }))
    for (const name of names.split(" ")) assert.equal(assignIcon("project:x", "my-" + name).icon, expected)
  const first = assignIcon("project:x", "api")
  assert.deepEqual(assignIcon("project:x", "new-name", {}, first), first)
  assert.deepEqual(assignIcon("project:x", "unknown"), assignIcon("project:x", "another"))
  assert.notDeepEqual(assignIcon("project:x", "api", {"project:y": first}), first)
  assert.equal(assignIcon("project:x", "api", {}, {icon: "bug", color: "theme"}).icon, "bug")
  assert.equal(iconFor("__proto__").id, "box")
  const shuffled = assignIcon("project:x", "api", {}, undefined, first)
  assert.notEqual(shuffled.icon, first.icon)
  assert.notEqual(shuffled.color, first.color)
})
