import {Mail, MailOpen, MessageSquare, Pin, PinOff} from "lucide-react"
import {useEffect, useRef, useState} from "react"
import {redactExecution} from "@/entities/conversations/execution"
import {uiText as t} from "@/shared/i18n"
import {IconButton} from "@/shared/ui/actions/button"
import {SearchField} from "@/shared/ui/forms/search-field"
import {NativeSelect} from "@/shared/ui/primitives/native-select"
import {Button} from "@/shared/ui/primitives/button"
import {Mark, request, type Controls} from "./common"
import {agentName,elapsed,keyOf,projectName,stateName,type Run} from "./model"
import {updateRun} from "./state"

type Environment = {id:string;name:string}
type Page = {rows:Run[];next:string}
type Source = {env:Environment; buffer:Run[]; cursor?:string; error?:string}
// Restore a short scrollback without eagerly reloading thousands of rows.
const restoreLimit = 120
const saved = {search:"",filter:"all",scroll:0,count:40}

function dateGroup(end:number,now:Date) {
  if (!end) return t("更早")
  const date = new Date(end*1000)
  const midnight = (d:Date) => Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())
  const days = (midnight(now)-midnight(date))/86400000
  return days<=0?t("今天"):days===1?t("昨天"):days<7?t("最近7天"):t("更早")
}

// Each connected environment owns a cursor. Merge their ordered buffers,
// refilling an exhausted source before consuming any older records.
async function nextPage(sources:Source[],q:string,filter:string,signal:AbortSignal,count:number) {
  const items:Run[]=[]
  while (items.length<count) {
    await Promise.all(sources.map(async source=>{
      if(source.buffer.length || source.cursor==="") return
      const params=new URLSearchParams({q,filter,cursor:source.cursor||""})
      const {id,name}=source.env
      try {
        const page=await request<Page>("/api/runs/history?"+params,{
          environment:id,signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),cache:"no-store",
        })
        source.buffer=page.rows.map(row=>({...row,environment:id,environment_name:name}))
        source.cursor=page.next||""
      } catch(error) {
        if(signal.aborted) throw error
        source.cursor=""
        source.error=redactExecution(name+" · "+String(error))
      }
    }))
    const source=sources.filter(s=>s.buffer.length).sort((a,b)=>(b.buffer[0].ended||0)-(a.buffer[0].ended||0))[0]
    const row=source?.buffer.shift()
    if (!row) break
    items.push(row)
  }
  return items
}

export function History({environments,controls}:{environments:Environment[];controls:Controls}) {
  const [search,setSearch]=useState(saved.search)
  const [filter,setFilter]=useState(saved.filter)
  const [rows,setRows]=useState<Run[]>([])
  const [error,report]=useState("")
  const [loading,setLoading]=useState(true)
  const [more,setMore]=useState(false)
  const [revision,refresh]=useState(0)
  const [busy,setBusy]=useState("")
  const load=useRef<()=>void>(()=>{})
  const list=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    const changed=()=>refresh(n=>n+1)
    window.addEventListener("workhub:runs-changed",changed)
    window.addEventListener("workhub:run-unread",changed)
    window.addEventListener("focus",changed)
    return ()=>{
      window.removeEventListener("workhub:runs-changed",changed)
      window.removeEventListener("workhub:run-unread",changed)
      window.removeEventListener("focus",changed)
    }
  },[])
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision invalidates the entire cursor generation
  useEffect(()=>{
    const controller=new AbortController()
    const sources:Source[]=environments.map(env=>({env,buffer:[]}))
    const {signal}=controller
    let pending=false
    let first=true
    if (saved.search!==search || saved.filter!==filter) {
      Object.assign(saved,{search,filter,count:40,scroll:0})
      setRows([])
    }
    setLoading(true)
    report("")
    const fetchRows=async()=>{
      if (pending || signal.aborted) return
      pending=true
      setLoading(true)
      try{
        const page=await nextPage(sources,search,filter,signal,first?Math.min(restoreLimit,saved.count):40)
        if (signal.aborted) return
        report(sources.map(s=>s.error).filter(Boolean).join(" · "))
        const reset=first
        first=false
        setRows(old=>[...new Map([...(reset?[]:old),...page].map(row=>[keyOf(row),row])).values()])
        saved.count=reset?Math.max(40,page.length):saved.count+page.length
        setMore(sources.some(s=>s.buffer.length || s.cursor))
        if(reset) requestAnimationFrame(()=>{if(!signal.aborted && list.current) list.current.scrollTop=saved.scroll})
      } catch(e){
        if(!signal.aborted){report(redactExecution(String(e)));setMore(false)}
      } finally {
        pending=false
        if(!signal.aborted) setLoading(false)
      }
    }
    load.current=fetchRows
    const timer=window.setTimeout(fetchRows,200)
    return ()=>{controller.abort();clearTimeout(timer)}
  },[search,filter,environments,revision])
  async function act(row:Run,action:string){
    setBusy(keyOf(row))
    try {await updateRun(row,action)}
    catch(e){report(redactExecution(String(e)))}
    finally{setBusy("")}
  }
  const now=new Date()
  const labels={all:t("全部"),unread:t("未读"),completed:t("已完成"),failed:t("执行失败"),stopped:t("已停止")}
  return <section className="rc-history">
    <div className="rc-history-search">
      <SearchField label={t("搜索历史")} placeholder={t("搜索任务、对话或项目")} value={search} onChange={setSearch}/>
      <NativeSelect size="sm" aria-label={t("筛选运行历史")} value={filter} onChange={event=>setFilter(event.target.value)}>
        {Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </NativeSelect>
    </div>
    {error && <p role="alert">{error} <Button size="xs" onClick={()=>refresh(n=>n+1)}>{t("重试")}</Button></p>}
    <div className="rc-history-list" ref={list} onScroll={event=>{
      const el=event.currentTarget
      saved.scroll=el.scrollTop
      if(more && !loading && el.scrollHeight-el.scrollTop-el.clientHeight<120) load.current()
    }}>
      {rows.map((row,index)=>{
        const group=dateGroup(row.ended||0,now)
        const stamp=row.ended?new Date(row.ended*1000):null
        const key=keyOf(row)
        return <div key={key}>
          {(!index || group!==dateGroup(rows[index-1].ended||0,now)) && <h3>{group}</h3>}
          <div className="rc-history-entry" data-run-id={row.id}>
            <button type="button" onClick={()=>controls.select(row,"steps")} title={t("查看执行详情")}>
              <strong>{row.unread && <i role="img" aria-label={t("未读")}/>}<span>{row.title||row.session_name||agentName(row)}</span>
                {stamp && <time title={stamp.toLocaleString()}>{stamp.toLocaleString(undefined,{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit"})}</time>}
              </strong>
              <small><Mark row={row}/><span>{[agentName(row),projectName(row),environments.length>1&&row.environment_name,elapsed(row,0)].filter(Boolean).join(" · ")}</span>
                {row.review==="accepted"?t("已验收"):stateName(row.status)}
              </small>
            </button>
            <div className="rc-history-actions">
              {!row.read_only && <>
                <IconButton size="icon-sm" disabled={busy===key} label={row.unread?t("标记为已读"):t("标记为未读")} onClick={()=>act(row,row.unread?"read":"unread")}>{row.unread?<MailOpen/>:<Mail/>}</IconButton>
                <IconButton size="icon-sm" disabled={busy===key} label={row.pinned_at?t("取消固定"):t("固定到运行中心")} onClick={()=>act(row,row.pinned_at?"unpin":"pin")}>{row.pinned_at?<PinOff/>:<Pin/>}</IconButton>
              </>}
              <IconButton size="icon-sm" label={t("继续对话")} onClick={()=>controls.conversation(row)}><MessageSquare/></IconButton>
            </div>
          </div>
        </div>
      })}
      {loading?<p className="rc-empty">{t("加载中…")}</p>:more?<Button variant="ghost" size="sm" onClick={()=>load.current()}>{t("加载更多")}</Button>:
        !error && !rows.length && <p className="rc-empty">{search?t("没有匹配的历史任务"):t("暂无运行历史")}</p>}
    </div>
  </section>
}
