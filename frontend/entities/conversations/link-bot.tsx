import {currentBotTopic} from "./bot-topic"
import {useState} from "react"
import {DropdownMenu} from "radix-ui"
import {uiText} from "@/shared/i18n"

export function LinkBot({
  session,
  environment,
  request,
  className,
  run,
}: {
  session: string
  run?: string
  environment?: string
  request: (path: string, options: RequestInit) => Promise<unknown>
  className: string
}) {
  const [message, setMessage] = useState("")
  return (
    <DropdownMenu.Item
      className={className}
      disabled={!!message}
      onSelect={(event) => {
        event.preventDefault()
        setMessage(uiText("保存中…"))
        currentBotTopic(async () =>
          await request("/api/assistant/topics", {headers: {"X-Environment-ID": "local"}}) as {last?: number; items: {id: number}[]}
        ).then(topic => request("/api/assistant/links", {
          method: "POST",
          headers: {"X-Environment-ID": "local","X-Nitra-Topic":String(topic)},
          body: JSON.stringify({session_id: session, run_id: run, environment_id: environment || "local"}),
        })).then(
          () => setMessage(uiText("已关联到 Bot")),
          (e) => setMessage(e.message),
        )
      }}
    >
      <span aria-live="polite">{message || uiText("关联到 Bot")}</span>
    </DropdownMenu.Item>
  )
}
