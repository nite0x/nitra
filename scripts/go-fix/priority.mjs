/** Classify golangci issues into fix batches (P0 highest). */

const P0_PATTERNS = [
  [/staticcheck/i, /SA4023/],
  [/gocritic/i, /exitAfterDefer/],
]

const P1_PATTERNS = [
  [/gosec/i, /G703|G705|G118/],
  [/staticcheck/i, /.*/],
  [/gocritic/i, /.*/],
  [/errcheck/i, /rows\.Close|Body\.Close/],
  [/errorlint/i, /.*/],
  [/bodyclose/i, /.*/],
  [/rowserrcheck/i, /.*/],
  [/sqlclosecheck/i, /.*/],
]

const P2_PATTERNS = [
  [/gocognit/i, /.*/],
  [/gocyclo/i, /.*/],
  [/gosec/i, /.*/],
  [/noctx/i, /.*/],
  [/contextcheck/i, /.*/],
  [/errcheck/i, /.*/],
  [/dupl/i, /.*/],
  [/revive/i, /.*/],
  [/unused/i, /.*/],
  [/unconvert/i, /.*/],
]

export function issueFingerprint(issue) {
  const line = issue.Pos?.Line ?? 0
  const file = issue.Pos?.Filename ?? ""
  const text = (issue.Text ?? "").slice(0, 80)
  return `${file}:${line}:${issue.FromLinter}:${text}`
}

export function classifyIssue(issue) {
  const file = issue.Pos?.Filename ?? ""
  const linter = issue.FromLinter ?? ""
  const text = issue.Text ?? ""
  if (file.endsWith("_test.go")) return "P3"
  for (const [l, t] of P0_PATTERNS) {
    if (l.test(linter) && t.test(text)) return "P0"
  }
  for (const [l, t] of P1_PATTERNS) {
    if (l.test(linter) && t.test(text)) return "P1"
  }
  for (const [l, t] of P2_PATTERNS) {
    if (l.test(linter) && t.test(text)) return "P2"
  }
  return "P3"
}

export function goPackageForFile(file) {
  const normalized = file.replaceAll("\\", "/")
  const parts = normalized.split("/")
  const internal = parts.indexOf("internal")
  if (internal === -1) return "./..."
  const pkg = parts.slice(0, internal + 2).join("/")
  return `./${pkg}/...`
}

export function groupIssues(issues) {
  const byFile = new Map()
  for (const issue of issues) {
    const file = issue.Pos?.Filename ?? "unknown"
    if (!byFile.has(file)) byFile.set(file, [])
    byFile.get(file).push(issue)
  }
  return byFile
}

/** Pick the next file to fix: highest priority, then issue count, skip tests first. */
export function selectNextBatch(issues, {skipTests = true} = {}) {
  const ranked = []
  for (const [file, list] of groupIssues(issues)) {
    if (skipTests && file.endsWith("_test.go")) continue
    const priorities = list.map(classifyIssue)
    const rank = Math.min(...priorities.map(p => ["P0", "P1", "P2", "P3"].indexOf(p)))
    ranked.push({file, issues: list, rank, priority: ["P0", "P1", "P2", "P3"][rank]})
  }
  ranked.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank
    if (b.issues.length !== a.issues.length) return b.issues.length - a.issues.length
    return a.file.localeCompare(b.file)
  })
  return ranked[0] ?? null
}