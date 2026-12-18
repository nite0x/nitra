#!/usr/bin/env node
import {mkdir, readFile, writeFile} from "node:fs/promises"
import {spawnSync} from "node:child_process"
import path from "node:path"
import {defaultScanTarget, lintConfig, reportDir, root} from "./paths.mjs"
import {classifyIssue, issueFingerprint} from "./priority.mjs"

function golangciLint() {
  const gopath = process.env.GOPATH || `${process.env.HOME}/go`
  return process.env.GOLANGCI_LINT || path.join(gopath, "bin/golangci-lint")
}

const target = process.argv[2] || defaultScanTarget
const outJson = path.join(reportDir, "issues.json")
const outSummary = path.join(reportDir, "summary.json")

await mkdir(reportDir, {recursive: true})

const args = [
  "run",
  "--config", lintConfig,
  "--output.json.path", outJson,
  target,
]

const result = spawnSync(golangciLint(), args, {
  cwd: root,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
})

if (result.error) {
  console.error(`golangci-lint not found at ${golangciLint()}`)
  console.error("Install: go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@latest")
  process.exit(2)
}

let issues = []
try {
  const raw = await readFile(outJson, "utf8")
  const parsed = JSON.parse(raw)
  issues = parsed.Issues ?? []
} catch {
  console.error("No JSON issues file produced. golangci stderr:\n", result.stderr)
  process.exit(1)
}

const enriched = issues.map(issue => ({
  ...issue,
  fingerprint: issueFingerprint(issue),
  priority: classifyIssue(issue),
}))

const byPriority = {P0: 0, P1: 0, P2: 0, P3: 0}
for (const issue of enriched) byPriority[issue.priority]++

const summary = {
  scannedAt: new Date().toISOString(),
  target,
  total: enriched.length,
  byPriority,
  golangciExitCode: result.status ?? 1,
}

await writeFile(outSummary, JSON.stringify(summary, null, 2) + "\n")
await writeFile(outJson, JSON.stringify({Issues: enriched}, null, 2) + "\n")

console.log(`Scanned ${target}: ${enriched.length} issues`)
console.log(`  P0=${byPriority.P0} P1=${byPriority.P1} P2=${byPriority.P2} P3=${byPriority.P3}`)
console.log(`Wrote ${path.relative(root, outJson)}`)

process.exit(enriched.length > 0 ? 1 : 0)