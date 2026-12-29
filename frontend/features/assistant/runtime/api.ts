import type {
  AssistantLiveState,
  AssistantProfile,
  AssistantProvider,
  AssistantStateResponse,
  MemoryCategory,
  PersonalMemory,
  ProviderModelOption,
  TimelineItem,
} from "../model/types"

export type BotRequest = string | {token:string;topic:number}
function requestHeaders(request:BotRequest):Record<string,string> {
  return typeof request==="string" ? {"X-CSRF-Token":request} : {"X-CSRF-Token":request.token,"X-Nitra-Topic":String(request.topic)}
}

export async function requestJSON<T>(csrfToken: BotRequest, path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...requestHeaders(csrfToken),
    ...(options.body ? {"Content-Type": "application/json"} : {}),
  }
  const response = await fetch(path, {...options, headers: {...headers, ...(options.headers as Record<string, string> | undefined)}})
  const text = await response.text()
  let data: unknown = {}
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = {error: text}
    }
  }
  if (!response.ok) {
    const msg = (data as {error?: string})?.error || `HTTP ${response.status}`
    throw new Error(msg)
  }
  return data as T
}

export function fetchAssistantState(csrfToken: BotRequest) {
  return requestJSON<AssistantStateResponse>(csrfToken, "/api/assistant/state")
}

export function fetchAssistantTimeline(csrfToken: BotRequest, beforeId: number, limit = 60) {
  const q = new URLSearchParams({limit: String(limit)})
  if (beforeId > 0) q.set("before", String(beforeId))
  return requestJSON<{items: TimelineItem[]; has_more: boolean}>(csrfToken, `/api/assistant/timeline?${q.toString()}`)
}

export function updateAssistantProfile(
  csrfToken: BotRequest,
  patch: {dispatch?: Partial<AssistantProfile["dispatch"]>; provider?: AssistantProvider; model?: string; reasoning_effort?: string},
) {
  return requestJSON<{profile: AssistantProfile}>(csrfToken, "/api/assistant/profile", {
    method: "PUT",
    body: JSON.stringify(patch),
  })
}

export function assistantRequestID() {
  return crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),
    value => value.toString(16).padStart(2, "0")).join("")
}

export function sendAssistantMessage(csrfToken: BotRequest, text: string, newTopic: boolean, request_id: string, readOnly?: boolean) {
  return requestJSON<{user_item: TimelineItem; reply_item: TimelineItem; live: AssistantLiveState}>(
    csrfToken,
    "/api/assistant/messages",
    {method: "POST", body: JSON.stringify({text,new_topic:newTopic,request_id,read_only:readOnly})},
  )
}

export function stopAssistantRun(csrfToken: BotRequest) {
  return requestJSON<{live: AssistantLiveState}>(csrfToken, "/api/assistant/stop", {method: "POST"})
}

export function markAssistantRead(csrfToken: BotRequest, upToId = 0) {
  return requestJSON<{profile: AssistantProfile}>(csrfToken, "/api/assistant/read", {
    method: "POST",
    body: JSON.stringify({up_to_id: upToId}),
  })
}

export function fetchPersonalMemories(csrfToken: BotRequest, query = "", category = "") {
  const q = new URLSearchParams()
  if (query.trim()) q.set("q", query.trim())
  if (category) q.set("category", category)
  const suffix = q.toString() ? `?${q.toString()}` : ""
  return requestJSON<{memories: PersonalMemory[]}>(csrfToken, `/api/assistant/memories${suffix}`)
}

export function savePersonalMemory(
  csrfToken: BotRequest,
  input: {id?: number; topic_key?: string; category: MemoryCategory; title: string; content: string; pinned?: boolean; excluded?: boolean},
) {
  if (input.id) {
    return requestJSON<{memory: PersonalMemory; action: string}>(csrfToken, `/api/assistant/memories/${input.id}`, {
      method: "PUT",
      body: JSON.stringify(input),
    })
  }
  return requestJSON<{memory: PersonalMemory; action: string}>(csrfToken, "/api/assistant/memories", {
    method: "POST",
    body: JSON.stringify(input),
  })
}

export function deletePersonalMemory(csrfToken: BotRequest, id: number) {
  return requestJSON<{deleted_id: number}>(csrfToken, `/api/assistant/memories/${id}`, {method: "DELETE"})
}

export async function fetchProviderModels(csrfToken: BotRequest, provider: AssistantProvider): Promise<ProviderModelOption[]> {
  try {
    const data = await requestJSON<{models?: ProviderModelOption[]}>(
      csrfToken,
      `/api/agents/chat-options?provider=${encodeURIComponent(provider)}`,
    )
    return Array.isArray(data.models) ? data.models : []
  } catch {
    return []
  }
}

export function subscribeAssistantStream(
  csrfToken: BotRequest,
  onEvent: (state: AssistantLiveState) => void,
  onError?: () => void,
): () => void {
  const controller = new AbortController()
  let stopped = false

  const connect = async () => {
    while (!stopped && !controller.signal.aborted) {
      try {
        const response = await fetch("/api/assistant/stream", {
          headers: {...requestHeaders(csrfToken)},
          signal: controller.signal,
        })
        if (!response.ok || !response.body) {
          throw new Error(`HTTP ${response.status}`)
        }
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ""
        while (!stopped) {
          const {done, value} = await reader.read()
          if (done) break
          buffer += decoder.decode(value, {stream: true})
          let boundary = buffer.indexOf("\n\n")
          while (boundary >= 0) {
            const chunk = buffer.slice(0, boundary)
            buffer = buffer.slice(boundary + 2)
            for (const line of chunk.split("\n")) {
              if (line.startsWith("data:")) {
                const raw = line.slice(5).trim()
                if (raw) {
                  try {
                    onEvent(JSON.parse(raw) as AssistantLiveState)
                  } catch {
                    // ignore malformed SSE chunk
                  }
                }
              }
            }
            boundary = buffer.indexOf("\n\n")
          }
        }
      } catch {
        if (stopped || controller.signal.aborted) return
        onError?.()
      }
      await new Promise(resolve => setTimeout(resolve, 2000))
    }
  }

  void connect()
  return () => {
    stopped = true
    controller.abort()
  }
}

export function delegationTool<T>(csrfToken: BotRequest, tool: string, input: object, request_id?: string) {
  return requestJSON<T>(csrfToken, "/api/assistant/delegation", {
    method: "POST", body: JSON.stringify({tool, input, request_id}),
  })
}
