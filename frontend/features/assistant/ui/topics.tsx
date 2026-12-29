import {forgetDraft} from "../runtime/reader"
import {useEffect, useState, useRef} from "react"
import {Popover} from "radix-ui"
import {ChevronDown, Ellipsis, History, SquarePen, LoaderCircle, X} from "lucide-react"
import {uiText as t} from "@/shared/i18n"
import {Button} from "@/shared/ui/primitives/button"
import {IconButton} from "@/shared/ui/actions/button"
import {Input} from "@/shared/ui/primitives/input"
import {requestJSON, type BotRequest} from "../runtime/api"
import {Overlay} from "./delegation"

export type Topic = {
  id: number
  title: string
  exchanged: number
  pinned: boolean
  unread: boolean
  busy: boolean
  snippet?: string
}
type Action = "rename" | "pin" | "unpin" | "clear" | "delete"
type Edit = (row: Topic, action: Action) => void
export function listTopics(token: string, q = "", offset = 0, id?: number) {
  const params = new URLSearchParams({q, offset: String(offset)})
  if (id !== undefined) params.set("topic", String(id))
  return requestJSON<{items: Topic[]; last?: number}>(token, "/api/assistant/topics?" + params)
}
export function freshID() {
  const parts = crypto.getRandomValues(new Uint32Array(2))
  return ((parts[0] % 1048576) + 1) * 4294967296 + parts[1]
}
function group(row: Topic) {
  if (row.pinned) return t("已固定")
  const date = new Date(row.exchanged)
  const today = new Date()
  const age =
    (Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) -
      Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())) /
    86400000
  return age <= 0
    ? t("今天")
    : age === 1
      ? t("昨天")
      : age < 7
        ? t("过去 7 天")
        : age < 30
          ? t("过去 30 天")
          : t("更早")
}
function Actions({row, edit}: {row: Topic; edit: Edit}) {
  return (
    <div className="bot-menu">
      <Button variant="ghost" size="sm" onClick={() => edit(row, "rename")}>
        {t("重命名")}
      </Button>
      <Button variant="ghost" size="sm" onClick={() => edit(row, row.pinned ? "unpin" : "pin")}>
        {row.pinned ? t("取消固定") : t("固定话题")}
      </Button>
      <Button variant="ghost" size="sm" className="text-destructive" onClick={() => edit(row, "delete")}>
        {t("删除话题")}
      </Button>
    </div>
  )
}

function HistoryList({
  token,
  id,
  select,
  create,
  edit,
  revision,
}: {
  token: string
  id: number
  select: (id: number) => void
  create: () => void
  edit: Edit
  revision: number
}) {
  const [query, search] = useState("")
  const [rows, setRows] = useState<Topic[]>([])
  const [more, setMore] = useState(false)
  const [index, highlight] = useState(0)
  const [error, fail] = useState("")
  const [offset, page] = useState(0)
  const lastRevision = useRef(revision)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let valid = true
    const previous = lastRevision.current
    lastRevision.current = revision
    if (previous !== revision && offset) {
      page(0)
      return
    }
    listTopics(token, query, offset)
      .then(({items}) => {
        if (!valid) return
        setRows((prev) => [...prev.slice(0, offset), ...items])
        setMore(items.length === 40)
        fail("")
      })
      .catch((e) => {
        if (valid) fail(e.message)
      })
    return () => {
      valid = false
    }
  }, [query, offset, token, revision])
  useEffect(() => {
    list.current?.children[index]?.scrollIntoView({block: "nearest"})
  }, [index])
  return (
    <div className="bot-history">
      <div className="flex items-center justify-between">
        <strong>{t("历史话题")}</strong>
        <IconButton size="icon-sm" label={t("新话题")} onClick={create}>
          <SquarePen />
        </IconButton>
      </div>
      <div className="flex items-center">
        <Input
          type="search"
          aria-label={t("搜索话题")}
          placeholder={t("搜索标题和消息")}
          value={query}
          onChange={(e) => {
            search(e.target.value)
            page(0)
            highlight(0)
            setRows([])
            setMore(false)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === "Enter" && rows[index]) {
              e.preventDefault()
              e.stopPropagation()
              select(rows[index].id)
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault()
              highlight(Math.max(0, Math.min(rows.length - 1, index + (e.key === "ArrowDown" ? 1 : -1))))
            }
          }}
        />
        {query && (
          <IconButton
            label={t("清空搜索")}
            onClick={() => {
              search("")
              page(0)
              highlight(0)
            }}
          >
            <X />
          </IconButton>
        )}
      </div>
      {error && <div role="alert">{error}</div>}
      <div className="bot-history-list" ref={list}>
        {rows.map((row, i) => (
          <div key={row.id}>
            {(!i || group(rows[i - 1]) !== group(row)) && <small>{group(row)}</small>}
            <div className="bot-history-row" data-current={id === row.id} data-focus={i === index}>
              <button type="button" title={row.title} onClick={() => select(row.id)}>
                <span>{row.title || t("新话题")}</span>
                {row.snippet && <small>{row.snippet}</small>}
              </button>
              {row.busy ? (
                <LoaderCircle size={13} className="nitra-spin" />
              ) : (
                row.unread && <i role="img" aria-label={t("未读")} />
              )}
              <Popover.Root>
                <Popover.Trigger asChild>
                  <IconButton size="icon-xs" label={t("话题操作")}>
                    <Ellipsis />
                  </IconButton>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content className="bot-pop shadcn-scope" align="end" collisionPadding={8}>
                    <Actions row={row} edit={edit} />
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            </div>
          </div>
        ))}
        {!rows.length && !error && <small>{t("暂无话题")}</small>}
        {more && (
          <Button size="sm" variant="ghost" onClick={() => page(rows.length)}>
            {t("加载更多")}
          </Button>
        )}
      </div>
    </div>
  )
}

type Props = {
  beforeClear: () => Promise<void>
  token: string
  id: number
  row?: Topic
  revision: number
  select: (id: number, reset?: boolean) => void
  create: () => void
  memory: () => void
  settings: () => void
  refresh: () => void
}
export function useTopicHeader({
  beforeClear,
  token,
  id,
  row,
  revision,
  select,
  create,
  memory,
  settings,
  refresh,
}: Props) {
  const [panel, show] = useState("")
  const [dialog, ask] = useState<{row: Topic; action: Action}>()
  const [error, fail] = useState("")
  const [saving, save] = useState(false)
  const close = () => show("")
  async function apply(target: Topic, action: Action, value?: string) {
    const auth: BotRequest = {token, topic: target.id}
    save(true)
    try {
      if (target.id === id && (action === "delete" || action === "clear")) await beforeClear()
      await requestJSON(auth, "/api/assistant/topics", {
        method: "POST",
        body: JSON.stringify({action, value}),
      })
      ask(undefined)
      if (action === "delete" || action === "clear") {
        forgetDraft(target.id)
        if (target.id === id) select(action === "delete" ? freshID() : id, true)
      }
      refresh()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      save(false)
    }
  }
  const edit: Edit = (row, action) => {
    close()
    fail("")
    if (action === "pin" || action === "unpin") void apply(row, action)
    else ask({row, action})
  }
  const label = row?.title || t("新话题")
  const pop = (name: string, trigger: React.ReactNode, body: React.ReactNode) => (
    <Popover.Root open={panel === name} onOpenChange={(v) => show(v ? name : "")}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align={name === "title" ? "start" : "end"}
          sideOffset={6}
          collisionPadding={8}
          className="bot-pop shadcn-scope"
          onOpenAutoFocus={(e) => {
            if (name === "title") e.preventDefault()
          }}
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          {body}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
  const start = () => {
    close()
    create()
  }
  const rename = dialog?.action === "rename"
  return {
    title: (
      <span className="nitra-assistant-identity">
        <img src="/nitra.svg" alt="" width={16} height={16} />
        Bot <span>/</span>
        {pop(
          "title",
          <Button
            size="sm"
            variant="ghost"
            className="min-w-0"
            aria-label={t("话题操作")}
            title={label}
            disabled={!row}
            onDoubleClick={() => row && edit(row, "rename")}
          >
            <span className="truncate">{label}</span>
            <ChevronDown />
          </Button>,
          row && <Actions row={row} edit={edit} />,
        )}
      </span>
    ),
    actions: (
      <div className="nitra-assistant-controls">
        {pop(
          "history",
          <IconButton size="icon-sm" label={t("历史话题")}>
            <History />
          </IconButton>,
          <HistoryList
            token={token}
            id={id}
            select={(id) => {
              close()
              select(id)
            }}
            create={start}
            edit={edit}
            revision={revision}
          />,
        )}
        <IconButton size="icon-sm" label={t("新话题")} onClick={start}>
          <SquarePen />
        </IconButton>
        {pop(
          "more",
          <IconButton size="icon-sm" label={t("更多操作")}>
            <Ellipsis />
          </IconButton>,
          <div className="bot-menu">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                close()
                memory()
              }}
            >
              {t("记忆管理")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                close()
                settings()
              }}
            >
              {t("Bot 设置")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!row}
              className="text-destructive"
              onClick={() => row && edit(row, "clear")}
            >
              {t("清空当前话题")}
            </Button>
          </div>,
        )}
      </div>
    ),
    dialog: dialog ? (
      <Overlay
        title={rename ? t("重命名") : dialog.action === "delete" ? t("删除话题") : t("清空当前话题")}
        close={() => ask(undefined)}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void apply(dialog.row, dialog.action, String(new FormData(e.currentTarget).get("name") || ""))
          }}
        >
          {rename ? (
            <Input autoFocus required maxLength={120} name="name" defaultValue={dialog.row.title} />
          ) : (
            <p>
              {t(
                "将永久移除「{0}」中的消息和短期上下文。长期记忆、Agent 对话和运行记录会保留。",
                dialog.row.title,
              )}
            </p>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="flex justify-end gap-2 mt-4">
            <Button type="button" variant="ghost" onClick={() => ask(undefined)}>
              {t("取消")}
            </Button>
            <Button disabled={saving} type="submit" variant={rename ? "default" : "destructive"}>
              {t("确认")}
            </Button>
          </div>
        </form>
      </Overlay>
    ) : (
      error && <div role="alert">{error}</div>
    ),
  }
}
