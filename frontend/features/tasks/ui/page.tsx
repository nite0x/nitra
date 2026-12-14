import {useEffect, useState} from "react"
import {ArrowLeft, Plus, RefreshCw, Search} from "lucide-react"
import type {Task, TaskPageContext} from "@/entities/tasks/model"
import {uiText} from "@/shared/i18n"
import {useAPIQuery} from "@/shared/hooks/use-api-query"
import {useDebouncedValue} from "@/shared/hooks/use-debounced-value"
import {Button} from "@/shared/ui/primitives/button"
import {Input} from "@/shared/ui/primitives/input"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {EmptyState} from "@/shared/ui/feedback/empty-state"
import {LoadingState} from "@/shared/ui/feedback/loading-state"
import {TaskDetail} from "./detail"
import {TaskCreateForm} from "./create"
import {QueryError, TaskStatus, stageLabel, timestamp} from "./parts"


export function TasksPage({context}: {context: TaskPageContext}) {
  const [search, setSearch] = useState("")
  const [status, setStatus] = useState("")
  const [archived, setArchived] = useState(false)
  const routeParams = new URLSearchParams(context.route.split("?")[1])
  const requestedCreate = routeParams.get("create") === "1"
  const scopeKey = JSON.stringify([routeParams.get("project") || "", routeParams.get("conversation") || ""])
  const [creating, setCreating] = useState(requestedCreate)
  const [createScope, setCreateScope] = useState(scopeKey)
  const [draftForms, setDraftForms] = useState<{key: string; route: string}[]>(requestedCreate ? [{key: scopeKey, route: context.route}] : [])
  const openCreate = (route: string) => {
    const params = new URLSearchParams(route.split("?")[1])
    const key = JSON.stringify([params.get("project") || "", params.get("conversation") || ""])
    setDraftForms(forms => forms.some(form => form.key === key) ? forms : [...forms, {key, route}])
    setCreateScope(key); setCreating(true)
  }
  // A retained collection can receive a new project/conversation creation command.
  // Each scope keeps its mounted form so switching commands preserves unsent work.
  useEffect(() => {
    if (!requestedCreate) return
    setDraftForms(forms => forms.some(form => form.key === scopeKey) ? forms : [...forms, {key: scopeKey, route: context.route}])
    setCreateScope(scopeKey); setCreating(true)
  }, [context.route, requestedCreate, scopeKey])
  const id = context.route.split("?")[0].match(/^\/tasks\/([\w-]+)$/)?.[1]
  const settledSearch = useDebouncedValue(search)
  const params = new URLSearchParams({archived: String(archived)})
  if (settledSearch) params.set("q", settledSearch)
  if (status) params.set("status", status)
  const query = useAPIQuery<{tasks: Task[]}>(context.request, `/api/tasks?${params}`, context.environment, context.active && !id, 10000)
  if (id) return <TaskDetail key={`${context.environment}:${id}`} id={id} context={context} />
  const tasks = (query.data?.tasks || []).filter(task => !task.parent_id && task.archived === archived && (!status || task.status === status) && (!search || [task.title, task.objective].join(" ").toLocaleLowerCase().includes(search.toLocaleLowerCase())))
  return <div className="task-resource-page resource-list-page workspace-pane" data-surface={context.surface || "main"}>
    <header className="task-page-header"><h1 id="tasksHeading" tabIndex={-1}>{uiText("任务")}</h1><div className="task-actions"><Button size="icon-sm" variant="ghost" aria-label={uiText("刷新任务")} title={uiText("刷新任务")} onClick={query.reload} disabled={query.loading}><RefreshCw aria-hidden="true" /></Button><Button size="sm" onClick={() => creating ? setCreating(false) : openCreate("/tasks?create=1")}><Plus aria-hidden="true" />{uiText("创建任务")}</Button></div></header>
    {draftForms.map((form, index) => <div key={form.key} hidden={!creating || form.key !== createScope} inert={!creating || form.key !== createScope}><TaskCreateForm idPrefix={`taskCreate${index || ""}`} context={{...context, route: form.route}} done={task => {setDraftForms(forms => forms.filter(item => item.key !== form.key)); setCreating(false); query.reload(); context.navigate(`/tasks/${task.id}`)}} cancel={() => {setDraftForms(forms => forms.filter(item => item.key !== form.key)); setCreating(false)}} /></div>)}
    <div className="task-list-filters"><div className="task-search"><Search aria-hidden="true" /><Input className="pl-[32px]" type="search" aria-label={uiText("搜索任务")} placeholder={uiText("搜索任务目标、标题…")} value={search} onChange={event => setSearch(event.target.value)} /></div><NativeSelect aria-label={uiText("任务状态")} value={status} onChange={event => setStatus(event.target.value)}><Option value="">{uiText("全部状态")}</Option>{["pending", "running", "waiting", "completed", "failed", "canceled"].map(value => <Option key={value} value={value}>{statusLabelForSelect(value)}</Option>)}</NativeSelect><label className="task-check"><input type="checkbox" checked={archived} onChange={event => setArchived(event.target.checked)} />{uiText("已归档")}</label></div>
    <QueryError error={query.error} retry={query.reload} />
    {query.loading && !query.data ? <LoadingState className="task-loading">{uiText("正在加载任务…")}</LoadingState> : !tasks.length ? <EmptyState title={search || status ? uiText("没有匹配的任务") : uiText("还没有任务")} description={uiText("创建独立任务，或从 Issue 开始执行。任务可以关联项目、Agent 和对话。") } actions={<Button size="sm" variant="outline" onClick={() => openCreate("/tasks?create=1")}>{uiText("创建任务")}</Button>} /> : <ul className="task-resource-list">{tasks.map(task => <li key={task.id}><button className="task-resource-row" type="button" onClick={() => context.navigate(`/tasks/${task.id}`)}><div className="task-row-title"><strong>{task.title}</strong><TaskStatus value={task.status} /></div><p>{task.objective}</p><div className="task-row-meta"><span>{stageLabel(task.stage)}</span><time dateTime={task.updated_at}>{timestamp(task.updated_at)}</time></div></button></li>)}</ul>}
  </div>
}
function statusLabelForSelect(value: string) {return uiText(({pending: "待处理", running: "执行中", waiting: "等待处理", completed: "已完成", failed: "失败", canceled: "已取消"} as Record<string, string>)[value] || value)}
export function TaskBack({context}: {context: TaskPageContext}) {return <Button size="sm" variant="ghost" onClick={() => context.navigate("/tasks")}><ArrowLeft aria-hidden="true" />{uiText("任务")}</Button>}
