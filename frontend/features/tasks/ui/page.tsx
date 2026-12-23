import {useEffect, useState} from "react"
import type {TaskPageContext} from "@/entities/tasks/model"
import {uiText} from "@/shared/i18n"
import {ResourceListHeader} from "@/shared/ui/layout/resource-list"
import {TaskDetail} from "./detail"
import {TaskCreateForm} from "./create"

export function TasksPage({context}: {context: TaskPageContext}) {
  const [path, query] = context.route.split("?")
  const id = path.match(/^\/tasks\/([\w-]+)$/)?.[1]
  const params = new URLSearchParams(query)
  const project = params.get("project")
  const conversation = params.get("conversation")
  const scope = JSON.stringify([project, conversation])
  // Keep unsent drafts mounted across project and conversation switches.
  const [forms, setForms] = useState<{key: string; route: string}[]>([])
  useEffect(() => {
    if (id !== "new") return
    setForms(current => current.some(form => form.key === scope) ? current : [...current, {key: scope, route: context.route}])
  }, [id, scope, context.route])

  if (!id) return null
  if (id !== "new") return <TaskDetail key={id} id={id} context={context} />
  return <div className="task-resource-page resource-list-page workspace-pane" data-surface={context.surface || "main"}>
    <ResourceListHeader className="task-page-header" id="tasksHeading" title={uiText("创建任务")}>{null}</ResourceListHeader>
    {forms.map((form, index) => {
      const finish = (route?: string) => {
        setForms(current => current.filter(item => item.key !== form.key))
        if (route) context.navigate(route)
        else if (context.closeResource) context.closeResource()
        else if (conversation) context.openConversation(conversation)
        else context.navigate(project ? `/projects/${encodeURIComponent(project)}` : "/sessions")
      }
      return <div key={form.key} hidden={form.key !== scope} inert={form.key !== scope}>
        <TaskCreateForm idPrefix={`taskCreate${index || ""}`} context={{...context, route: form.route}}
          done={task => finish(`/tasks/${task.id}`)}
          cancel={() => finish()} />
      </div>
    })}
  </div>
}
