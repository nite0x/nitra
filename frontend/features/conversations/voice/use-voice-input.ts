import {createContext, useContext, useMemo, useEffect, useRef, useState, type RefObject} from "react"
import type {DictationAdapter} from "@assistant-ui/react"
import {CodexVoiceInput, type VoiceInputState} from "./client"
import {uiText} from "@/shared/i18n"

import type {ChatController} from "../runtime/controller"

export const VoiceContext = createContext<{state: VoiceInputState; error: string; active: boolean}>({
  state: "idle",
  error: "",
  active: false,
})
export const useVoiceInput = () => useContext(VoiceContext)

export function useCodexDictation(
  root: RefObject<HTMLElement | null>,
  controller?: ChatController,
  maxLength = 32000,
) {
  const session = useRef<CodexVoiceInput | undefined>(undefined)
  const [state, setState] = useState<VoiceInputState>("idle")
  const [error, setError] = useState("")

  const adapter = useMemo<DictationAdapter>(
    () => ({
      disableInputDuringDictation: true,
      listen() {
        session.current?.cancel()
        const starts = new Set<() => void>()
        const fragments = new Set<(result: DictationAdapter.Result) => void>()
        const ends = new Set<(result: DictationAdapter.Result) => void>()
        let finish!: () => void
        const done = new Promise<void>((resolve) => {
          finish = resolve
        })
        const live: DictationAdapter.Session = {
          status: {type: "starting"},
          stop: () => {
            current.stop()
            return done
          },
          cancel: () => current.cancel(),
          onSpeechStart: (fn) => {
            starts.add(fn)
            return () => starts.delete(fn)
          },
          onSpeechEnd: (fn) => {
            ends.add(fn)
            return () => ends.delete(fn)
          },
          onSpeech: (fn) => {
            fragments.add(fn)
            return () => fragments.delete(fn)
          },
        }
        setError("")
        const baseline = controller?.getSnapshot().draft ?? root.current?.querySelector<HTMLTextAreaElement>(".aui-composer-input")?.value ?? ""
        const separator = baseline && !baseline.endsWith(" ") ? " " : ""
        let transcript = ""
        const current = new CodexVoiceInput({
          state(next) {
            if (next === "idle") {
              live.status = {type: "ended", reason: "stopped"}
              finish()
              for (const fn of ends) fn({transcript})
            }
            if (session.current !== current) return
            if (next === "listening") {
              live.status = {type: "running"}
              for (const fn of starts) fn()
            }
            setState(next)
            if (next === "idle") {
              session.current = undefined
              requestAnimationFrame(() => {
                if (
                  !session.current &&
                  !document.hidden &&
                  !document.documentElement.hasAttribute("data-workspace-inactive") &&
                  !root.current?.closest("[hidden], [inert]")
                )
                  root.current?.querySelector("textarea")?.focus()
              })
            }
          },
          transcript(fragment) {
            if (session.current !== current) return
            // Codex emits partial words. Feed the cumulative transcript as
            // interim text so assistant-ui adds its separator just once.
            if (!transcript) fragment = fragment.trimStart()
            if (!fragment) return
            const room = Math.max(0, maxLength - baseline.length - separator.length - transcript.length)
            transcript += fragment.slice(0, room)
            if (room) for (const fn of fragments) fn({transcript, isFinal: false})
            if (fragment.length > room) {
              setError(uiText("草稿已达到字数上限，听写已停止。"))
              current.stop()
            }
          },
          error(message) {
            if (session.current === current) setError(message)
          },
        })
        session.current = current
        void current.start()
        return live
      },
    }),
    [root, controller, maxLength],
  )

  const active = state !== "idle"
  useEffect(() => {
    if (!active) return
    const cancel = () => session.current?.cancel()
    const hidden = () => {
      if (
        document.hidden ||
        document.documentElement.hasAttribute("data-workspace-inactive") ||
        root.current?.closest("[hidden], [inert]") ||
        !root.current?.querySelector(".aui-composer-input")
      )
        cancel()
    }
    const observer = new MutationObserver(hidden)
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["hidden", "inert", "data-workspace-inactive"],
    })
    document.addEventListener("visibilitychange", hidden)
    window.addEventListener("pagehide", cancel)
    window.addEventListener("workhub:assistant-hide", cancel)
    return () => {
      const current = session.current
      session.current = undefined
      current?.cancel()
      observer.disconnect()
      document.removeEventListener("visibilitychange", hidden)
      window.removeEventListener("pagehide", cancel)
      window.removeEventListener("workhub:assistant-hide", cancel)
    }
  }, [root, active])

  return {state, error, active: state !== "idle", adapter}
}
