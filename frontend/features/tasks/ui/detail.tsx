import {DetailTabs} from "@/shared/ui/layout/detail-tabs"
import {QueryError} from "@/shared/ui/feedback/query-error"
import {useEffect, useRef, useState} from "react"
import {Archive, ArrowLeft, CheckCircle2, Columns2, Maximize2, MessageSquare, PanelRightOpen, Play, RefreshCw, Sparkles} from "lucide-react"
import type {Task, TaskContext, TaskPageContext, TaskRun} from "@/entities/tasks/model"
import {uiText} from "@/shared/i18n"
import {useAPIQuery} from "@/shared/hooks/use-api-query"
import {Button} from "@/shared/ui/primitives/button"
import {Textarea} from "@/shared/ui/primitives/textarea"
import {Input} from "@/shared/ui/primitives/input"
import {Field} from "@/shared/ui/forms/field"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {EmptyState} from "@/shared/ui/feedback/empty-state"
import {LoadingState} from "@/shared/ui/feedback/loading-state"
import {TaskStatus, ConsoleSection, InlineEmpty, stageLabel, timestamp} from "./parts"
import {PlanView} from "./plan"
import {ContextView} from "./context"
import {ResultsView} from "./results"
import type {TaskViewProps} from "./view-types"

export interface TaskConversationEntry {
  conversationId: string
  name: string
  provider: string
  latestRun?: TaskRun
  runCount: number
  isActive: boolean
}

const ACTIVE_RUN_STATUSES = new Set(["reserved", "starting", "running", "uncertain"])

export function collectTaskConversations(data: Pick<TaskContext, "conversations" | "runs">): TaskConversationEntry[] {
  const byId = new Map<string, TaskConversationEntry>()
  for (const item of data.conversations || []) {
    if (!item.conversation_id) continue
    byId.set(item.conversation_id, {
      conversationId: item.conversation_id,
      name: item.name || item.conversation_id,
      provider: item.provider || "",
      runCount: 0,
      isActive: false,
    })
  }
  for (const run of data.runs || []) {
    if (!run.conversation_id) continue
    const existing = byId.get(run.conversation_id) || {
      conversationId: run.conversation_id,
      name: run.conversation_id,
      provider: run.provider || "",
      runCount: 0,
      isActive: false,
    }
    const isNewer = !existing.latestRun || new Date(run.started_at).getTime() >= new Date(existing.latestRun.started_at).getTime()
    if (isNewer) existing.latestRun = run
    if (!existing.provider && run.provider) existing.provider = run.provider
    existing.runCount += 1
    if (ACTIVE_RUN_STATUSES.has(run.status)) existing.isActive = true
    byId.set(run.conversation_id, existing)
  }
  return [...byId.values()].sort((left, right) => {
    if (left.isActive !== right.isActive) return left.isActive ? -1 : 1
    const leftTime = left.latestRun ? new Date(left.latestRun.started_at).getTime() : 0
    const rightTime = right.latestRun ? new Date(right.latestRun.started_at).getTime() : 0
    return rightTime - leftTime
  })
}

const views = [{id: "overview", label: "概览"}, {id: "plan", label: "计划"}, {id: "context", label: "上下文"}, {id: "results", label: "成果"}] as const
export function TaskDetail({id, context}: {id: string; context: TaskPageContext}) {
  const query = useAPIQuery<TaskContext>(context.request, `/api/tasks/${id}/context`, context.environment, context.active, 4000)
  const [view, setView] = useState<typeof views[number]["id"]>("overview")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [launched, setLaunched] = useState("")
  const [conversation, setConversation] = useState("")
  const requests = useRef<Record<string, string>>({})
  const data = query.data
  const loadedTitle = data?.task.title
  useEffect(() => {if (loadedTitle) context.publishTitle?.(loadedTitle)}, [loadedTitle, context.publishTitle])
  const mutate = async <T,>(suffix: string, body: unknown, method = "POST"): Promise<T> => {
    setBusy(true); setError("")
    try {
      const result = await context.request<T>(`/api/tasks/${id}${suffix}`, {method, environment: context.environment, body: JSON.stringify(body)})
      query.reload(); return result
    } catch (error) {setError(error instanceof Error ? error.message : String(error)); throw error} finally {setBusy(false)}
  }
  const execute = async (mode: "execute" | "plan") => {
    const previous = data?.runs.find(run => run.request_id === requests.current[mode])
    if (previous && ["failed", "interrupted", "canceled", "succeeded"].includes(previous.status)) delete requests.current[mode]
    requests.current[mode] ||= crypto.randomUUID()
    try {
      const result = await mutate<{run: TaskRun; conversation_id: string}>("/execute", {request_id: requests.current[mode], mode, conversation_id: mode === "execute" ? conversation || undefined : undefined})
      delete requests.current[mode]
      if (["failed", "interrupted", "canceled"].includes(result.run.status)) {setLaunched(""); setError(result.run.error || uiText("执行未启动，请检查配置后重试。"))}
      else setLaunched(result.conversation_id)
      setView(mode === "plan" ? "plan" : "overview")
    } catch { /* Keep the same request identity for an uncertain retry. */ }
  }
  const pendingRun = data?.runs.some(run => ACTIVE_RUN_STATUSES.has(run.status)) || false
  const props: TaskViewProps | undefined = data ? {data, context, busy, mutate, refresh: query.reload} : undefined
  const surface = context.surface || "main"
  const taskRef = data ? {id: data.task.id, title: data.task.title} : undefined
  return <article className="task-resource-page task-detail workspace-pane" data-surface={surface}>
    <header className="task-page-header ui-resource-header">
      <Button size="sm" variant="ghost" onClick={() => context.navigate("/tasks")}><ArrowLeft aria-hidden="true" />{uiText("任务")}</Button>
      <div className="task-actions">
        {surface === "main" && context.dockInSidePanel && data && <Button size="sm" variant="ghost" onClick={() => context.dockInSidePanel?.(`/tasks/${data.task.id}`, data.task.title)}><PanelRightOpen aria-hidden="true" />{uiText("右侧伴随查看")}</Button>}
        {surface === "side" && context.openInMainPage && data && <Button size="sm" variant="ghost" onClick={() => context.openInMainPage?.(`/tasks/${data.task.id}`, data.task.title)}><Maximize2 aria-hidden="true" />{uiText("全屏打开")}</Button>}
        <Button size="icon-sm" variant="ghost" aria-label={uiText("刷新任务")} title={uiText("刷新任务")} onClick={query.reload} disabled={query.loading}><RefreshCw aria-hidden="true" /></Button>
      </div>
    </header>
    <QueryError error={query.error} retry={query.reload} /><QueryError error={error} />
    {query.loading && !data ? <LoadingState className="task-loading">{uiText("正在加载任务…")}</LoadingState> : !data || !props ? <EmptyState title={uiText("任务暂不可用")} description={uiText("检查执行环境或重试加载。") } actions={<Button onClick={query.reload}>{uiText("重试")}</Button>} /> : <>
      <div className="task-title-block"><div className="task-row-title"><h1 id="tasksHeading" tabIndex={-1}>{data.task.title}</h1><TaskStatus value={data.task.status} /></div><div className="task-row-meta"><span>{stageLabel(data.task.stage)}</span>{data.parent && <button type="button" onClick={() => context.navigate(`/tasks/${data.parent?.id}`)}>{uiText("父任务")}: {data.parent.title}</button>}<time dateTime={data.task.updated_at}>{timestamp(data.task.updated_at)}</time></div>
        <div className="task-actions">{data.conversations.length > 0 && <NativeSelect aria-label={uiText("执行对话")} value={conversation} onChange={event => setConversation(event.target.value)} disabled={busy || pendingRun}><Option value="">{uiText("新建执行对话")}</Option>{data.conversations.map(item => <Option key={item.conversation_id} value={item.conversation_id}>{item.name || item.conversation_id}</Option>)}</NativeSelect>}{["completed", "canceled"].includes(data.task.status) && <Button size="sm" variant="outline" disabled={busy || pendingRun} onClick={() => void mutate("", {status: "pending", revision: data.task.revision}, "PATCH").catch(() => {})}>{uiText("重新打开任务")}</Button>}<Button size="sm" onClick={() => void execute("execute")} disabled={busy || pendingRun || data.task.archived || ["completed", "canceled"].includes(data.task.status)}><Play aria-hidden="true" />{uiText(data.task.status === "failed" || data.runs.some(run => ["failed", "interrupted"].includes(run.status)) ? "重试执行" : "启动执行")}</Button><Button size="sm" variant="outline" onClick={() => void execute("plan")} disabled={busy || pendingRun || data.task.archived || ["completed", "canceled"].includes(data.task.status)}><Sparkles aria-hidden="true" />{uiText("Agent 分析规划")}</Button><Button size="sm" variant="ghost" disabled={busy || pendingRun} onClick={() => void mutate("/archive", {archived: !data.task.archived}).catch(() => {})}><Archive aria-hidden="true" />{uiText(data.task.archived ? "取消归档" : "归档")}</Button></div>
        {launched && <div className="task-launch-status" role="status"><span>{uiText("已启动 Agent 对话。")}</span><Button size="sm" variant="outline" onClick={() => context.openConversation(launched, surface === "main" && taskRef ? {dockTask: taskRef} : undefined)}>{uiText("打开对话")}</Button></div>}
      </div>
      <DetailTabs prefix="task" label={uiText("任务执行控制台")} className="task-console-tabs" panelClassName="task-console-content"
        items={views.map(item => ({id: item.id, label: uiText(item.label)}))} value={view} onChange={setView}>
        {id => <RetainedTaskView view={id} {...props} context={{...context, active: context.active && view === id}} />}
      </DetailTabs>
    </>}
  </article>
}
function RetainedTaskView({view, ...props}: TaskViewProps & {view: typeof views[number]["id"]}) {
  return view === "overview" ? <OverviewView {...props} /> : view === "plan" ? <PlanView {...props} /> : view === "context" ? <ContextView {...props} /> : <ResultsView {...props} />
}
function OverviewView(props: TaskViewProps) {
  const {data, context, busy, mutate} = props
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(data.task.title)
  const [objective, setObjective] = useState(data.task.objective)
  const [criteria, setCriteria] = useState(data.task.acceptance_criteria.join("\n"))
  const [summary, setSummary] = useState("")
  const [confirmed, setConfirmed] = useState(false)
  const [inspectedRun, setInspectedRun] = useState("")
  const [stopRun, setStopRun] = useState("")
  const criterionOccurrences = new Map<string, number>()
  const ready = data.task.status !== "running" && !data.runs.some(run => ACTIVE_RUN_STATUSES.has(run.status)) && !data.subtasks.some(task => task.status !== "completed") && !data.dependencies.some(task => task.status !== "completed")
  const surface = context.surface || "main"
  const taskRef = {id: data.task.id, title: data.task.title}
  const dockOptions = surface === "main" ? {dockTask: taskRef} : undefined
  const taskConversations = collectTaskConversations(data)
  const activeConversationCount = taskConversations.filter(item => item.isActive).length
  const parallelIds = (activeConversationCount > 0 ? taskConversations.filter(item => item.isActive) : taskConversations).map(item => item.conversationId)
  return <>
    <ConsoleSection
      title={activeConversationCount > 0 ? uiText("任务对话（{0} 进行中）", activeConversationCount) : taskConversations.length > 0 ? uiText("任务对话（{0}）", taskConversations.length) : uiText("任务对话")}
      action={taskConversations.length > 0 && context.openTaskWorkspace ? <Button size="sm" variant="outline" onClick={() => context.openTaskWorkspace?.(taskRef, parallelIds)}><Columns2 aria-hidden="true" />{taskConversations.length > 1 ? uiText("并行查看 ({0})", parallelIds.length) : uiText("在对话区查看")}</Button> : undefined}
    >
      {!taskConversations.length ? <InlineEmpty>{uiText("启动执行或分析规划后，这里会集中显示该任务下进行中的对话，并支持一键并行分屏查看。")}</InlineEmpty> : <ul className="task-conversation-list">{taskConversations.map(item => <li key={item.conversationId} className="task-conversation-card" data-active={item.isActive || undefined}>
        <div className="task-conversation-main">
          <button type="button" className="task-conversation-title" onClick={() => context.openConversation(item.conversationId, dockOptions)}>
            <MessageSquare aria-hidden="true" />
            <span>{item.name}</span>
          </button>
          <div className="task-conversation-meta">
            {item.latestRun && <TaskStatus value={item.latestRun.status} />}
            {item.provider && <span>{item.provider}</span>}
            {item.latestRun?.purpose && <span>{item.latestRun.purpose === "plan" ? uiText("分析规划") : uiText("任务执行")}</span>}
            {item.latestRun?.started_at && <time dateTime={item.latestRun.started_at}>{timestamp(item.latestRun.started_at)}</time>}
          </div>
        </div>
        <div className="task-conversation-actions">
          <Button type="button" size="xs" variant="outline" onClick={() => context.openConversation(item.conversationId, dockOptions)}>{uiText("打开")}</Button>
          <Button type="button" size="xs" variant="ghost" aria-label={uiText("分屏打开：{0}", item.name)} title={uiText("加入分屏")} onClick={() => context.openConversation(item.conversationId, {placement: "split", ...(dockOptions || {})})}><Columns2 aria-hidden="true" /></Button>
        </div>
      </li>)}</ul>}
    </ConsoleSection>
    <ConsoleSection title={uiText("任务目标")} action={<Button size="sm" variant="ghost" disabled={busy} onClick={() => {setTitle(data.task.title); setObjective(data.task.objective); setCriteria(data.task.acceptance_criteria.join("\n")); setEditing(value => !value)}}>{uiText(editing ? "取消" : "编辑")}</Button>}>
      {editing ? <form className="task-editor" onSubmit={event => {event.preventDefault(); void mutate<Task>("", {title, objective, acceptance_criteria: criteria.split("\n").map(value => value.trim()).filter(Boolean), revision: data.task.revision}, "PATCH").then(() => setEditing(false)).catch(() => {})}}><Field id="taskEditTitle" label={uiText("任务标题")}><Input id="taskEditTitle" value={title} onChange={event => setTitle(event.target.value)} required maxLength={300} /></Field><Field id="taskEditObjective" label={uiText("任务目标")}><Textarea id="taskEditObjective" value={objective} onChange={event => setObjective(event.target.value)} rows={5} required maxLength={16000} /></Field><Field id="taskEditCriteria" label={uiText("验收条件")}><Textarea id="taskEditCriteria" value={criteria} onChange={event => setCriteria(event.target.value)} rows={4} /></Field><Button size="sm" disabled={busy} type="submit">{uiText("保存")}</Button></form> : <p className="task-prose">{data.task.objective}</p>}
    </ConsoleSection>
    <ConsoleSection title={uiText("执行状态")}><div className="task-summary-grid"><div><span>{uiText("执行阶段")}</span><NativeSelect aria-label={uiText("执行阶段")} value={data.task.stage} disabled={busy} onChange={event => void mutate("", {stage: event.target.value, revision: data.task.revision}, "PATCH").catch(() => {})}>{["planning", "preparing", "executing", "verifying", "delivering"].map(stage => <Option key={stage} value={stage}>{stageLabel(stage)}</Option>)}</NativeSelect></div><div><span>{uiText("子任务")}</span><strong>{data.subtasks.filter(task => task.status === "completed").length} / {data.subtasks.length}</strong></div><div><span>{uiText("当前 Agent")}</span><strong>{data.assignment?.provider || "—"}</strong></div><div><span>{uiText("执行成果")}</span><strong>{data.artifacts.length}</strong></div></div>
      <div className="task-actions task-secondary-actions">{["waiting", "failed", "canceled"].map(status => <Button key={status} size="sm" variant="outline" disabled={busy || data.task.status === status || data.task.status === "completed" || data.runs.some(run => ["reserved", "starting", "running", "uncertain"].includes(run.status))} onClick={() => void mutate("", {status, revision: data.task.revision}, "PATCH").catch(() => {})}>{uiText(status === "waiting" ? "标记等待" : status === "failed" ? "标记失败" : "取消任务")}</Button>)}</div>
    </ConsoleSection>
    <ConsoleSection title={uiText("子任务")}>{!data.subtasks.length ? <InlineEmpty>{uiText("简单任务可以直接执行，无需拆分。")}</InlineEmpty> : <ul className="task-compact-list">{data.subtasks.map(task => <li key={task.id}><button type="button" onClick={() => context.navigate(`/tasks/${task.id}`)}>{task.title}</button><TaskStatus value={task.status} /></li>)}</ul>}</ConsoleSection>
    <ConsoleSection title={uiText("关联 Issue")}>{!data.issues.length ? <InlineEmpty>{uiText("此任务未关联外部 Issue。")}</InlineEmpty> : <ul className="task-compact-list">{data.issues.map(issue => <li key={issue.issue_id}><button type="button" onClick={() => context.navigate(`/issues/${issue.issue_id}`)}>{issue.identifier} · {issue.title}</button><span>{issue.status}</span></li>)}</ul>}</ConsoleSection>
    <ConsoleSection title={uiText("验收条件")}><ul className="task-criteria">{data.task.acceptance_criteria.map(criterion => {const occurrence = criterionOccurrences.get(criterion) || 0; criterionOccurrences.set(criterion, occurrence + 1); return <li key={JSON.stringify([criterion, occurrence])}><CheckCircle2 aria-hidden="true" /><span>{criterion}</span></li>})}</ul>{!data.task.acceptance_criteria.length && <InlineEmpty>{uiText("尚未设置验收条件；可编辑任务目标后补充。")}</InlineEmpty>}
      {data.task.status !== "completed" && <form className="task-editor" onSubmit={event => {event.preventDefault(); void mutate("/acceptance", {accepted: true, summary}).then(() => setConfirmed(false)).catch(() => {})}}><Field id="taskAcceptanceSummary" label={uiText("验收说明")}><Textarea id="taskAcceptanceSummary" value={summary} onChange={event => setSummary(event.target.value)} rows={3} required /></Field><label className="task-check"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />{uiText("我已核实验收条件及成果，确认完成此任务。")}</label>{!ready && <InlineEmpty>{uiText("请先结束执行，并完成所有子任务和前置依赖。")}</InlineEmpty>}<Button type="submit" size="sm" disabled={busy || !confirmed || !summary.trim() || !ready}><CheckCircle2 aria-hidden="true" />{uiText("确认验收")}</Button></form>}
    </ConsoleSection>
    <ConsoleSection title={uiText("最近执行")}>{!data.runs.length ? <InlineEmpty>{uiText("尚未启动 Agent 执行。")}</InlineEmpty> : <ul className="task-compact-list task-runs">{data.runs.map(run => <li key={run.id}><div><TaskStatus value={run.status} /><span>{run.provider} · {timestamp(run.started_at)}</span>{run.error && <p className="task-inline-error">{run.error}</p>}{["starting", "running"].includes(run.status) && <div className="task-editor"><label className="task-check"><input type="checkbox" checked={stopRun === run.id} disabled={busy} onChange={event => setStopRun(event.target.checked ? run.id : "")} />{uiText("确认停止此 Agent 执行。")}</label><Button type="button" size="sm" variant="outline" disabled={busy || stopRun !== run.id} onClick={() => void mutate(`/runs/${run.id}/cancel`, {confirmed: true}).then(() => setStopRun("")).catch(() => {})}>{uiText("停止执行")}</Button></div>}{run.status === "uncertain" && <div className="task-editor"><label className="task-check"><input type="checkbox" checked={inspectedRun === run.id} disabled={busy} onChange={event => setInspectedRun(event.target.checked ? run.id : "")} />{uiText("我已检查原生 Agent，确认该执行不再运行。")}</label><Button type="button" size="sm" variant="outline" disabled={busy || inspectedRun !== run.id} onClick={() => void mutate(`/runs/${run.id}/resolve`, {confirmed: true}).then(() => setInspectedRun("")).catch(() => {})}>{uiText("解除执行状态待确认")}</Button></div>}</div>{run.conversation_id && <Button size="sm" variant="outline" onClick={() => context.openConversation(run.conversation_id, dockOptions)}>{uiText("打开对话")}</Button>}</li>)}</ul>}</ConsoleSection>
  </>
}
