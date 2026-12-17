import {RunCenterPopover,useRunPreview} from "./popover"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Activity } from "lucide-react"
import type { PageSnapshot } from "@/core/page-protocol"
import { uiText as t } from "@/shared/i18n"
import { LoadingState } from "@/shared/ui/feedback/loading-state"
import { Button } from "@/shared/ui/primitives/button"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/primitives/tooltip"
import { Board } from "./board"
import { groupKey } from "./board-model"
import { Canvas } from "./canvas"
import { type Controls, type Panel, request } from "./common"
import { Inspector } from "./detail"
import { useRuns } from "./feed"
import { ListView } from "./list"
import { boardRows, service, envKey, failed, keyOf, pending, phase, projectKey, type Run } from "./model"
import { inScope, matches, moved, noFilters, ordered, usePreferences, type Preferences, type Scope } from "./preferences"
import { Toolbar } from "./toolbar"

type Props = {
  side?: "left"|"right"|"bottom"|"top"
  navigate: (s:PageSnapshot) => void
  target: HTMLElement | null
}

// The feed can include expanded records for a selected run. Keep review
// payloads out of the board even when switching back from a detailed view.
function cardRow(row: Run): Run {
  if (phase(row) !== "review") return row
  return {...row, summary: undefined, files: undefined, steps: undefined, children: undefined, entries: undefined}
}

export function RunCenter({navigate,target,side}: Props) {
  const open = !!target
  const [view, switchView] = useState<"board"|"canvas"|"list">("board")
  const [prefs, update, prefError] = usePreferences()
  const [scope, setScope] = useState<Scope>("all")
  const [search, find] = useState("")
  const [selected, select] = useState("")
  const [expanded, expand] = useState("")
  const [panel, show] = useState<Panel>()
  const [conversation, setConversation] = useState<Run>()
  const [tail, setTail] = useState("")
  const [history, setHistory] = useState(false)
  const [problem, report] = useState("")
  const container = useRef<HTMLDivElement>(null)
  // Floating navigation can snap to either edge. Only reserve its overlap
  // in this workspace, including when the user moves it while monitoring.
  useLayoutEffect(() => {
    const area = container.current
    const toolbar = document.querySelector<HTMLElement>(".floating-toolbar")
    if (!target || !area || !toolbar) return
    const fit = () => {
      if (toolbar.hasAttribute("data-dragging")) return
      const rail = toolbar.getBoundingClientRect()
      const pane = target.getBoundingClientRect()
      const left = rail.left < pane.left + pane.width/2
      const inset = left ? rail.right - pane.left : pane.right - rail.left
      area.style.paddingLeft = left && inset > 0 ? inset + 4 + "px" : ""
      area.style.paddingRight = !left && inset > 0 ? inset + 4 + "px" : ""
    }
    const changes = new MutationObserver(fit)
    changes.observe(toolbar,{attributes:true,attributeFilter:["style","data-dragging"]})
    const size = new ResizeObserver(fit)
    size.observe(target)
    fit()
    return () => {
      size.disconnect()
      changes.disconnect()
      area.style.paddingLeft = area.style.paddingRight = ""
    }
  }, [target])
  const scroll = useRef(0)
  const restore = useRef("")
  const feed = useRuns(open, open ? tail : "", open && history)
  const {refresh,notice,away} = feed
  const allRows = feed.rows.filter(row => !row.historical)
  const rows = boardRows(allRows)
  const order = ordered(rows,prefs,Math.floor(Date.now()/1000))
  const term = search.trim().toLowerCase()
  const range = order.filter(row => matches(row,prefs,term))
  const visible = range.filter(row => (!prefs.detail || prefs.detail === phase(row)) && inScope(row,scope,away))
  const focused = visible.find(row => keyOf(row) === selected) || visible.find(pending) || visible[0]
  const drawer = !!panel && panel !== "services" && panel !== "history"
  const current = drawer ? feed.rows.find(row => keyOf(row) === selected) : undefined
  const detail = conversation ? "" : drawer ? selected : view === "canvas" && focused ? keyOf(focused) : expanded
  const filterKey = JSON.stringify([prefs.project,prefs.env,prefs.agent,prefs.detail,scope,term])
  const error = [feed.error,prefError,problem].filter(Boolean).join(" · ")

  useEffect(() => {
    if (view !== "list") setTail(detail)
  }, [view,detail])
  const owner = useRef<string | undefined>(undefined)
  const decision = visible.find(row => keyOf(row) === expanded)
  const requestID = decision?.request_id
  useEffect(() => {
    if (!expanded) return
    if (!decision || !pending(decision) || requestID !== owner.current) expand("")
  }, [decision,expanded,requestID])

  const close = useCallback(() => {
    setConversation(undefined)
    show(undefined)
    setHistory(false)
    report("")
  }, [])
  const controls = useMemo<Controls>(() => {
    const go: Controls["go"] = (row,snapshot) => {
      restore.current = keyOf(row)
      select(restore.current)
      close()
      expand("")
      navigate({...snapshot,environment:row.environment})
    }
    return {
      refresh, go,
      conversation:row => go(row,{route:"/sessions",conversation:{
        scope:{kind:"all"},selected:row.session,pane:"detail",
      }}),
      select:(row,panel="overview") => {
        report("")
        select(keyOf(row))
        expand("")
        setConversation((panel === "review" || panel === "conversation") && row.kind === "agent" && row.session && !row.historical ? row : undefined)
        show(panel)
        setHistory(!!row.historical)
      },
      preview:(row,port) => {
        if (!row.ports?.includes(port) || row.environment !== "local" || !Number.isInteger(port) ||
          port < 1 || port > 65535) return
        const url = "http://localhost:" + port
        if (!row.session) window.open(url,"_blank","noopener,noreferrer")
        else void request("/api/sessions/"+encodeURIComponent(row.session)+"/open-link",{
          environment:row.environment, method:"POST", body:JSON.stringify({url}),
        }).catch(error => report(String(error)))
      },
    }
  }, [close,navigate,refresh])
  const onSelect = useCallback((row:Run) => select(keyOf(row)),[])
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
    const group = groupKey(row,{...prefs,pins})
    update({pins,folded:prefs.folded.filter(key => key !== group)})
  }
  const move = (from:Run,to:Run) => {
    const a = keyOf(from), b = keyOf(to)
    const pinned = prefs.pins.includes(a)
    const group = groupKey(from,prefs)
    if (a === b || pinned !== prefs.pins.includes(b) || group !== groupKey(to,prefs)) return
    const ids = visible.filter(r => groupKey(r,prefs) === group && pinned === prefs.pins.includes(keyOf(r))).map(keyOf)
    if (pinned) update({pins:moved(prefs.pins,ids,a,b)})
    else {
      const all = order.map(keyOf)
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
  const layout = open && view === "board"
  const previous = useRef(filterKey)
  useLayoutEffect(() => {
    if (previous.current !== filterKey) scroll.current = 0
    previous.current = filterKey
    const area = container.current?.querySelector<HTMLElement>(".rc-scroll")
    if (!layout || !area) return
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
  }, [layout,filterKey])

  const failures = rows.filter(row => failed(row.status)).length
  const waiting = rows.filter(row => pending(row) && !failed(row.status)).length
  const running = rows.filter(row => phase(row) === "running").length
  const title = t("运行中心")
  const dockLabel = feed.loaded ? [title,t("{0} 个运行中",running),t("待处理")+" "+waiting,t("失败")+" "+failures].join(" · ") : title
  const preview = useRunPreview(open)
  const previewing = preview.open
  const dismissPreview = preview.close
  const previewKey = preview.decision?.key || ""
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
            aria-current={open ? "page" : undefined} onClick={launch}
            onPointerEnter={preview.enter} onPointerLeave={preview.leave} onPointerDown={dismissPreview}>
            <Activity aria-hidden="true"/>
            {side === "bottom" && <span className="window-nav-label">{title}</span>}
            {running > 0 && <span aria-hidden="true">{running}</span>}
          </button>
        </TooltipTrigger>}>
          {items => <Board rows={items.map(cardRow)} preferences={{...prefs,size:"small",group:"none",folded:[]}}
            selected="" controls={controls} update={configure} pin={pin} move={move} expanded={previewKey}
            expand={key => preview.setDecision(key ? {key,request:items.find(row => keyOf(row) === key)?.request_id} : undefined)}/>}
        </RunCenterPopover>
        {!previewing && <TooltipContent side={side} className="window-header-tooltip">{dockLabel}</TooltipContent>}
      </Tooltip>
    </TooltipProvider>
    {!open && notice && createPortal(<div role="status" className="rc-toast shadcn-scope">
      <button type="button" onClick={() => {
        select(notice.key)
        switchView("board")
        setConversation(undefined)
        show("overview")
        navigate({route:"/runs",environment:"local"})
      }}>{notice.text} ↗</button>
    </div>,document.body)}
    {target && createPortal(
      <div className="rc-center" ref={container}>
        {view === "list" ? <ListView navigate={navigate} rows={allRows} loaded={feed.loaded} error={error}
          away={away} clear={feed.clear} select={select} selected={selected} setTail={setTail} refresh={refresh}
          cards={() => {restore.current = selected;switchView("board")}}/> :
          <>
            <Toolbar services={allRows.filter(service).length} rows={rows} range={range} count={visible.length} prefs={prefs} update={configure}
              search={search} find={find} scope={scope} choose={choose} away={away}
              clear={() => {feed.clear();choose("all")}} canvas={view==="canvas"}
              toggle={() => {
                if (view === "canvas") restore.current = selected
                else if (focused) select(keyOf(focused))
                expand("")
                switchView(view === "board" ? "canvas" : "board")
              }} list={() => {expand("");switchView("list")}} start={newTask}
              show={panel => {setConversation(undefined);setHistory(panel==="history");show(panel)}}/>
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
            {view === "board" ? <Board rows={visible.map(cardRow)} preferences={prefs} selected={selected}
              controls={controls} update={configure} move={move} pin={pin} expanded={expanded}
              expand={key => {
                owner.current = visible.find(r => keyOf(r) === key)?.request_id
                expand(key)
                if (key) select(key)
              }}/> : !!visible.length && <Canvas rows={visible} selected={selected}
                onSelect={onSelect} controls={controls} filterKey={filterKey} pins={prefs.pins}/>}
            {panel && <Inspector conversation={conversation} rows={feed.rows} row={current} panel={panel} controls={controls}
              loading={feed.loading || tail !== detail} error={current ? feed.sourceError(current) : feed.error} close={close}/>}
          </>}
        {notice && <div className="rc-notice" role="status">{notice.text}</div>}
      </div>,target)}
  </>
}
