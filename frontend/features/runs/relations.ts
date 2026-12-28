import { redactExecution } from "@/entities/conversations/execution"
import { uiText as t } from "@/shared/i18n"
import { batchKey, parentHandling, stackPhase, priority, envKey, keyOf, phase, projectKey, type Run } from "./model"

export type RunGroup = {
  key: string
  title: string
  source: string
  children: Run[]
  parent?: Run
  anchor: Run
}

function parentKey(row: Run) {
  const d = row.delegation
  return d?.parent_session && d.parent_run && d.parent_environment
    ? JSON.stringify([d.parent_environment,"agent",d.parent_session,d.parent_run]) : ""
}

// Suppress only child errors while the exact owning turn can still recover.
// The receipt itself (including its true outcome) stays unchanged.
export function parentManaged(rows: Run[]) {
  const active = new Set(rows.filter(row => phase(row) === "running").map(keyOf))
  return rows.map(row => row.review_policy === "parent" && active.has(parentKey(row)) && (phase(row) === "failed" || phase(row) === "verification") &&
    row.review !== "pending" ? {...row,[parentHandling]:true} : row)
}

// Index only admitted board runs. Provider children are execution facts, never
// rows. An incomplete or conflicting parent edge must not consume another card.
export function relations(rows: Run[]) {
  const index = new Map(rows.map(row => [keyOf(row), row]))
  const buckets = new Map<string,Run[]>()
  const owners = new Map<string, Set<string>>()
  for (const row of index.values()) {
    const key = row.delegation?.batch_id
    if (typeof key !== "string" || !key.trim() || row.kind !== "agent" || !row.session) continue
    const children = buckets.get(key) || []
    children.push(row)
    buckets.set(key,children)
    const parent = parentKey(row)
    if (parent) {
      const batches = owners.get(parent) || new Set<string>()
      batches.add(key)
      owners.set(parent,batches)
    }
  }
  const groups: RunGroup[] = []
  const membership = new Map<string,RunGroup>()
  for (const [key,children] of buckets) {
    const first = children[0]
    const parentID = parentKey(first)
    const parent = index.get(parentID)
    const d = first.delegation
    if (!d || children.some(child => parentKey(child) !== parentID || child.delegation?.source !== d.source) ||
        parent && (parent.delegation?.batch_id || owners.get(parentID)?.size !== 1)) continue
    if (!parent && children.length < 2) continue
    const titles = [...new Set(children.map(row => row.delegation?.title).filter(Boolean))].sort()
    const title = redactExecution(parent?.title || titles.join(" · ") || first.title)
    const projects = new Set(children.map(projectKey))
    const agents = new Set(children.map(row => row.provider))
    const environments = new Set(children.map(envKey))
    const lead = children.reduce((a,b) => priority[phase(a)] <= priority[phase(b)] ? a : b, parent || first)
    // A presentation-only sort/pin anchor. Never pass this to a service,
    // action, counter, detail reader or recipient list.
    const anchor:Run = parent ? lead === parent ? parent : {...parent,[stackPhase]:phase(lead)} : {
      [stackPhase]:phase(lead),unread:children.some(row => row.unread),ended:Math.max(...children.map(row => row.ended || 0)),
      [batchKey]:key,kind:"agent",id:key,environment:environments.size > 1 ? "" : first.environment,session:"",title,cwd:projects.size > 1 ? "" : first.cwd,commands:0,failures:0,
      started:Math.max(...children.map(row => row.started)),updated:Math.max(...children.map(row => row.updated || row.started)),
      status:lead.status,request_kind:lead.request_kind,review:lead.review,attention:lead.attention,waiting_since:lead.waiting_since,
      verification:lead.verification,verification_failures:lead.verification_failures,ignored:lead.ignored,
      project:projects.size > 1 ? t("跨项目") : first.project,project_id:projects.size > 1 ? undefined : first.project_id,
      environment_name:environments.size > 1 ? t("多个环境") : first.environment_name,
      cloud_environment:environments.size > 1 ? undefined : first.cloud_environment,
      provider:agents.size > 1 ? t("多个 Agent") : first.provider,
    }
    const group = {key,title,source:redactExecution(d.source || ""),children,parent,anchor}
    groups.push(group)
    for (const row of children) membership.set(keyOf(row),group)
    if (parent) membership.set(parentID,group)
  }
  return {groups,membership}
}

export function projectCards(rows: Run[], membership: Map<string,RunGroup>) {
  const cards = new Set<Run>()
  for (const row of rows) cards.add(membership.get(keyOf(row))?.anchor || row)
  return [...cards]
}
