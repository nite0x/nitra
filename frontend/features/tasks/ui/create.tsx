import {QueryError} from "@/shared/ui/feedback/query-error"
import {useState} from "react"
import type {Task, TaskPageContext} from "@/entities/tasks/model"
import {uiText} from "@/shared/i18n"
import {Button} from "@/shared/ui/primitives/button"
import {Input} from "@/shared/ui/primitives/input"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {Textarea} from "@/shared/ui/primitives/textarea"
import {Field} from "@/shared/ui/forms/field"

export function TaskCreateForm({context, parent, done, cancel, idPrefix = "taskCreate"}: {context: TaskPageContext; parent?: Task; done: (task: Task) => void; cancel: () => void; idPrefix?: string}) {
  const params = new URLSearchParams(context.route.split("?")[1])
  const [title, setTitle] = useState("")
  const [objective, setObjective] = useState("")
  const [criteria, setCriteria] = useState("")
  const [project, setProject] = useState(params.get("project") || "")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const [requestID] = useState(() => crypto.randomUUID())
  return <form className="task-editor" onSubmit={async event => {
    event.preventDefault(); setPending(true); setError("")
    try {
      const task = await context.request<Task>("/api/tasks", {method: "POST", environment: context.environment, body: JSON.stringify({title, objective, acceptance_criteria: criteria.split("\n").map(value => value.trim()).filter(Boolean), parent_id: parent?.id, project_ids: project ? [project] : [], conversation_id: params.get("conversation") || undefined, request_id: requestID})})
      done(task)
    } catch (error) {setError(error instanceof Error ? error.message : String(error))} finally {setPending(false)}
  }}>
    <h2>{uiText(parent ? "添加子任务" : "创建任务")}</h2>
    <Field id={`${idPrefix}Title`} label={uiText("任务标题")} required><Input id={`${idPrefix}Title`} value={title} onChange={event => setTitle(event.target.value)} required maxLength={300} autoFocus /></Field>
    <Field id={`${idPrefix}Objective`} label={uiText("任务目标")} required><Textarea id={`${idPrefix}Objective`} value={objective} onChange={event => setObjective(event.target.value)} required rows={4} maxLength={16000} /></Field>
    <Field id={`${idPrefix}Criteria`} label={uiText("验收条件")} help={uiText("每行一条；执行成功后仍需明确验收。") }><Textarea id={`${idPrefix}Criteria`} value={criteria} onChange={event => setCriteria(event.target.value)} rows={3} maxLength={8000} /></Field>
    <Field id={`${idPrefix}Project`} label={uiText("关联项目")}><NativeSelect id={`${idPrefix}Project`} value={project} onChange={event => setProject(event.target.value)}><Option value="">{uiText("稍后配置")}</Option>{context.projects.map(item => <Option key={item.id} value={item.id}>{item.name}</Option>)}</NativeSelect></Field>
    <QueryError error={error} />
    <div className="task-actions"><Button type="submit" disabled={pending || !title.trim() || !objective.trim()}>{pending ? uiText("正在创建…") : uiText("创建任务")}</Button><Button type="button" variant="ghost" onClick={cancel} disabled={pending}>{uiText("取消")}</Button></div>
  </form>
}

