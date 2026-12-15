import {QueryError} from "@/shared/ui/feedback/query-error"
import {useRef, useState} from "react"
import {ArrowDownToLine, Plus} from "lucide-react"
import type {TaskAssignment} from "@/entities/tasks/model"
import {uiText} from "@/shared/i18n"
import {Button} from "@/shared/ui/primitives/button"
import {Input} from "@/shared/ui/primitives/input"
import {Textarea} from "@/shared/ui/primitives/textarea"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {Field} from "@/shared/ui/forms/field"
import {parseReviewedPlan} from "../model/plan"
import {TaskCreateForm} from "./create"
import {ConsoleSection, InlineEmpty, TaskStatus} from "./parts"
import type {TaskViewProps} from "./view-types"

export function PlanView(props: TaskViewProps) {
  const {data, context, busy, mutate} = props
  const [text, setText] = useState(data.plan?.text || "")
  const [subtasks, setSubtasks] = useState(() => JSON.stringify(data.plan?.confirmed ? [] : data.plan?.subtasks || [], null, 2))
  const [confirmed, setConfirmed] = useState(false)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState("")
  const [loadingPlan, setLoadingPlan] = useState(false)
  const [dependency, setDependency] = useState("")
  const importPlan = async () => {
    setLoadingPlan(true); setError("")
    try {
      const result = await context.request<{plan: {text: string; subtasks: unknown[]}}>(`/api/tasks/${data.task.id}/planning/result`, {environment: context.environment})
      setText(result.plan.text); setSubtasks(JSON.stringify(result.plan.subtasks, null, 2)); setConfirmed(false)
    } catch (error) {setError(error instanceof Error ? error.message : String(error))} finally {setLoadingPlan(false)}
  }
  return <>
    <ConsoleSection title={uiText("执行计划")} action={<Button size="sm" variant="outline" onClick={() => void importPlan()} disabled={busy || loadingPlan || !data.runs.some(run => run.purpose === "plan" || run.purpose === "planning")}><ArrowDownToLine aria-hidden="true" />{uiText("读取 Agent 计划")}</Button>}>
      {data.active_plan && <p className="task-empty-copy">{uiText("执行使用的已确认计划：版本 {0}", data.active_plan.version)}</p>}
      {data.plan && <p className="task-empty-copy">{uiText("计划版本 {0}", data.plan.version)} · {uiText(data.plan.confirmed ? "已确认" : "草稿")}</p>}
      <form className="task-editor" onSubmit={event => {event.preventDefault(); setError(""); try {const plan = parseReviewedPlan(text, subtasks); void mutate("/plan", {...plan, confirmed}, "PUT").then(() => setConfirmed(false)).catch(() => {})} catch (error) {setError(error instanceof Error ? error.message : String(error))}}}>
        <Field id="taskPlanText" label={uiText("计划说明")}><Textarea id="taskPlanText" value={text} onChange={event => setText(event.target.value)} rows={6} maxLength={32000} /></Field>
        <Field id="taskPlanSubtasks" label={uiText("结构化子任务")} help={uiText("填写 JSON 数组。每项包含 title、objective、acceptance_criteria；depends_on 使用从 0 开始的序号。") }><Textarea id="taskPlanSubtasks" className="task-code-input" value={subtasks} onChange={event => setSubtasks(event.target.value)} rows={6} spellCheck={false} /></Field>
        <label className="task-check"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />{uiText("确认此计划并创建列出的子任务。")}</label><QueryError error={error} /><Button size="sm" type="submit" disabled={busy || loadingPlan}>{uiText(confirmed ? "确认计划" : "保存计划草稿")}</Button>
      </form>
    </ConsoleSection>
    <ConsoleSection title={uiText("子任务")} action={!data.task.parent_id && <Button size="sm" variant="ghost" onClick={() => setCreating(value => !value)}><Plus aria-hidden="true" />{uiText("添加子任务")}</Button>}>
      {creating && <TaskCreateForm context={context} parent={data.task} done={() => {setCreating(false); props.refresh()}} cancel={() => setCreating(false)} />}
      {!data.subtasks.length ? <InlineEmpty>{uiText("可以直接执行，或手动创建子任务。")}</InlineEmpty> : <ul className="task-compact-list">{data.subtasks.map(task => <li key={task.id}><button type="button" onClick={() => context.navigate(`/tasks/${task.id}`)}>{task.title}</button><TaskStatus value={task.status} /></li>)}</ul>}
    </ConsoleSection>
    <ExecutionSetup {...props} />
    <ConsoleSection title={uiText("前置依赖")}>{data.dependencies.length ? <ul className="task-compact-list">{data.dependencies.map(task => <li key={task.id}><button type="button" onClick={() => context.navigate(`/tasks/${task.id}`)}>{task.title}</button><TaskStatus value={task.status} /></li>)}</ul> : <InlineEmpty>{uiText("此任务没有前置依赖。")}</InlineEmpty>}
      <form className="task-inline-form" onSubmit={event => {event.preventDefault(); void mutate("/dependencies", {depends_on: dependency}).then(() => setDependency("")).catch(() => {})}}><Input aria-label={uiText("前置任务 ID")} placeholder={uiText("前置任务 ID")} value={dependency} onChange={event => setDependency(event.target.value)} required /><Button size="sm" variant="outline" type="submit" disabled={busy || !dependency.trim()}>{uiText("添加依赖")}</Button></form>
    </ConsoleSection>
  </>
}
function ExecutionSetup({data, context, busy, mutate}: TaskViewProps) {
  const [assignment, setAssignment] = useState<TaskAssignment>(data.assignment || {provider: "codex", permission: "ask", worktree_path: ""})
  const [project, setProject] = useState(data.projects[0]?.id || context.projects[0]?.id || "")
  const [path, setPath] = useState("")
  const [branch, setBranch] = useState("")
  const [usage, setUsage] = useState("existing")
  const worktreeRequest = useRef(crypto.randomUUID())
  const [preparationFailed, setPreparationFailed] = useState(false)
  const [inspectedWorktrees, setInspectedWorktrees] = useState(false)
  const available = context.projects.find(item => item.id === project)
  return <>
    <ConsoleSection title={uiText("Project 与 Worktree")}>
      {data.projects.length > 0 && <ul className="task-compact-list">{data.projects.map(item => <li key={item.id}><button type="button" onClick={() => context.navigate(`/projects/${item.id}`)}>{item.name}</button><span className="task-path">{item.path}</span></li>)}</ul>}
      <form className="task-editor" onSubmit={event => {event.preventDefault(); void mutate("/projects", {project_id: project}).catch(() => {})}}><Field id="taskProjectSelect" label={uiText("关联项目")}><NativeSelect id="taskProjectSelect" value={project} onChange={event => {setProject(event.target.value); setPath("")}}><Option value="">{uiText("选择项目")}</Option>{context.projects.map(item => <Option key={item.id} value={item.id}>{item.name}</Option>)}</NativeSelect></Field><Button type="submit" size="sm" variant="outline" disabled={busy || !project || data.projects.some(item => item.id === project)}>{uiText("关联项目")}</Button></form>
      <form className="task-editor" onSubmit={event => {event.preventDefault(); void mutate("/worktrees", {project_id: project, path, mode: usage}).catch(() => {})}}><Field id="taskWorktreePath" label={uiText("使用现有工作目录")}><NativeSelect id="taskWorktreePath" value={path} onChange={event => setPath(event.target.value)}><Option value="">{uiText("选择工作目录")}</Option>{available && [...new Map([{path: available.path, branch: ""}, ...(available.worktrees || [])].map(tree => [tree.path, tree])).values()].map(tree => <Option key={tree.path} value={tree.path}>{tree.branch ? `${tree.branch} · ` : ""}{tree.path}</Option>)}</NativeSelect></Field><Field id="taskWorktreeUsage" label={uiText("使用方式")}><NativeSelect id="taskWorktreeUsage" value={usage} onChange={event => setUsage(event.target.value)}><Option value="existing">{uiText("现有目录")}</Option><Option value="shared">{uiText("共享目录（执行时仍检查写入冲突）")}</Option></NativeSelect></Field><Button size="sm" variant="outline" type="submit" disabled={busy || !project || !path}>{uiText("关联工作目录")}</Button></form>
      <details className="task-disclosure"><summary>{uiText("创建独立 Worktree")}</summary><form className="task-editor" onSubmit={event => {event.preventDefault(); void mutate<{path: string}>("/worktree", {request_id: worktreeRequest.current, project_id: project, branch, mode: "new"}).then(result => {worktreeRequest.current = crypto.randomUUID(); setPreparationFailed(false); setInspectedWorktrees(false); setPath(result.path); setAssignment(value => ({...value, worktree_path: result.path}))}).catch(() => {setPreparationFailed(true); setInspectedWorktrees(false)})}}><Field id="taskWorktreeBranch" label={uiText("新分支")}><Input id="taskWorktreeBranch" value={branch} onChange={event => setBranch(event.target.value)} placeholder="task/example" required /></Field><Button size="sm" variant="outline" disabled={busy || !project || !branch.trim()} type="submit">{uiText("创建独立 Worktree")}</Button></form>{preparationFailed && <div className="task-editor"><label className="task-check"><input type="checkbox" checked={inspectedWorktrees} onChange={event => setInspectedWorktrees(event.target.checked)} />{uiText("我已检查项目现有 Worktree，并确认需要新的准备操作。")}</label><Button type="button" variant="outline" size="sm" disabled={busy || !inspectedWorktrees} onClick={() => {worktreeRequest.current = crypto.randomUUID(); setPreparationFailed(false); setInspectedWorktrees(false)}}>{uiText("使用新的准备请求")}</Button></div>}</details>
    </ConsoleSection>
    <ConsoleSection title={uiText("Agent 分配")}><form className="task-editor" onSubmit={event => {event.preventDefault(); void mutate("/assignment", assignment, "PUT").catch(() => {})}}><div className="task-form-grid"><Field id="taskAgentProvider" label="Agent"><NativeSelect id="taskAgentProvider" value={assignment.provider} onChange={event => setAssignment(value => ({...value, provider: event.target.value, model: "", permission: "ask"}))}><Option value="codex">Codex</Option><Option value="agy">Antigravity</Option><Option value="cursor">Cursor</Option><Option value="opencode">OpenCode</Option><Option value="pi">Pi</Option></NativeSelect></Field><Field id="taskAgentModel" label={uiText("模型（可选）")}><Input id="taskAgentModel" value={assignment.model || ""} onChange={event => setAssignment(value => ({...value, model: event.target.value}))} /></Field></div><Field id="taskAgentPermission" label={uiText("执行权限")}><NativeSelect id="taskAgentPermission" value={assignment.permission || "ask"} onChange={event => setAssignment(value => ({...value, permission: event.target.value}))}><Option value="ask">{uiText(assignment.provider === "codex" ? "请求批准" : assignment.provider === "opencode" ? "按需审批" : assignment.provider === "pi" ? "只读工具" : "启用沙箱")}</Option>{assignment.provider !== "agy" && assignment.provider !== "opencode" && <Option value="auto">{uiText(assignment.provider === "pi" ? "标准工具" : "帮我批准")}</Option>}<Option value="full">{uiText(assignment.provider === "codex" ? "完全访问权限" : assignment.provider === "opencode" ? "自动批准" : assignment.provider === "pi" ? "完全访问" : "跳过权限检查")}</Option></NativeSelect></Field><Field id="taskAgentDirectory" label={uiText("执行工作目录")}><NativeSelect id="taskAgentDirectory" value={assignment.worktree_path || ""} onChange={event => setAssignment(value => ({...value, worktree_path: event.target.value}))}><Option value="">{uiText("项目原始目录")}</Option>{data.worktrees.map(tree => <Option key={tree.path} value={tree.path}>{tree.path}</Option>)}</NativeSelect></Field><Button size="sm" type="submit" disabled={busy}>{uiText("保存 Agent 分配")}</Button></form></ConsoleSection>
  </>
}
