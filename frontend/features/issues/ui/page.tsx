import {useEffect, useRef, useState} from "react"
import {ArrowLeft, ExternalLink, Maximize2, PanelRightOpen, Plus, RefreshCw, Search, Settings} from "lucide-react"
import type {Issue, IssueComment, IssueConnection, IssueSyncState} from "@/entities/issues/model"
import type {Task, TaskPageContext} from "@/entities/tasks/model"
import {uiText} from "@/shared/i18n"
import {useAPIQuery} from "@/shared/hooks/use-api-query"
import {useDebouncedValue} from "@/shared/hooks/use-debounced-value"
import {Button} from "@/shared/ui/primitives/button"
import {Input} from "@/shared/ui/primitives/input"
import {Textarea} from "@/shared/ui/primitives/textarea"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {Field} from "@/shared/ui/forms/field"
import {Badge} from "@/shared/ui/primitives/badge"
import {Feedback} from "@/shared/ui/feedback/message"
import {EmptyState} from "@/shared/ui/feedback/empty-state"
import {LoadingState} from "@/shared/ui/feedback/loading-state"

function safeURL(value: string) {try {const url = new URL(value); return ["https:", "http:"].includes(url.protocol) ? url.href : undefined} catch {return undefined}}
function QueryError({error, retry}: {error: string; retry?: () => void}) {return error ? <Feedback tone="error" className="task-query-error">{error}{retry && <Button variant="outline" size="sm" onClick={retry}>{uiText("重试")}</Button>}</Feedback> : null}
export function IssuesPage({context}: {context: TaskPageContext}) {
  const [search, setSearch] = useState("")
  const [provider, setProvider] = useState("")
  const [status, setStatus] = useState("")
  const [assignee, setAssignee] = useState("")
  const [priority, setPriority] = useState("")
  const [scope, setScope] = useState("")
  const [linked, setLinked] = useState("")
  const [project, setProject] = useState("")
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState("")
  const id = context.route.split("?")[0].match(/^\/issues\/([\w-]+)$/)?.[1]
  const settledSearch = useDebouncedValue(search)
  const settledAssignee = useDebouncedValue(assignee)
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries({search: settledSearch, provider, status, assignee: settledAssignee, priority, scope, project, linked: linked ? String(linked === "yes") : ""})) if (value) params.set(key, value)
  const query = useAPIQuery<{issues: Issue[]; sync_states: IssueSyncState[]}>(context.request, `/api/issues${params.size ? `?${params}` : ""}`, context.environment, context.active && !id, 10000)
  const sources = useAPIQuery<{connections: IssueConnection[]}>(context.request, "/api/issue-connections", context.environment, context.active && !id)
  const scopes = useAPIQuery<{scopes: {id: string; name: string; connection_id: string}[]}>(context.request, "/api/issue-scopes", context.environment, context.active && !id)
  const providers = [...new Set((sources.data?.connections || []).map(connection => connection.provider_id))]
  if (id) return <IssueDetail key={`${context.environment}:${id}`} id={id} context={context} />
  const rows = (query.data?.issues || []).filter(issue => {
    const connection = sources.data?.connections.find(item => item.id === issue.connection_id)
    return (!search || [issue.title, issue.identifier, issue.description].join(" ").toLocaleLowerCase().includes(search.toLocaleLowerCase())) && (!provider || connection?.provider_id === provider) && (!status || issue.status === status) && (!assignee || issue.assignees.some(item => item.name.toLocaleLowerCase().includes(assignee.toLocaleLowerCase()))) && (!priority || String(issue.priority ?? "") === priority)
  })
  const sync = async () => {
    setRefreshing(true); setError("")
    const enabled = sources.data?.connections.filter(item => item.enabled) || []
    const result = await Promise.allSettled(enabled.map(connection => context.request(`/api/issue-connections/${connection.id}/sync`, {method: "POST", environment: context.environment, body: "{}"})))
    setError(result.filter((item): item is PromiseRejectedResult => item.status === "rejected").map(item => item.reason instanceof Error ? item.reason.message : String(item.reason)).join("\n")); setRefreshing(false); query.reload()
  }
  return <div className="task-resource-page resource-list-page workspace-pane" data-surface={context.surface || "main"}><header className="task-page-header"><h1 id="issuesHeading" tabIndex={-1}>{uiText("Issues")}</h1><div className="task-actions"><Button size="sm" variant="ghost" onClick={() => context.navigate("/settings?section=issue-sources")}><Settings aria-hidden="true" />{uiText("来源设置")}</Button><Button size="sm" variant="outline" onClick={() => void sync()} disabled={refreshing || !sources.data?.connections.some(item => item.enabled)}><RefreshCw aria-hidden="true" />{uiText("同步 Issue")}</Button></div></header>
    <div className="task-list-filters"><label className="task-search" htmlFor="issueListSearch"><Search aria-hidden="true" /><Input id="issueListSearch" className="pl-[32px]" type="search" aria-label={uiText("搜索 Issue")} placeholder={uiText("搜索 Issue 编号、标题…")} value={search} onChange={event => setSearch(event.target.value)} /></label><NativeSelect aria-label={uiText("Issue 来源")} value={provider} onChange={event => setProvider(event.target.value)}><Option value="">{uiText("全部来源")}</Option>{providers.map(value => <Option key={value} value={value}>{value}</Option>)}</NativeSelect><NativeSelect aria-label={uiText("Issue 状态")} value={status} onChange={event => setStatus(event.target.value)}><Option value="">{uiText("全部状态")}</Option>{[...new Set([...((query.data?.issues || []).map(issue => issue.status)), ...(status ? [status] : [])])].map(value => <Option key={value} value={value}>{value}</Option>)}</NativeSelect></div>
    <details className="task-issue-filters"><summary>{uiText("更多筛选")}</summary><div className="task-form-grid"><Field id="issueAssigneeFilter" label={uiText("负责人")}><Input id="issueAssigneeFilter" value={assignee} onChange={event => setAssignee(event.target.value)} /></Field><Field id="issuePriorityFilter" label={uiText("优先级")}><NativeSelect id="issuePriorityFilter" value={priority} onChange={event => setPriority(event.target.value)}><Option value="">{uiText("全部优先级")}</Option>{[...new Set([...((query.data?.issues || []).map(issue => issue.priority).filter(value => value !== undefined)), ...(priority ? [Number(priority)] : [])])].sort().map(value => <Option key={value} value={String(value)}>{value}</Option>)}</NativeSelect></Field><Field id="issueScopeFilter" label={uiText("同步范围")}><NativeSelect id="issueScopeFilter" value={scope} onChange={event => setScope(event.target.value)}><Option value="">{uiText("全部范围")}</Option>{scopes.data?.scopes.map(item => <Option key={item.id} value={item.id}>{item.name}</Option>)}</NativeSelect></Field><Field id="issueProjectFilter" label={uiText("项目")}><NativeSelect id="issueProjectFilter" value={project} onChange={event => setProject(event.target.value)}><Option value="">{uiText("全部项目")}</Option>{context.projects.map(item => <Option key={item.id} value={item.id}>{item.name}</Option>)}</NativeSelect></Field><Field id="issueLinkedFilter" label={uiText("任务关联")}><NativeSelect id="issueLinkedFilter" value={linked} onChange={event => setLinked(event.target.value)}><Option value="">{uiText("全部")}</Option><Option value="yes">{uiText("已关联任务")}</Option><Option value="no">{uiText("未关联任务")}</Option></NativeSelect></Field></div></details>
    <QueryError error={query.error || sources.error || scopes.error || error} retry={() => {query.reload(); sources.reload(); scopes.reload()}} />
    {query.data?.sync_states.some(item => item.error) && <Feedback tone="error" className="task-query-error">{query.data.sync_states.filter(item => item.error).map(item => item.error).join("\n")}</Feedback>}
    {query.data?.sync_states.length ? <div className="task-sync-status" role="status">{query.data.sync_states.some(item => item.status === "running") ? uiText("正在同步来源；已缓存的 Issue 仍可查看。") : uiText("显示本地缓存；可手动同步获取来源更新。")}</div> : null}
    {query.loading && !query.data ? <LoadingState className="task-loading">{uiText("正在加载 Issue…")}</LoadingState> : !rows.length ? <EmptyState title={query.data?.issues.length ? uiText("没有匹配的 Issue") : uiText("还没有同步的 Issue")} description={uiText("在来源设置中连接 GitHub、Linear 或第三方 Provider，选择范围后同步。") } actions={<Button size="sm" variant="outline" onClick={() => context.navigate("/settings?section=issue-sources")}>{uiText("配置 Issue 来源")}</Button>} /> : <IssueRows rows={rows} context={context} connections={sources.data?.connections || []} />}
  </div>
}
function IssueRows({rows, context, connections}: {rows: Issue[]; context: TaskPageContext; connections: IssueConnection[]}) {
  return <ul className="task-resource-list">{rows.map(issue => <li key={issue.id}><button type="button" className="task-resource-row" onClick={() => context.navigate(`/issues/${issue.id}`)}><div className="task-row-title"><strong>{issue.title}</strong><Badge variant="outline">{issue.remote_status}</Badge></div><div className="task-row-meta"><span>{issue.identifier}</span><span>{connections.find(item => item.id === issue.connection_id)?.provider_id || ""}</span>{issue.priority !== undefined && <span>{uiText("优先级")}: {issue.priority}</span>}<span>{issue.assignees.map(item => item.name).join(", ")}</span>{!issue.available && <span>{uiText("来源暂不可用")}</span>}</div><div className="task-issue-labels">{issue.labels.map(label => <Badge variant="secondary" key={label.id}>{label.name}</Badge>)}</div></button></li>)}</ul>
}

function IssueDetail({id, context}: {id: string; context: TaskPageContext}) {
  const query = useAPIQuery<Issue>(context.request, `/api/issues/${id}`, context.environment, context.active, 10000)
  const comments = useAPIQuery<{comments: IssueComment[]; cached: boolean; error?: string}>(context.request, `/api/issues/${id}/comments?refresh=true`, context.environment, context.active)
  const linked = useAPIQuery<{tasks: Task[]}>(context.request, `/api/tasks?issue_id=${encodeURIComponent(id)}`, context.environment, context.active, 10000)
  const tasks = useAPIQuery<{tasks: Task[]}>(context.request, "/api/tasks", context.environment, context.active)
  const [creating, setCreating] = useState(false)
  const [title, setTitle] = useState("")
  const [objective, setObjective] = useState("")
  const [criteria, setCriteria] = useState("")
  const [selected, setSelected] = useState("")
  const [busy, setBusy] = useState(false)
  const [refreshingIssue, setRefreshingIssue] = useState(false)
  const [error, setError] = useState("")
  const requestID = useRef(crypto.randomUUID())
  const source = useAPIQuery<{connections: IssueConnection[]}>(context.request, "/api/issue-connections", context.environment, context.active)
  const issue = query.data
  const loadedTitle = issue ? `${issue.identifier} · ${issue.title}` : ""
  useEffect(() => {if (loadedTitle) context.publishTitle?.(loadedTitle)}, [loadedTitle, context.publishTitle])
  const surface = context.surface || "main"
  return <article className="task-resource-page task-detail workspace-pane" data-surface={surface}><header className="task-page-header"><Button size="sm" variant="ghost" onClick={() => context.navigate("/issues")}><ArrowLeft aria-hidden="true" />{uiText("Issues")}</Button><div className="task-actions">{surface === "main" && context.dockInSidePanel && issue && <Button size="sm" variant="ghost" onClick={() => context.dockInSidePanel?.(`/issues/${issue.id}`, loadedTitle)}><PanelRightOpen aria-hidden="true" />{uiText("右侧伴随查看")}</Button>}{surface === "side" && context.openInMainPage && issue && <Button size="sm" variant="ghost" onClick={() => context.openInMainPage?.(`/issues/${issue.id}`, loadedTitle)}><Maximize2 aria-hidden="true" />{uiText("全屏打开")}</Button>}<Button size="icon-sm" variant="ghost" aria-label={uiText("刷新 Issue")} title={uiText("刷新 Issue")} disabled={refreshingIssue} onClick={async () => {setRefreshingIssue(true); setError(""); try {await context.request(`/api/issues/${id}/refresh`, {method: "POST", environment: context.environment, body: "{}"}); query.reload(); comments.reload(); linked.reload()} catch (cause) {setError(cause instanceof Error ? cause.message : String(cause)); comments.reload()} finally {setRefreshingIssue(false)}}}><RefreshCw aria-hidden="true" /></Button></div></header><QueryError error={query.error || error} retry={query.reload} />{query.loading && !issue ? <LoadingState className="task-loading">{uiText("正在加载 Issue…")}</LoadingState> : !issue ? <EmptyState title={uiText("Issue 暂不可用")} description={uiText("检查执行环境或重试加载。") } /> : <>
    <div className="task-title-block"><div className="task-row-title"><h1 id="issuesHeading" tabIndex={-1}>{issue.title}</h1><Badge variant="outline">{issue.remote_status}</Badge></div><div className="task-row-meta"><span>{issue.identifier}</span><span>{source.data?.connections.find(connection => connection.id === issue.connection_id)?.provider_id}</span><span>{issue.assignees.map(item => item.name).join(", ")}</span>{issue.priority !== undefined && <span>{uiText("优先级")}: {issue.priority}</span>}</div><div className="task-actions"><Button size="sm" onClick={() => {setTitle(issue.title); setObjective(issue.description); setCreating(value => !value)}}><Plus aria-hidden="true" />{uiText("从 Issue 创建任务")}</Button>{safeURL(issue.url) && <Button asChild size="sm" variant="outline"><a href={safeURL(issue.url)} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" />{uiText("打开来源平台")}</a></Button>}</div>{!issue.available && <Feedback>{uiText("来源暂不可用。本地缓存和执行历史保留。")}</Feedback>}</div>
    {creating && <form className="task-editor" onSubmit={async event => {event.preventDefault(); setBusy(true); setError(""); try {const task = await context.request<Task>("/api/tasks", {method: "POST", environment: context.environment, body: JSON.stringify({title, objective, acceptance_criteria: criteria.split("\n").map(item => item.trim()).filter(Boolean), issue_ids: [id], request_id: requestID.current})}); requestID.current = crypto.randomUUID(); setCreating(false); linked.reload(); context.navigate(`/tasks/${task.id}`)} catch (error) {setError(error instanceof Error ? error.message : String(error))} finally {setBusy(false)}}}><Field id="issueTaskTitle" label={uiText("任务标题")}><Input id="issueTaskTitle" value={title} onChange={event => setTitle(event.target.value)} required /></Field><Field id="issueTaskObjective" label={uiText("任务目标")}><Textarea id="issueTaskObjective" value={objective} onChange={event => setObjective(event.target.value)} rows={5} required /></Field><Field id="issueTaskCriteria" label={uiText("验收条件")}><Textarea id="issueTaskCriteria" value={criteria} onChange={event => setCriteria(event.target.value)} rows={3} /></Field><div className="task-actions"><Button type="submit" size="sm" disabled={busy}>{uiText("创建任务")}</Button><Button type="button" size="sm" variant="ghost" onClick={() => setCreating(false)} disabled={busy}>{uiText("取消")}</Button></div></form>}
    <section className="task-console-section"><h2>{uiText("需求描述")}</h2><p className="task-prose">{issue.description || uiText("暂无描述。")}</p><div className="task-issue-labels">{issue.labels.map(label => <Badge key={label.id} variant="secondary">{label.name}</Badge>)}</div><dl className="task-reference-grid"><dt>{uiText("本地 Issue ID")}</dt><dd><code>{issue.id}</code></dd><dt>{uiText("来源更新时间")}</dt><dd>{new Date(issue.updated_at).toLocaleString()}</dd><dt>{uiText("最近同步")}</dt><dd>{new Date(issue.synced_at).toLocaleString()}</dd></dl></section>
    <section className="task-console-section"><h2>{uiText("关联任务与执行进度")}</h2><QueryError error={linked.error} retry={linked.reload} />{linked.data?.tasks.length ? <ul className="task-compact-list">{linked.data.tasks.map(task => <li key={task.id}><button type="button" onClick={() => context.navigate(`/tasks/${task.id}`)}>{task.title}</button><span>{task.status} · {task.stage}</span></li>)}</ul> : <p className="task-empty-copy">{uiText("此 Issue 尚未关联任务。")}</p>}<form className="task-inline-form" onSubmit={async event => {event.preventDefault(); setBusy(true); setError(""); try {await context.request(`/api/tasks/${selected}/issues`, {method: "POST", environment: context.environment, body: JSON.stringify({issue_id: id})}); setSelected(""); linked.reload()} catch (error) {setError(error instanceof Error ? error.message : String(error))} finally {setBusy(false)}}}><NativeSelect aria-label={uiText("选择已有任务")} value={selected} onChange={event => setSelected(event.target.value)}><Option value="">{uiText("选择已有任务")}</Option>{tasks.data?.tasks.filter(task => !linked.data?.tasks.some(item => item.id === task.id)).map(task => <Option key={task.id} value={task.id}>{task.title}</Option>)}</NativeSelect><Button size="sm" variant="outline" type="submit" disabled={busy || !selected}>{uiText("关联已有任务")}</Button></form></section>
    <section className="task-console-section"><h2>{uiText("评论")}</h2><QueryError error={comments.error || comments.data?.error || ""} retry={comments.reload} />{comments.loading ? <LoadingState>{uiText("正在加载评论…")}</LoadingState> : comments.data?.comments.length ? <ul className="task-artifact-list">{comments.data.comments.map(comment => <li key={comment.id}><header><strong>{comment.author.name}</strong><time dateTime={comment.created_at}>{new Date(comment.created_at).toLocaleString()}</time></header><p className="task-prose">{comment.body}</p></li>)}</ul> : <p className="task-empty-copy">{uiText("暂无评论。")}</p>}{comments.data?.cached && <p className="task-empty-copy">{uiText("显示缓存评论。")}</p>}</section>
  </>}</article>
}
