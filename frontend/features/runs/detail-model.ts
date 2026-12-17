import { parseFileChanges } from "@/features/conversations/model/change-summary"
import { phase, envName, projectName, type Run } from "./model"

export function historyRows(rows: Run[], search: string) {
  const query = search.trim().toLowerCase()
  return rows.filter(row => (row.historical || phase(row) === "ended") &&
    [row.title, row.session_name, projectName(row), row.branch, row.cwd, envName(row), row.provider]
      .join(" ").toLowerCase().includes(query))
    .sort((a, b) => (b.ended || b.updated || b.started) - (a.ended || a.updated || a.started))
}

// Only use captured patches from the selected turn. A later worktree diff can
// contain unrelated edits. The snapshot's counts survive truncated previews.
export function reviewFiles(row: Run) {
  const key = (file:{path:string;binding_id?:string}) => JSON.stringify([file.binding_id,file.path])
  const patches = new Map<string, { line: number; patches: string[] }>()
  for (const entry of row.entries || []) {
    if (entry.kind !== "change" || !entry.text || !entry.file_changes?.length ||
      (entry.status && !["completed", "succeeded"].includes(entry.status))) continue
    for (const file of parseFileChanges(entry.text, entry.file_changes)) {
      if (!file.patches.length) continue
      const prev = patches.get(key(file))
      if (prev) prev.patches.push(...file.patches)
      else patches.set(key(file), { line: file.line, patches: file.patches })
    }
  }
  return (row.files || []).map(file => ({ ...file, ...(patches.get(key(file)) || { patches: [], line: 1 }) }))
}
