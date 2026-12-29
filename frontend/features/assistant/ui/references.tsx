import {useRef, useState} from "react"
import {Popover} from "radix-ui"
import {Plus, X} from "lucide-react"
import {Button} from "@/shared/ui/primitives/button"
import {IconButton} from "@/shared/ui/actions/button"
import {Input} from "@/shared/ui/primitives/input"
import {uiText as t} from "@/shared/i18n"
import {delegationTool, fetchPersonalMemories, requestJSON, type BotRequest} from "../runtime/api"
import type {AccessResponse} from "../model/types"

type Reference = {label: string; text: string}
const sources = ["引用项目", "引用对话", "引用运行任务", "引用记忆"] as const
type Source = (typeof sources)[number]

async function options(auth: BotRequest, source: Source): Promise<Reference[]> {
  switch (source) {
    case "引用项目": {
      const {projects} = await delegationTool<{
        projects: {name: string; id: string; environment_id: string}[]
      }>(auth, "list_projects", {})
      return projects.map((p) => ({
        label: p.name,
        text: `project_id=${p.id} environment_id=${p.environment_id}`,
      }))
    }
    case "引用对话": {
      const {sessions} = await delegationTool<{
        sessions: {name: string; id: string; environment_id: string}[]
      }>(auth, "list_sessions", {})
      return sessions.map((s) => ({
        label: s.name || s.id,
        text: `session_id=${s.id} environment_id=${s.environment_id}`,
      }))
    }
    case "引用运行任务": {
      const {runs} = await delegationTool<{
        runs: {title: string; session_id: string; run_id: string; environment_id: string}[]
      }>(auth, "agent_runs", {})
      return runs.map((r) => ({
        label: r.title || r.run_id,
        text: `session_id=${r.session_id} run_id=${r.run_id} environment_id=${r.environment_id}`,
      }))
    }
    case "引用记忆": {
      const {access} = await requestJSON<AccessResponse>(auth, "/api/assistant/access")
      if (!access.memory) throw new Error(t("Bot 记忆已关闭"))
      const {memories} = await fetchPersonalMemories(auth)
      return memories
        .filter((m) => !m.excluded && !m.topic_key?.startsWith("bot-project/"))
        .map((m) => ({label: m.title, text: "personal_memory_search: " + m.title + " #" + m.id}))
    }
  }
}

export function useReferences(auth: {token: string; topic: number}, report: (error: string) => void) {
  const [refs, update] = useState<Reference[]>([])
  const [open, show] = useState(false)
  const [choices, list] = useState<Reference[]>()
  const [query, search] = useState("")
  const [loading, wait] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  async function choose(source: Source) {
    wait(true)
    try {
      list(await options(auth, source))
    } catch (e) {
      report((e as Error).message)
      show(false)
    } finally {
      wait(false)
    }
  }
  async function attach(files: File[]) {
    try {
      if (files.reduce((n, f) => n + f.size, 0) > 32768)
        throw new Error(t("请选择总计不超过 32 KiB 的文本文件"))
      const added = await Promise.all(
        files.map(async (f) => ({
          label: f.name,
          text: new TextDecoder("utf-8", {fatal: true}).decode(await f.arrayBuffer()),
        })),
      )
      if (added.some((r) => !r.text || r.text.includes("\0"))) throw new Error(t("请选择文本文件"))
      update((prev) => Array.from(new Map([...prev, ...added].map((item) => [item.text, item])).values()))
    } catch (e) {
      report((e as Error).message)
    }
  }
  return {
    refs,
    restore: update,
    attach,
    clear: () => update([]),
    text: refs.map((r) => `<reference name=${JSON.stringify(r.label)}>\n${r.text}\n</reference>`).join("\n"),
    controls: (
      <>
        <input
          hidden
          type="file"
          multiple
          ref={file}
          onChange={(e) => {
            void attach(Array.from(e.target.files || []))
            e.target.value = ""
          }}
        />
        <Popover.Root
          open={open}
          onOpenChange={(value) => {
            show(value)
            search("")
            list(undefined)
          }}
        >
          <Popover.Trigger asChild>
            <IconButton size="icon-sm" label={t("添加引用")}>
              <Plus />
            </IconButton>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content className="bot-pop shadcn-scope" align="start" side="top" collisionPadding={8}>
              <div className="bot-menu bot-references">
                {choices ? (
                  <>
                    <Input placeholder={t("搜索")} value={query} onChange={(e) => search(e.target.value)} />
                    {!choices.length && <small>{t("暂无可用引用")}</small>}
                    {choices
                      .filter((r) => r.label.toLowerCase().includes(query.toLowerCase()))
                      .map((r) => (
                        <Button
                          variant="ghost"
                          size="sm"
                          key={r.text}
                          title={r.text}
                          onClick={() => {
                            update((prev) =>
                              prev.some((item) => item.text === r.text) ? prev : [...prev, r],
                            )
                            show(false)
                          }}
                        >
                          <span className="truncate">{r.label}</span>
                        </Button>
                      ))}
                  </>
                ) : (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        show(false)
                        file.current?.click()
                      }}
                    >
                      {t("添加文本文件")}
                    </Button>
                    {sources.map((source) => (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={loading}
                        key={source}
                        onClick={() => void choose(source)}
                      >
                        {t(source)}
                      </Button>
                    ))}
                  </>
                )}
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        {refs.length > 0 && (
          <div className="bot-ref-tags">
            {refs.map((r, i) => (
              <Button
                type="button"
                variant="secondary"
                size="xs"
                key={r.text}
                title={t("移除引用 {0}", r.label)}
                onClick={() => update((prev) => prev.filter((_, index) => index !== i))}
              >
                <span className="truncate">{r.label}</span>
                <X />
              </Button>
            ))}
          </div>
        )}
      </>
    ),
  }
}
