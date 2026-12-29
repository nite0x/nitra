import {useEffect, useRef} from "react"
import type {AssistantRuntime} from "@assistant-ui/react"
import {createDraftPersistence} from "@/features/conversations/runtime/draft-persistence"
import {draftStorageKey, readLocalDraft} from "@/features/conversations/runtime/drafts"
import {requestJSON} from "./api"

type Reference = {label: string; text: string}
type Auth = {token: string; topic: number}
const readerKey = (id: number) => "nitra.bot." + id

export function forgetDraft(id: number) {
  localStorage.removeItem(draftStorageKey(readerKey(id)))
  if (localStorage.getItem("nitra.bot.blank") === String(id)) localStorage.removeItem("nitra.bot.blank")
}

export function useTopicReader(
  auth: Auth,
  runtime: AssistantRuntime,
  refs: Reference[],
  restoreRefs: (refs: Reference[]) => void,
  notice: (message: string) => void,
) {
  const store = useRef<ReturnType<typeof createDraftPersistence> | null>(null)
  const seen = useRef(refs)
  const current = useRef({text: "", refs, top: 0, bottom: true, dirty: false})
  useEffect(() => {
    const composer = runtime.thread.composer
    const state = current.current
    const key = readerKey(auth.topic)
    const persistence = createDraftPersistence({
      request: (path, options) => requestJSON(auth, path, options),
      key: () => key,
      enabled: () => state.dirty,
      connected: () => true,
      submitting: () => composer.getState().submission !== undefined,
      capture: () => ({
        text: state.text,
        images: [],
        project: "",
        settings: {},
        reading: {top: state.top, bottom: state.bottom, anchor: "", offset: 0},
        files: state.refs.map(({label, text}, i) => ({
          id: String(i),
          name: label,
          text,
          contentType: "text/plain",
        })),
      }),
      restore: (record) => {
        if (state.dirty) return
        state.text = record.text
        state.top = record.reading.top
        state.bottom = record.reading.bottom
        state.refs = (record.files || []).map((f) => ({label: f.name, text: f.text}))
        restoreRefs(state.refs)
        composer.setText(record.text)
      },
      notice: (message) => {
        if (message) notice(message)
      },
    })
    store.current = persistence
    const cached = readLocalDraft(key)
    if (cached) persistence.restore(cached)
    void persistence.load()
    const unsubscribe = composer.subscribe(() => {
      const {text, submission} = composer.getState()
      if (submission !== undefined || state.text === text) return
      state.text = text
      state.dirty = true
      persistence.changed()
    })
    const flush = () => {
      if (state.dirty) void persistence.flush()
    }
    window.addEventListener("pagehide", flush)
    return () => {
      window.removeEventListener("pagehide", flush)
      unsubscribe()
      flush()
      persistence.dispose()
      store.current = null
    }
  }, [auth, runtime, restoreRefs, notice])
  useEffect(() => {
    const state = current.current
    if (seen.current === refs) return
    seen.current = refs
    if (state.refs === refs || !store.current) return
    state.refs = refs
    state.dirty = true
    store.current.changed()
  }, [refs])
  return {
    beforeClear: async () => {
      const state = current.current
      await store.current?.flush()
      state.dirty = false
    },
    scroll: (view: HTMLElement) => {
      const state = current.current
      if (!state.bottom) view.scrollTo({top: state.top, behavior: "instant"})
      const save = () => {
        if (!view.clientHeight) return
        state.top = view.scrollTop
        state.bottom = view.scrollHeight - view.scrollTop - view.clientHeight < 32
        state.dirty = true
        store.current?.changed()
      }
      view.addEventListener("scroll", save)
      return () => view.removeEventListener("scroll", save)
    },
  }
}
