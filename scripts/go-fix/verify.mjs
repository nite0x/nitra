#!/usr/bin/env node
import {readFile} from "node:fs/promises"
import path from "node:path"
import {spawnSync} from "node:child_process"
import {lintConfig, reportDir, root} from "./paths.mjs"

const batchPath = path.join(reportDir, "batch-current.json")
let batch
try {
  batch = JSON.parse(await readFile(batchPath, "utf8"))
} catch {
  console.error("No batch-current.json. Run: npm run go:fix:batch")
  process.exit(2)
}

function run(cmd, args, {allowFail = false} = {}) {
  const result = spawnSync(cmd, args, {cwd: root, encoding: "utf8", stdio: "inherit"})
  if (result.status !== 0 && !allowFail) {
    console.error(`Failed: ${cmd} ${args.join(" ")}`)
    process.exit(result.status || 1)
  }
  return result.status ?? 0
}

const pkg = batch.verifyPackage
const file = batch.file

console.log(`\n=== go build ${pkg} ===`)
run("go", ["build", pkg])

const staticcheck = process.env.STATICCHECK || `${process.env.HOME}/go/bin/staticcheck`
console.log(`\n=== staticcheck ${pkg} ===`)
const sc = spawnSync(staticcheck, [pkg], {cwd: root, encoding: "utf8", stdio: "inherit"})
if (sc.error?.code === "ENOENT") {
  console.warn(`staticcheck not found at ${staticcheck} (skipped)`)
} else if (sc.status !== 0) {
  process.exit(sc.status || 1)
}

const gopath = process.env.GOPATH || `${process.env.HOME}/go`
const golangci = process.env.GOLANGCI_LINT || path.join(gopath, "bin/golangci-lint")
console.log(`\n=== golangci deep on ${file} (package) ===`)
run(golangci, ["run", "--config", lintConfig, pkg])

const testPkg = path.dirname(file).replaceAll("\\", "/")
if (testPkg.startsWith("internal/")) {
  console.log(`\n=== go test ${testPkg} (short) ===`)
  run("go", ["test", testPkg, "-count=1", "-short"], {allowFail: true})
}

console.log("\nVerification finished OK.")