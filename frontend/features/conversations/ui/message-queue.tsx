import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  QueueItemPrimitive,
  createMessageQueue,
  useAuiState,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessage,
} from "@assistant-ui/react"
import {useEffectEvent, useEffect, useLayoutEffect, useMemo, useRef, useState} from "react"
import {uiText} from "@/shared/i18n"
import {Button} from "@/shared/ui/primitives/button"
import type {ChatController} from "../runtime/controller"
import {useChatState} from "../runtime/use-chat-state"

function prompt(text: string): AppendMessage {
  return {
    role: "user",
    content: [{type: "text", text}],
    createdAt: new Date(),
    attachments: [],
    metadata: {custom: {}},
    parentId: null,
    sourceId: null,
    runConfig: undefined,
  }
}

type Props = {
  controller: ChatController
  send: (text: string, images: string[], queued?: boolean) => Promise<void>
}

// Keep the queue driver separate from the live composer. Registering a queue
// on that composer would intercept normal sends and native turn/steer.
export function ConversationQueue({controller, send}: Props) {
  const {busy, status, blocked, restore} = useChatState(controller, (s) => ({
    busy: s.chat.busy,
    status: s.chat.status,
    restore: s.draftRestore,
    blocked:
      s.submitting ||
      s.stopping ||
      s.chat.external ||
      !!s.chat.blocked ||
      s.managing ||
      !!s.session?.archived,
  }))
  const composing = useAuiState(
    (s) =>
      !!s.composer.text || !!s.composer.attachments.length || !!s.composer.quote || !!s.composer.dictation,
  )
  const canQueue = useAuiState(
    (s) =>
      !!s.composer.text.trim() &&
      !s.composer.attachments.length &&
      !s.composer.quote &&
      !s.composer.dictation,
  )
  const sendRef = useRef(send)
  useLayoutEffect(() => {
    sendRef.current = send
  })
  const [pending, setPending] = useState(false)
  const [, refresh] = useState(0)
  const queue = useMemo(() => {
    const driver = createMessageQueue({
      async run(message) {
        driver.hold()
        const text = message.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n")
        setPending(true)
        try {
          await sendRef.current(text, [], true)
        } catch (error) {
          controller.setError((error as Error).message)
          throw error
        } finally {
          setPending(false)
        }
      },
    })
    driver.hold()
    return driver
  }, [controller])
  useLayoutEffect(() => {
    if (controller.getSnapshot().draftRestore !== restore) return
    queue.clear()
    for (const text of controller.queuedDrafts) queue.adapter.enqueue(prompt(text))
    refresh((n) => n + 1)
    return queue.subscribe(() => {
      controller.queuedDrafts = [...queue.adapter.steerItems, ...queue.adapter.items].map(
        (item) => item.prompt,
      )
      controller.attachmentsChanged()
      refresh((n) => n + 1)
    })
  }, [controller, queue, restore])
  const count = queue.adapter.items.length + queue.adapter.steerItems.length
  function advance() {
    const s = controller.getSnapshot()
    if (
      composing ||
      !count ||
      blocked ||
      pending ||
      s.chat.busy ||
      s.submitting ||
      s.draft ||
      controller.draftAttachments.length ||
      controller.draftQuote ||
      !controller.canSend()
    )
      return
    queue.notifyBusy()
    queue.notifyIdle()
    queue.release()
    queue.hold()
  }
  const onCompletion = useEffectEvent(advance)
  const running = useRef(false)
  useEffect(() => {
    const completed = running.current && !busy && status === "completed"
    running.current = busy
    if (completed) onCompletion()
  }, [busy, status])
  if (!count && (!busy || !canQueue)) return null
  return (
    <div className="nitra-queue">
      {count > 0 && <QueueList queue={queue} />}
      {busy && canQueue && (
        <Button
          size="xs"
          variant="ghost"
          disabled={blocked || pending || count >= 12}
          onClick={() => {
            const text = controller.getSnapshot().draft.trim()
            if (!text || controller.draftAttachments.length || controller.draftQuote) return
            queue.adapter.enqueue(prompt(text))
            controller.setDraft("")
          }}
        >
          {uiText("排队")}
        </Button>
      )}
      {!busy && count > 0 && (
        <Button size="xs" variant="ghost" disabled={blocked || pending || composing} onClick={advance}>
          {uiText("发送下一条")}
        </Button>
      )}
    </div>
  )
}

const messages: ThreadMessage[] = []
function QueueList({queue}: {queue: ReturnType<typeof createMessageQueue>}) {
  const adapter = {...queue.adapter}
  const runtime = useExternalStoreRuntime({messages, queue: adapter, onNew: async () => {}})
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <section aria-label={uiText("待发送")}>
        <ComposerPrimitive.Queue>
          {() => (
            <div className="nitra-queue-row">
              <QueueItemPrimitive.Text />
              <QueueItemPrimitive.Steer>{uiText("优先处理")}</QueueItemPrimitive.Steer>
              <QueueItemPrimitive.Remove>{uiText("移除")}</QueueItemPrimitive.Remove>
            </div>
          )}
        </ComposerPrimitive.Queue>
      </section>
    </AssistantRuntimeProvider>
  )
}
