import {ChevronRight, Workflow} from "lucide-react"
import {createContext, useCallback, useContext, useEffect, useRef, useState, type PropsWithChildren} from "react"
import {formatExecutionDuration, redactExecution, stepName} from "@/entities/conversations/execution"
import {useClock} from "@/entities/conversations/use-clock"
import {uiText as t} from "@/shared/i18n"
import {active, envKey, keyOf, stateName, type Run} from "./model"
import {internalBranches} from "./internal-branches"
import "./internal-tree.css"

const turnKey = (row:Run) => JSON.stringify([envKey(row),keyOf(row),row.turn_id])
type Expansion = Map<string,string>
const Trees = createContext<{
  opened:Expansion
  change:(key:string, branch?:string)=>void
  buttons:Map<string,HTMLButtonElement>
  collapse:()=>boolean
} | null>(null)

export function InternalTrees({rows,children}:PropsWithChildren<{rows:Run[]}>) {
  // The board can unmount an entire delegation without ending any of its turns.
  const [opened,setOpened] = useState<Expansion>(new Map())
  const buttons = useRef(new Map<string,HTMLButtonElement>()).current
  useEffect(() => {
    if (!opened.size) return
    const present = new Set(rows.map(turnKey))
    if ([...opened.keys()].some(key => !present.has(key))) {
      setOpened(current => new Map([...current].filter(([key]) => present.has(key))))
    }
  },[rows,opened])
  const change = useCallback((key:string, branch?:string) => {
    setOpened(previous => {
      const next = new Map(previous)
      next.delete(key)
      if (branch !== undefined) next.set(key,branch)
      return next
    })
  },[])
  const collapse = useCallback(() => {
    for (const key of [...opened.keys()].reverse()) {
      const button = buttons.get(key)
      if (!button?.isConnected) continue
      change(key)
      button.focus({preventScroll:true})
      button.scrollIntoView({block:"nearest"})
      return true
    }
    return false
  },[opened,change,buttons])
  return <Trees.Provider value={{opened,buttons,change,collapse}}>{children}</Trees.Provider>
}

const idle = () => false
export const useCollapseInternal = () => useContext(Trees)?.collapse ?? idle

function Elapsed({start}:{start:number}) {
  const now = useClock()
  return <time>{formatExecutionDuration(now*1000-start)}</time>
}

export function InternalTree({row}:{row:Run}) {
  if (row.kind !== "agent" || !row.session || !Array.isArray(row.children) || !row.children.length) return null
  const agents = internalBranches(row.children,row.session)
  if (!agents.length) return null
  const id = turnKey(row)
  return <Tree row={row} key={id} id={id} agents={agents}/>
}

function Tree({row,id,agents}:{row:Run; id:string; agents:ReturnType<typeof internalBranches>}) {
  const context = useContext(Trees)
  const [local,setLocal] = useState<string>()
  const selected = context ? context.opened.get(id) : local
  const select = (branch?:string) => context ? context.change(id,branch) : setLocal(branch)
  const open = selected !== undefined
  const complete = agents.filter(agent => agent.state === "complete").length
  const running = agents.filter(agent => agent.state === "running").length
  const issues = agents.filter(agent => ["failed","interrupted","waiting"].includes(agent.state)).length
  const progress = [`${t("内部子任务")} ${agents.length}`,`${t("已完成")} ${complete}`,`${t("运行中")} ${running}`].join(" · ")
  const steps = open ? new Map(row.steps?.map(step => [step.id,step])) : undefined
  return <div className="rc-tree">
    <button className="rc-tree-toggle" type="button" aria-expanded={open} title={progress}
      ref={button => {
        if (button) context?.buttons.set(id,button)
        else context?.buttons.delete(id)
      }}
      onClick={() => select(open ? undefined : "")}>
      <Workflow size={13} aria-hidden="true"/>
      <span className="rc-clip">{progress}</span>
      {issues > 0 && <strong>{t("异常")} {issues}</strong>}
      <ChevronRight size={13} aria-hidden="true"/>
    </button>
    {open && <ul>
      {agents.map(({agent,name,state,duration}) => {
        const label = state === "retrying" ? t("自动重试中") : stateName(state === "failed" ? "failed" : agent.status)
        const expanded = selected === agent.id
        const latest = (agent.latest_step_id && steps?.get(agent.latest_step_id)) || (agent.step_id && steps?.get(agent.step_id))
        const activity = latest ? stepName(latest) : ""
        const summary = redactExecution(agent.summary || "")
        const note = summary || activity
        const timed = agent.started_at_ms && agent.started_at_ms > 0 && state === "running" && active(row.status)
        return <li key={agent.id} data-state={state}>
          <button type="button" className="rc-tree-branch" aria-expanded={expanded} onClick={() => select(expanded ? "" : agent.id)}>
            <span className="rc-clip">{name}</span>
            <span>{label}</span>
            {duration ? <time>{duration}</time> : timed && agent.started_at_ms ? <Elapsed start={agent.started_at_ms}/> : null}
            <ChevronRight size={12} aria-hidden="true"/>
            {note && !expanded && <small className="rc-clip">{note}</small>}
          </button>
          {expanded && <div className="rc-tree-details">
            {[...new Set([name,redactExecution(agent.model || ""),redactExecution(agent.id),activity,summary].filter(Boolean))].join("\n")}
          </div>}
        </li>
      })}
    </ul>}
  </div>
}
