import { CircleAlert, History, LayoutGrid, Network, Plus, Server, SlidersHorizontal, X } from "lucide-react"
import { Popover } from "radix-ui"
import { useEffect, useId } from "react"
import { uiText as t } from "@/shared/i18n"
import { IconButton } from "@/shared/ui/actions/button"
import { FilterGroup } from "@/shared/ui/actions/filter-group"
import { SearchField } from "@/shared/ui/forms/search-field"
import { ResourceListHeader } from "@/shared/ui/layout/resource-list"
import { Button } from "@/shared/ui/primitives/button"
import { NativeSelect } from "@/shared/ui/primitives/native-select"
import { agentName, envKey, envName, failed, projectKey, projectName, type Run } from "./model"
import { defaults, groups, inScope, noFilters, phases, sizes, sorts, type Preferences, type Scope } from "./preferences"

type Props = {
  services: number
  rows: Run[]
  range: Run[]
  count: number
  prefs: Preferences
  update: (patch: Partial<Preferences>) => void
  search: string
  find: (s:string) => void
  scope: Scope
  choose: (scope:Scope) => void
  away: string[]
  clear: () => void
  canvas: boolean
  toggle: () => void
  start: () => void
  show: (panel:"services"|"history") => void
}
function Select<K extends string>({label, value, items, change}:{
  label:string; value:K; items:Record<K,string>; change:(v:K)=>void
}) {
  const id = useId()
  return <label htmlFor={id}>{label}<NativeSelect id={id} size="sm" value={value} onChange={event => {
    const key = event.target.value
    if (Object.hasOwn(items,key)) change(key as K)
  }}>
    {Object.keys(items).map(id => <option key={id} value={id}>{items[id as K]}</option>)}
  </NativeSelect></label>
}
const rangeItems = (rows:Run[], key:(r:Run)=>string, label:(r:Run)=>string) =>
  Object.fromEntries([["",t("全部")], ...rows.map(row => [key(row),label(row)])])
export function Toolbar({services,rows,range,count,prefs,update,search,find,scope,choose,away,clear,canvas,toggle,start,show}:Props) {
  useEffect(() => {
    const key = (e:KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || document.querySelector("dialog[open]")) return
      const field = document.querySelector<HTMLInputElement>("#rc-search")
      if (!field?.getClientRects().length || (field.closest('[data-resource-type="runs"]') &&
        e.target instanceof Element && e.target !== document.body && !e.target.closest(".rc-center"))) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault()
        field.focus()
        field.select()
      }
      if (e.key === "Escape" && e.target === field) {
        find("")
        field?.blur()
      }
    }
    document.addEventListener("keydown",key)
    return () => document.removeEventListener("keydown",key)
  },[find])

  const shortcut = navigator.platform.startsWith("Mac") ? "⌘ F" : "Ctrl F"
  const filters = [
    ["project", t("项目"), rangeItems(rows,projectKey,projectName)],
    ["env", t("运行环境"), rangeItems(rows,envKey,envName)],
    ["agent", "Agent", rangeItems(rows,r => r.provider || r.kind,agentName)],
    ["detail", t("具体状态"), {"":t("全部"), ...phases} as Record<string,string>],
  ] as const
  const selected = filters.filter(([id]) => prefs[id])
  const failures = range.filter(row => failed(row.status)).length
  const awayCount = range.filter(row => inScope(row,"away",away)).length
  const status = (value: Scope,label: string) =>
    <button type="button" aria-pressed={scope === value} onClick={() => choose(value)}>
      {label} <span>{range.filter(r => inScope(r,value,away)).length}</span>
    </button>
  return <>
    <ResourceListHeader id="runsHeading" title={t("运行中心")} className="rc-header">
      <div className="rc-statuses">
        {status("all",t("全部"))}
        {status("running",t("运行中"))}
        {status("pending",t("待处理"))}
        {failures > 0 && <button type="button" className="rc-failures" title={t("只看失败任务")}
          aria-pressed={prefs.detail==="failed"} aria-label={t("失败 {0}",failures)}
          onClick={() => update({detail:prefs.detail==="failed"?"":"failed"})}>
          <CircleAlert />{failures}
        </button>}
        {status("review",t("待验收"))}
        {(awayCount > 0 || scope === "away") && status("away",t("离开期间"))}
        {scope === "away" && <button type="button" onClick={clear}>{t("标为已读")}</button>}
      </div>
      <Button type="button" variant="ghost" className="rc-start text-[color:var(--rc-start-ink)]" size="sm" onClick={start}>
        <Plus/>{t("新任务")}
      </Button>
      <Button type="button" variant="ghost" size="sm" title={t("后台服务")} aria-label={t("后台服务")}
        onClick={() => show("services")}><Server/><span className="rc-number" data-active={services > 0}>{services}</span>
      </Button>
      <Popover.Root>
        <Popover.Trigger asChild>
          <IconButton label={t("显示选项")} size="icon-sm"><SlidersHorizontal /></IconButton>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content className="rc-options shadcn-scope" aria-label={t("显示选项")} align="end" collisionPadding={8} sideOffset={6}>
            <div><strong>{t("显示选项")}</strong>
              <button type="button" onClick={() => {find("");choose("all");update({...defaults,pins:prefs.pins,manual:prefs.manual})}}>{t("恢复默认")}</button>
            </div>
            <Select label={t("分组方式")} items={groups} value={prefs.group} change={group => update({group})}/>
            <Select label={t("组内排序")} items={sorts} value={prefs.sort} change={sort => update({sort})}/>
            <small>{t("拖动卡片可调整组内顺序。已固定的任务在顶部单独排序。")}</small>
            <span>{t("卡片大小")}</span>
            <FilterGroup label={t("卡片大小")} value={prefs.size} onChange={size => update({size})}
              options={Object.entries(sizes).map(([value,label]) => ({value:value as keyof typeof sizes,label}))}/>
            <div>{t("筛选范围")}<button type="button" onClick={() => {find("");choose("all");update(noFilters)}}>{t("清除筛选")}</button></div>
            {filters.map(([id,label,items]) => <Select key={id} label={label} value={prefs[id]} items={items}
              change={value => update({[id]:value})}/>)}
            <div><small>{t("{0} 个匹配任务",count)}</small>
              <Popover.Close asChild><Button type="button" size="xs">{t("完成")}</Button></Popover.Close>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <Button type="button" variant="ghost" size="sm" onClick={toggle}>
        {canvas ? <LayoutGrid/> : <Network/>}{canvas ? t("卡片") : t("画布")}
      </Button>
      <div className="rc-search">
        <SearchField id="rc-search" label={t("搜索任务")} value={search} onChange={find} />
        {!search && <kbd>{shortcut}</kbd>}
      </div>
      <IconButton label={t("运行历史")} size="icon-sm" onClick={() => show("history")}><History/></IconButton>
    </ResourceListHeader>
    {!!selected.length && <div className="rc-ranges">
      {selected.map(([id,label,items]) =>
        <button key={id} type="button" onClick={() => update({[id]:""})}>
          {items[prefs[id]] || label}<X size={12}/>
        </button>)}
    </div>}
  </>
}
