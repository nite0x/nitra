import {hostCapabilities} from "@/shared/lib/host-capabilities"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Activity } from "lucide-react"
import { redactExecution } from "@/entities/conversations/execution"
import type { OpenRunResource, RunFocus } from "@/core/page-protocol"
import { uiText as t } from "@/shared/i18n"
import { LoadingState } from "@/shared/ui/feedback/loading-state"
import { Button } from "@/shared/ui/primitives/button"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/primitives/tooltip"
import { RunCenterPopover, useRunPreview } from "./popover"
import { Board } from "./board"
import { groupKey } from "./board-model"
import { BotDock } from "./bot"
import { InternalTrees } from "./internal-tree"
import { projectCards, relations } from "./relations"
import { type Controls, type Panel, request } from "./common"
import { Inspector } from "./detail"
import { useRuns } from "./feed"
import { activeServiceCount, done, envKey, keyOf, pending, phase, projectKey, type Run } from "./model"
import { inScope, matches, moved, noFilters, ordered, usePreferences, type Preferences, type Scope } from "./preferences"
import { updateRun } from "./state"
import { pinTarget, useBoardRows } from "./lifecycle"
import { Toolbar } from "./toolbar"

type Props = {
  side?: "left"|"right"|"bottom"|"top"
  navigate: OpenRunResource
  target: HTMLElement | null
}

export function RunCenter({navigate,target,side}: Props) {
  const open = !!target
  const [stack, setStack] = useState("")
  const [jump, setJump] = useState<Run>()
  const references = useState<Run[]>([])
  const [hidden, setHidden] = useState<Run>()
  const [saved, update, prefError] = usePreferences()
  const [scope, setScope] = useState<Scope>("all")
  const [search, find] = useState("")
  const [selected, select] = useState("")
  const [expanded, expand] = useState("")
  const [panel, show] = useState<Panel>()
  const [tail, setTail] = useState("")
  const [history, setHistory] = useState(false)
  const [problem, report] = useState("")
  const container = useRef<HTMLDivElement>(null)
  // Floating navigation can snap to either edge. Only reserve its overlap
  // in this workspace, including when the user moves it while monitoring.
  useLayoutEffect(() => {
    const area = container.current
    const toolbar = document.querySelector<HTMLElement>(".floating-toolbar")
    if (!target || !area || !toolbar || side === "bottom" || target.id === "runsPage") return
    const fit = () => {
      if (toolbar.hasAttribute("data-dragging")) return
      if (toolbar.hasAttribute("data-horizontal") || !document.body.hasAttribute("data-avoid-toolbar")) {
        area.style.paddingLeft = area.style.paddingRight = ""
        return
      }
      const rail = toolbar.getBoundingClientRect()
      const pane = target.getBoundingClientRect()
      const left = rail.left < pane.left + pane.width/2
      const inset = left ? rail.right - pane.left : pane.right - rail.left
      area.style.paddingLeft = left && inset > 0 ? `${inset + 4}px` : ""
      area.style.paddingRight = !left && inset > 0 ? `${inset + 4}px` : ""
    }
    const changes = new MutationObserver(fit)
    changes.observe(document.body,{attributes:true,attributeFilter:["data-avoid-toolbar"]})
    changes.observe(toolbar,{attributes:true,attributeFilter:["style","data-dragging"]})
    const size = new ResizeObserver(fit)
    size.observe(target)
    size.observe(toolbar)
    fit()
    return () => {
      size.disconnect()
      changes.disconnect()
      area.style.paddingLeft = area.style.paddingRight = ""
    }
  }, [target,side])
  const scroll = useRef(0)
  const restore = useRef("")
  const preview = useRunPreview(open)
  const feed = useRuns(open || preview.open, open ? tail : preview.decision?.key || "", open && history)
  const {refresh,notice,away} = feed
  const rows = useBoardRows(feed.rows, open ? tail : "", open && side ? selected : "")
  // The layout owns order and synthetic group pins. Each agent receipt owns
  // its own pin. Import pre-lifecycle agent keys even when already expired.
  const migrating = useRef(new Set<string>())
  const latest = useRef(saved)
  latest.current = saved
  useEffect(() => {
    for (const key of saved.pins) {
      const target = pinTarget(key)
      if (!target || !feed.supportsState(target.environment) || migrating.current.has(key)) continue
      migrating.current.add(key)
      void updateRun(target,"pin").then(() => {
        const current = latest.current
        if (!current.pins.includes(key)) return
        const patch = {pins:current.pins.filter(id => id !== key),pinOrder:current.pinOrder || current.pins}
        latest.current = {...current,...patch}
        update(patch)
        refresh()
      }).catch(error => report(redactExecution(String(error))))
    }
  },[saved,feed,refresh,update])
  const activePins = new Set([...saved.pins,...rows.filter(row => row.pinned_at).map(keyOf)])
  const prefs = {...saved,pins:[...new Set([...(saved.pinOrder || []).filter(key => activePins.has(key)),...activePins])]}
  const savePins = (pins:string[]) => {
    const local = pins.filter(key => {
      const agent = pinTarget(key)
      return !agent || !feed.supportsState(agent.environment)
    })
    update({pins:local,pinOrder:pins})
  }
  const requestRow = preview.decision && rows.find(row => keyOf(row) === preview.decision?.key)
  const previewKey = requestRow && pending(requestRow) && requestRow.request_id === preview.decision?.request ? keyOf(requestRow) : ""
  useEffect(() => {
    if (!previewKey && preview.decision) preview.setDecision(undefined)
  }, [previewKey,preview.decision,preview.setDecision])
  const order = ordered(rows,prefs,Math.floor(Date.now()/1000))
  const term = search.trim().toLowerCase()
  const range = order.filter(row => matches(row,prefs,term))
  const visible = range.filter(row => (!prefs.detail || prefs.detail === phase(row)) && inScope(row,scope,away))
  const {groups,membership} = relations(order)
  const sortCards = (items:Run[]) => ordered(projectCards(items,membership),prefs,Math.floor(Date.now()/1000))
  const cards = groups.length ? sortCards(visible) : visible
  const locate = (row:Run,reset=false) => {
    const id = keyOf(row)
    if (!rows.some(item => keyOf(item) === id)) {report(t("运行已结束或不可用"));setHidden(undefined);return}
    if (!reset && !visible.some(item => keyOf(item) === id)) { setHidden(row); return }
    const group = membership.get(id)
    const bucket = groupKey(group?.anchor || row,prefs)
    if (reset) {find("");setScope("all")}
    if (reset || prefs.folded.includes(bucket)) update({...(reset ? noFilters : {}),folded:prefs.folded.filter(key => key !== bucket)})
    setHidden(undefined)
    select(id)
    setStack(group?.key || "")
    setJump({...row})
  }
  const drawer = !!panel && panel !== "services" && panel !== "history"
  const current = drawer ? feed.rows.find(row => keyOf(row) === selected) || rows.find(row => keyOf(row) === selected) : undefined
  const detail = drawer ? selected : expanded
  const filterKey = JSON.stringify([prefs.project,prefs.env,prefs.agent,prefs.detail,scope,term])
  const error = [feed.error,prefError,problem].filter(Boolean).join(" · ")

  useEffect(() => {
    setTail(detail)
  }, [detail])
  const owner = useRef<string | undefined>(undefined)
  const decision = rows.find(row => keyOf(row) === expanded && (visible.includes(row) ||
    membership.get(expanded)?.parent === row && cards.some(card => keyOf(card) === expanded)))
  const requestID = decision?.request_id
  useEffect(() => {
    if (!expanded) return
    if (!decision || !pending(decision) || requestID !== owner.current) expand("")
  }, [decision,expanded,requestID])

  const close = useCallback(() => {
    show(undefined)
    setHistory(false)
    report("")
  }, [])
  const {open:previewing, close:dismissPreview} = preview
  const controls = useMemo<Controls>(() => {
    const go: Controls["go"] = (row,snapshot) => {
      dismissPreview()
      setJump(undefined)
      restore.current = keyOf(row)
      select(restore.current)
      close()
      expand("")
      navigate({...snapshot,environment:row.environment})
    }
    const openConversation = (row: Run, intent?: RunFocus["intent"], edge?: RunFocus["edge"]) => {
      if (!row.session) return
      dismissPreview()
      setJump(undefined)
      restore.current = keyOf(row)
      select(restore.current)
      close()
      expand("")
      const destination = row.kind === "agent" ? {
        environment: row.environment, session: row.session, run: row.id, turn: row.turn_id,
        request: row.request_id, edge, preview:previewing,
        intent: intent || (row.historical || done(row.status) && !row.request_id ? "result" : "active"),
      } satisfies RunFocus : undefined
      navigate({route:"/sessions", environment:row.environment, title:row.session_name || row.title,
        conversation:{scope:{kind:"all"}, selected:row.session, pane:"detail"}}, destination)
    }
    return {
      refresh, go,
      history:() => {setHistory(false);show("history")},
      change:async (items,action,attention) => {
        report("")
        // Bound outstanding mutations to avoid starving the event stream.
        for (let i=0; i<items.length; i+=6) {
          await Promise.all(items.slice(i,i+6).map(row => updateRun(row,action,attention)
            .catch(error => report(redactExecution(String(error))))))
        }
        refresh()
      },
      conversation: row => openConversation(row, row.historical ? "continue" : undefined),
      split: !hostCapabilities.splitPanes ? undefined : (row,edge) => openConversation(row,undefined,edge),
      select:(row,panel="overview") => {
        if (row.kind === "agent" && row.session && ["overview","conversation","review","steps"].includes(panel)) {
          openConversation(row, panel === "review" ? "review" : panel === "steps" ? "details" : undefined)
          return
        }
        report("")
        select(keyOf(row))
        expand("")
        show(panel)
        if (previewing) {
          dismissPreview()
          navigate({route:"/runs",environment:"local"})
        }
        setHistory(!!row.historical && row.kind !== "agent")
      },
      preview:(row,port) => {
        if (!row.ports?.includes(port) || row.environment !== "local" || !Number.isInteger(port) ||
          port < 1 || port > 65535) return
        const url = "http://localhost:" + port
        if (!row.session) window.open(url,"_blank","noopener,noreferrer")
        else void request("/api/sessions/"+encodeURIComponent(row.session)+"/open-link",{
          environment:row.environment, method:"POST", body:JSON.stringify({url}),
        }).catch(error => report(redactExecution(String(error))))
      },
    }
  }, [close,navigate,refresh,previewing,dismissPreview])
  const choose = (scope:Scope) => {
    setScope(scope)
    expand("")
    if (prefs.detail) update({detail:""})
  }
  const configure = (patch:Partial<Preferences>) => {
    if (patch.detail !== undefined) setScope("all")
    update(patch)
  }
  const pin = (row:Run) => {
    const id = keyOf(row)
    const pins = prefs.pins.includes(id) ? prefs.pins.filter(key => key !== id) : [id,...prefs.pins]
    if (row.kind === "agent" && row.session && feed.supportsState(row.environment)) {
      void updateRun(row,row.pinned_at ? "unpin" : "pin").then(() => {
        const order = (latest.current.pinOrder || latest.current.pins).filter(key => key !== id)
        update({pinOrder:row.pinned_at ? order : [id,...order]})
        refresh()
      }).catch(error => report(redactExecution(String(error))))
    } else savePins(pins)
    const group = groupKey(row,{...prefs,pins})
    if (prefs.folded.includes(group)) update({folded:prefs.folded.filter(key => key !== group)})
  }
  const move = (from:Run,to:Run) => {
    const a = keyOf(from), b = keyOf(to)
    const pinned = prefs.pins.includes(a)
    const group = groupKey(from,prefs)
    if (a === b || pinned !== prefs.pins.includes(b) || group !== groupKey(to,prefs)) return
    const ids = cards.filter(r => groupKey(r,prefs) === group && pinned === prefs.pins.includes(keyOf(r))).map(keyOf)
    if (pinned) savePins(moved(prefs.pins,ids,a,b))
    else {
      const all = sortCards(order).map(keyOf)
      const manual = prefs.sort === "manual" ? [...new Set([...prefs.manual,...all])] : all
      update({sort:"manual", manual:moved(manual,ids,a,b)})
    }
  }
  const newTask = () => {
    const source = rows.find(r => prefs.project ? projectKey(r) === prefs.project : envKey(r) === prefs.env)
    const environment = source?.environment || "local"
    const project = prefs.project && source?.project_id
    navigate({route:"/sessions",environment,title:t("新建对话"),conversation:{
      scope:project ? {kind:"project", id:project,environment} : {kind:"all"},
      selected:null, creating:true, pane:"detail",draftExecution:source?.cloud_environment ? "cloud":"local",
    }})
  }
  const previous = useRef(filterKey)
  useLayoutEffect(() => {
    if (previous.current !== filterKey) scroll.current = 0
    previous.current = filterKey
    const area = target?.querySelector<HTMLElement>(".rc-scroll")
    if (!open || !area) return
    area.scrollTop = scroll.current
    const row = Array.from(area.querySelectorAll<HTMLElement>(".rc-row")).find(el => el.dataset.key === restore.current)
    if (row) {
      row.focus({preventScroll:true})
      row.scrollIntoView({block:"nearest"})
      restore.current = ""
    }
    const save = () => { scroll.current = area.scrollTop }
    area.addEventListener("scroll", save)
    return () => area.removeEventListener("scroll", save)
  }, [open,filterKey,target])

  const failures = rows.filter(row => phase(row)==="failed").length
  const waiting = rows.filter(pending).length
  const running = rows.filter(row => phase(row) === "running").length
  const title = t("运行中心")
  const dockLabel = feed.loaded ? [title,t("{0} 个运行中",running),t("待处理")+" "+waiting,t("失败")+" "+failures].join(" · ") : title
  const launch = () => {
    dismissPreview()
    navigate({route:"/runs",environment:"local"})
  }
  return <>
    <TooltipProvider delayDuration={450}>
      <Tooltip>
        <RunCenterPopover preview={preview} rows={rows} running={running} launch={launch}
          loaded={feed.loaded} error={feed.error} anchor={<TooltipTrigger asChild>
          <button type="button" className="window-utility-button rc-dock" aria-label={dockLabel}
            data-view="runs" data-status={failures ? "failed" : waiting ? "waiting" : undefined}
            aria-expanded={previewing} aria-current={open ? "page" : undefined} onClick={launch}
            onPointerEnter={preview.enter} onPointerLeave={preview.leave} onPointerDown={dismissPreview}>
            <Activity aria-hidden="true"/>
            {side === "bottom" && <span className="window-nav-label">{title}</span>}
            {running > 0 && <span aria-hidden="true">{running}</span>}
          </button>
        </TooltipTrigger>}>
          {items => <Board preview reveal={row => {locate(row,true);launch()}} rows={items} preferences={{...prefs,size:"small",group:"none",folded:[]}}
            selected="" controls={controls} update={configure} pin={pin} move={move} expanded={previewKey}
            expand={key => preview.setDecision(key ? {key,request:items.find(row => keyOf(row) === key)?.request_id} : undefined)}/>}
        </RunCenterPopover>
        {!previewing && <TooltipContent side={side} className="window-header-tooltip">{dockLabel}</TooltipContent>}
      </Tooltip>
    </TooltipProvider>
    {hostCapabilities.desktopNotices && !open && notice && createPortal(<div role="status" className="rc-toast shadcn-scope">
      <button type="button" onClick={() => {
        feed.dismiss()
        const row = feed.rows.find(value => keyOf(value) === notice.key)
        if (row?.kind === "agent" && row.session) controls.select(row, "conversation")
        else {
          select(notice.key)
          show(row ? "overview" : "history")
          setHistory(false)
          navigate({route:"/runs",environment:"local"})
        }
      }}>{notice.text} ↗</button>
    </div>,document.body)}
    <InternalTrees rows={rows}>
    {target && createPortal(
      <div className="rc-center" ref={container}>
        <Toolbar services={activeServiceCount(feed.rows)} rows={rows} range={range} count={visible.length} prefs={prefs} update={configure}
          search={search} find={find} scope={scope} choose={choose} away={away}
          clear={() => {feed.clear();choose("all")}} start={newTask}
          show={panel => {setHistory(panel==="services");show(panel)}}/>
        {error && <div role="alert" className="rc-error">{error}
          <Button variant="ghost" size="xs" onClick={() => {report("");refresh()}}>{t("刷新")}</Button>
        </div>}
        {!feed.loaded && !feed.error && <LoadingState className="rc-empty">{t("加载中…")}</LoadingState>}
        {feed.loaded && !visible.length && !feed.error && <div className="rc-empty">
          {rows.length ? t("没有匹配的任务") : t("暂无运行记录")}
          {!!rows.length && <Button variant="ghost" size="sm" onClick={() => {
            update(noFilters); find(""); setScope("all")
          }}>{t("查看全部任务")}</Button>}
        </div>}
        {hidden && <div className="rc-error" role="status">{t("筛选已隐藏目标")}
          <Button size="xs" onClick={() => locate(hidden,true)}>{t("清除筛选并定位")}</Button>
          <Button size="xs" variant="ghost" onClick={() => setHidden(undefined)}>{t("关闭")}</Button>
        </div>}
        <BotDock references={references} rows={rows} groups={groups} locate={locate} navigate={navigate} refresh={refresh}>
        <Board rows={cards} matches={visible} stacks={groups} stack={stack} setStack={setStack} jump={jump} preferences={prefs} selected={selected}
          controls={controls} update={configure} move={move} pin={pin} expanded={expanded}
          expand={key => {
            owner.current = visible.find(r => keyOf(r) === key)?.request_id
            expand(key)
            if (key) select(key)
          }}/>
        </BotDock>
        {panel && <Inspector environments={feed.environments} rows={feed.rows} row={current} panel={panel} controls={controls}
          loading={feed.loading || tail !== detail} error={current ? feed.sourceError(current) : feed.error} close={close}/>}
        {notice && <div className="rc-notice" role="status">{notice.text}</div>}
      </div>,target)}
    </InternalTrees>
  </>
}
