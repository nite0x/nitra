#!/usr/bin/env node
import {mkdir, readFile, writeFile} from "node:fs/promises"
import path from "node:path"
import {spawnSync} from "node:child_process"
import {issueFingerprint} from "./priority.mjs"
import {defaultScanTarget, lintConfig, reportDir, root} from "./paths.mjs"

const batchPath = path.join(reportDir, "batch-current.json")
const statePath = path.join(reportDir, "state.json")
const issuesPath = path.join(reportDir, "issues.json")

let batch
try {
  batch = JSON.parse(await readFile(batchPath, "utf8"))
} catch {
  console.error("No active batch. Run: npm run go:fix:batch")
  process.exit(2)
}

const gopath = process.env.GOPATH || `${process.env.HOME}/go`
const golangci = process.env.GOLANGCI_LINT || path.join(gopath, "bin/golangci-lint")

const rescan = spawnSync(golangci, [
  "run", "--config", lintConfig,
  "--output.json.path", issuesPath,
  batch.verifyPackage,
], {cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024})

let current = []
try {
  current = JSON.parse(await readFile(issuesPath, "utf8")).Issues ?? []
} catch {
  console.error("Rescan failed. Fix verification errors first.")
  process.exit(1)
}

const stillOpen = new Set(current.map(issueFingerprint))
const fixed = batch.fingerprints.filter(fp => !stillOpen.has(fp))
const open = batch.fingerprints.filter(fp => stillOpen.has(fp))

if (open.length) {
  console.error(`Batch not complete: ${open.length} issue(s) still open in ${batch.file}`)
  for (const fp of open) console.error(`  still open: ${fp}`)
  process.exit(1)
}

let state
try {
  state = JSON.parse(await readFile(statePath, "utf8"))
} catch {
  state = {completedFingerprints: [], completedFiles: [], history: []}
}

state.completedFingerprints = [...new Set([...state.completedFingerprints, ...fixed])]
if (!state.completedFiles.includes(batch.file)) state.completedFiles.push(batch.file)
state.history.push({
  batchId: batch.id,
  file: batch.file,
  fixedAt: new Date().toISOString(),
  fixedCount: fixed.length,
})

await mkdir(reportDir, {recursive: true})
await writeFile(statePath, JSON.stringify(state, null, 2) + "\n")

console.log(`Marked ${fixed.length} issue(s) done for ${batch.file}`)
console.log(`Total completed fingerprints: ${state.completedFingerprints.length}`)

// Refresh full scan for next batch
spawnSync(process.execPath, [path.join(root, "scripts/go-fix/scan.mjs"), defaultScanTarget], {
  cwd: root,
  stdio: "inherit",
})