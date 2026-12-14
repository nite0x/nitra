import {useEffect, useState} from "react"
import {ListTodo} from "lucide-react"
import type {ChatController} from "../runtime/controller"
import {useChatState} from "../runtime/use-chat-state"
import {uiText} from "@/shared/i18n"
import {Button} from "@/shared/ui/primitives/button"

/** Conversation lifetime stays independent; linked tasks only add navigation. */
export function ConversationTaskReference({controller}: {controller: ChatController}) {
  const session = useChatState(controller, state => state.session?.id)
  const [tasks, setTasks] = useState<{id: string; title: string; status: string}[]>([])
  useEffect(() => {
    if (!session || !controller.options.openTask) {setTasks([]); return}
    let disposed = false
    let abort: AbortController | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = () => {
      clearTimeout(timer)
      if (disposed || document.hidden || controller.options.pane?.host.hidden || document.documentElement.hasAttribute("data-workspace-inactive")) return
      abort?.abort(); abort = new AbortController()
      const current = abort
      void controller.options.request<{tasks: {id: string; title: string; status: string}[]}>(`/api/sessions/${encodeURIComponent(session)}/tasks`, {signal: current.signal}).then(result => {
        if (!disposed && !current.signal.aborted) setTasks(Array.isArray(result.tasks) ? result.tasks : [])
      }).catch(() => { /* Task links remain a local read; a transient failure preserves visible references. */ }).finally(() => {
        if (!disposed && !current.signal.aborted) timer = setTimeout(load, 10000)
      })
    }
    const visibility = () => {if (document.hidden || controller.options.pane?.host.hidden || document.documentElement.hasAttribute("data-workspace-inactive")) {clearTimeout(timer); abort?.abort()} else load()}
    load()
    document.addEventListener("visibilitychange", visibility)
    ;(controller.options.pane?.host || window).addEventListener("workhub:page-visibility", visibility)
    return () => {disposed = true; abort?.abort(); clearTimeout(timer); document.removeEventListener("visibilitychange", visibility); (controller.options.pane?.host || window).removeEventListener("workhub:page-visibility", visibility)}
  }, [controller, session])
  if (!tasks.length) return null
  return <nav className="chat-task-references" aria-label={uiText("关联任务")}>{tasks.map(task => <Button type="button" key={task.id} size="xs" variant="ghost" title={task.title} onClick={() => controller.options.openTask?.(task.id)}><ListTodo aria-hidden="true" /><span>{task.title}</span></Button>)}</nav>
}
