#!/usr/bin/env node
/**
 * One automation cycle: scan → create agent batch → print next steps.
 * Optional: GO_FIX_OPEN_CURSOR=1 opens batch prompt in Cursor (macOS).
 */
import {spawnSync} from "node:child_process"
import path from "node:path"
import {reportDir, root} from "./paths.mjs"

function run(script, args = []) {
  const result = spawnSync(process.execPath, [path.join(root, "scripts/go-fix", script), ...args], {
    cwd: root,
    stdio: "inherit",
  })
  return result.status ?? 1
}

console.log("=== go:fix cycle — scan ===\n")
const scanCode = run("scan.mjs")
// scan exits 1 when issues exist; that is expected

console.log("\n=== go:fix cycle — batch ===\n")
const batchCode = run("batch.mjs")
if (batchCode !== 0) {
  process.exit(batchCode)
}

const prompt = path.join(reportDir, "batch-current.md")
console.log("\n--- Next steps ---")
console.log(`1. Open ${path.relative(root, prompt)}`)
console.log("2. In Cursor Agent: @reports/go-fix/batch-current.md — execute the batch")
console.log("3. npm run go:fix:verify")
console.log("4. npm run go:fix:done")
console.log("5. Repeat: npm run go:fix:cycle\n")

if (process.env.GO_FIX_OPEN_CURSOR === "1") {
  spawnSync("open", ["-a", "Cursor", prompt], {stdio: "ignore"})
}

process.exit(scanCode === 0 ? 0 : 0)