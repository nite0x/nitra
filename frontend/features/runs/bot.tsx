import {hostCapabilities} from "@/shared/lib/host-capabilities"
import {Bot, ChevronDown, X} from "lucide-react"
import {createContext, type Dispatch, type SetStateAction, type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState} from "react"
import type {AssistantHostContext, OpenRunResource} from "@/core/page-protocol"
import {uiText as t} from "@/shared/i18n"
import {conversationEnvironmentKey} from "@/shared/lib/workspace-identity"
import {IconButton} from "@/shared/ui/actions/button"
import {Button} from "@/shared/ui/primitives/button"
import {changeSelection, independent, recipientKey, references} from "./bot-delivery"
import {Forward} from "./bot-forward"
import {token} from "./common"
import {envName, projectName, type Run} from "./model"
import type {RunGroup} from "./relations"
import "./bot.css"

export const RunAssistant = createContext<{
  renderAssistantPage: (host:HTMLElement, context:AssistantHostContext) => void
  unmountAssistantPage: (host:HTMLElement) => void
} | null>(null)

type Selection = {
  selected: (row:Run) => boolean
  toggle: (rows:Run[]) => void
  summary: (rows:Run[]) => void
}

const RunBot = createContext<Selection | null>(null)
export function useRunBot() {
  return useContext(RunBot)
}

type Props = {
  references: [Run[],Dispatch<SetStateAction<Run[]>>]
  rows: Run[]
  groups: RunGroup[]
  navigate: OpenRunResource
  locate: (row:Run) => void
  refresh: () => void
  children: ReactNode
}

function tags(groups:RunGroup[], selected:Run[]) {
  const remaining = new Map(selected.map(row => [recipientKey(row),row]))
  const items = []
  for (const group of groups) {
    if (!group.children.length || !group.children.every(row => remaining.has(recipientKey(row)))) continue
    items.push({key:group.key,label:`${group.title} (${group.children.length})`,rows:group.children})
    for (const row of group.children) remaining.delete(recipientKey(row))
  }
  for (const [key,row] of remaining) items.push({key,label:row.title,rows:[row]})
  return items
}

type Summary = NonNullable<AssistantHostContext["runQuery"]>["summary"]

export function BotDock(props:Props) {
  return !hostCapabilities.assistant ? props.children : <AssistantDock {...props}/>
}

function AssistantDock({references:selectionState,rows,groups,navigate,locate,refresh,children}:Props) {
  const bridge = useContext(RunAssistant)
  const host = useRef<HTMLDivElement>(null)
  const launch = useRef<HTMLButtonElement>(null)
  const [open,show] = useState(false)
  const [forward,direct] = useState(false)
  const [busy,lock] = useState(false)
  const [selected,select] = selectionState
  const [summary,summarize] = useState<Summary>()
  const current = useRef({rows,selected,navigate,locate,refresh})
  useLayoutEffect(() => {current.current = {rows,selected,navigate,locate,refresh}})
  const selection = useMemo<Selection>(() => {
    const keys = new Set(selected.map(recipientKey))
    return {
      selected: row => keys.has(recipientKey(row)),
      toggle: targets => {
        if (busy) return
        select(previous => changeSelection(previous,targets))
        show(true)
      },
      summary: targets => {
        if (busy || summary) return
        const list = targets.filter(independent)
        if (!list.length) return
        select(list)
        direct(false)
        show(true)
        summarize({text:`${t("汇总所选对话的进展、异常与待处理事项。")}\n${references(list)}`,consume:() => summarize(undefined)})
      },
    }
  }, [selected,busy,summary,select])
  const active = open && !forward
  const onDispatch = useMemo(() => () => current.current.refresh(),[])
  const context = useMemo<AssistantHostContext>(() => ({
    active, csrfToken:token, runQuery:{references:() => references(current.current.selected),summary},
    openPage: ({snapshot}) => current.current.navigate(snapshot),
    openSession: (session,environment="local",run) => {
      const target = current.current.rows.find(row => row.kind === "agent" && row.session === session &&
        row.environment === environment && (!run || row.id === run))
      if (target) current.current.locate(target)
      else current.current.navigate({route:"/sessions",environment,title:t("对话"),
        conversation:{scope:{kind:"all"},selected:conversationEnvironmentKey(environment,session),pane:"detail"}})
    },
    openProject: (id,directory,environment="local") => current.current.navigate({
      route:`/projects/${encodeURIComponent(id)}${directory ? `?directory=${encodeURIComponent(directory)}` : ""}`,environment,
    }),
    openTask: id => current.current.navigate({route:`/tasks/${encodeURIComponent(id)}`,environment:"local"}),
    onDispatch,
  }),[active,summary,onDispatch])
  useEffect(() => {
    const node = host.current
    if (!node || !bridge) return
    return () => queueMicrotask(() => {
      if (!node.isConnected) bridge.unmountAssistantPage(node)
    })
  },[bridge])
  useEffect(() => {
    if (host.current) bridge?.renderAssistantPage(host.current,context)
  },[bridge,context])
  const restoreFocus = useRef(false)
  useLayoutEffect(() => {
    if (!open && restoreFocus.current) {
      restoreFocus.current = false
      launch.current?.focus({preventScroll:true})
    }
  },[open])
  const minimize = () => {
    restoreFocus.current = true
    show(false)
  }
  const currentRows = new Map(rows.map(row => [recipientKey(row),row]))
  const refs = selected.map(row => currentRows.get(recipientKey(row)) || row)
  return <RunBot.Provider value={selection}>
    {children}
    <div className="rc-bot" data-open={open}>
      {!open && <Button size="sm" variant="outline" ref={launch} className="rc-bot-launch"
        aria-expanded={open} onClick={() => show(true)}>
        <Bot/> Nitra Bot{!!selected.length && <span>{selected.length}</span>}
      </Button>}
      <section hidden={!open} aria-label="Nitra Bot">
        <div className="rc-bot-tabs">
          <Button size="xs" variant={forward ? "ghost" : "secondary"} aria-pressed={!forward} onClick={() => direct(false)}>
            <Bot/>{t("询问 Bot")}
          </Button>
          <Button size="xs" variant={forward ? "secondary" : "ghost"} aria-pressed={forward}
            disabled={!selected.length && !forward} onClick={() => direct(true)}>
            {selected.length > 1 ? t("批量转发") : t("直接回复 Agent")}
          </Button>
          {!!refs.length && <Button variant="ghost" size="xs" disabled={busy} onClick={() => select([])}>{t("清空")} ({refs.length})</Button>}
          {open && <IconButton className="rc-bot-minimize" size="icon-xs" label={t("收起 Bot")} onClick={minimize}><ChevronDown/></IconButton>}
        </div>
        {!!refs.length && <div className="rc-bot-tags">
          {tags(groups,refs).map(item => {
            const row = item.rows[0]
            const connected = currentRows.has(recipientKey(row))
            return <span key={item.key}>
              <Button size="xs" variant="ghost" disabled={!connected} onClick={() => locate(row)}
                title={item.rows.map(row => [row.title,projectName(row),envName(row),row.session].join(" · ")).join("\n")}>
                <span className="rc-clip">{item.label}{!connected && ` · ${t("运行已变化或不可用")}`}</span>
              </Button>
              <IconButton size="icon-xs" label={t("移除引用 {0}",item.label)} disabled={busy}
                onClick={() => selection.toggle(item.rows)}><X/></IconButton>
            </span>
          })}
        </div>}
        <div className="assistant-page-root rc-bot-page" hidden={forward} ref={host}/>
        <div hidden={!forward} className="rc-bot-direct">
          <Forward selected={refs} rows={rows} refresh={refresh} lock={lock}/>
        </div>
      </section>
    </div>
  </RunBot.Provider>
}
