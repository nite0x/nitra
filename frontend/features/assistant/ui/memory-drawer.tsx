import {useCallback, useEffect, useState} from "react"
import {Brain, Pencil, Pin, Plus, Search, Trash2, X} from "lucide-react"
import {uiText} from "@/shared/i18n"
import {Button} from "@/shared/ui/primitives/button"
import {Input} from "@/shared/ui/primitives/input"
import {Textarea} from "@/shared/ui/primitives/textarea"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {deletePersonalMemory, fetchPersonalMemories, savePersonalMemory} from "../runtime/api"
import type {MemoryCategory, PersonalMemory} from "../model/types"

const CATEGORIES: {value: "" | MemoryCategory; label: string}[] = [
  {value: "", label: "全部"},
  {value: "preference", label: "偏好"},
  {value: "goal", label: "目标"},
  {value: "workflow", label: "习惯"},
  {value: "fact", label: "事实"},
  {value: "project_note", label: "项目备注"},
]

export function categoryLabel(category: string): string {
  const found = CATEGORIES.find(item => item.value === category)
  return uiText(found ? found.label : "事实")
}

interface MemoryDrawerProps {
  open: boolean
  csrfToken: string
  refreshTick: number
  onClose: () => void
  onChanged: (count: number) => void
}

export function MemoryDrawer({open, csrfToken, refreshTick, onClose, onChanged}: MemoryDrawerProps) {
  const [query, setQuery] = useState("")
  const [category, setCategory] = useState<"" | MemoryCategory>("")
  const [memories, setMemories] = useState<PersonalMemory[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [editing, setEditing] = useState<{
    id?: number
    title: string
    topic_key: string
    category: MemoryCategory
    content: string
    pinned: boolean
    excluded?: boolean
  } | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    if (!open) return
    setLoading(true)
    setError("")
    try {
      const data = await fetchPersonalMemories(csrfToken, query, category)
      setMemories(data.memories || [])
      if (!query.trim() && !category) {
        onChanged((data.memories || []).length)
      }
    } catch (err) {
      setError((err as Error).message || uiText("读取个人记忆失败"))
    } finally {
      setLoading(false)
    }
  }, [open, csrfToken, query, category, onChanged])

  useEffect(() => {
    if (!open) return
    void refreshTick
    const timer = setTimeout(() => {
      void load()
    }, query ? 180 : 0)
    return () => clearTimeout(timer)
  }, [open, query, refreshTick, load])

  if (!open) return null

  const startCreate = () => {
    setEditing({title: "", topic_key: "", category: "preference", content: "", pinned: false})
  }

  const startEdit = (mem: PersonalMemory) => {
    setEditing({
      id: mem.id,
      title: mem.title,
      topic_key: mem.topic_key || "",
      category: mem.category,
      content: mem.content,
      pinned: mem.pinned,
      excluded: mem.excluded,
    })
  }

  const handleSave = async () => {
    if (!editing) return
    if (!editing.title.trim() || !editing.content.trim()) {
      setError(uiText("请填写记忆标题和内容"))
      return
    }
    setSaving(true)
    setError("")
    try {
      await savePersonalMemory(csrfToken, editing)
      setEditing(null)
      await load()
    } catch (err) {
      setError((err as Error).message || uiText("保存失败"))
    } finally {
      setSaving(false)
    }
  }

  const handleTogglePin = async (mem: PersonalMemory) => {
    try {
      await savePersonalMemory(csrfToken, {
        id: mem.id,
        topic_key: mem.topic_key,
        category: mem.category,
        title: mem.title,
        content: mem.content,
        pinned: !mem.pinned,
        excluded: mem.excluded,
      })
      await load()
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const handleDelete = async (mem: PersonalMemory) => {
    if(!window.confirm(uiText("确认删除这条个人记忆？")))return
    try {
      await deletePersonalMemory(csrfToken, mem.id)
      await load()
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <aside className="nitra-assistant-drawer" aria-label={uiText("个人记忆")}>
      <div className="nitra-assistant-drawer-header">
        <div className="nitra-assistant-drawer-title">
          <Brain size={15} aria-hidden="true" />
          <span>{uiText("个人记忆")}</span>
        </div>
        <div className="nitra-assistant-drawer-actions">
          <Button type="button" variant="ghost" size="sm" onClick={startCreate}>
            <Plus size={14} aria-hidden="true" />
            <span>{uiText("新增")}</span>
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" onClick={onClose} aria-label={uiText("关闭个人记忆")}>
            <X size={14} aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div className="nitra-assistant-drawer-hint">
        {uiText("明确要求 Bot 记住偏好，或开启自动保存项目事实。可随时纠正、排除或删除。")}
      </div>

      <div className="nitra-assistant-drawer-filters">
        <div className="nitra-assistant-search-box">
          <Search size={13} aria-hidden="true" />
          <Input
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder={uiText("搜索个人记忆…")}
            aria-label={uiText("搜索个人记忆")}
          />
        </div>
        <div className="nitra-assistant-category-pills" role="tablist" aria-label={uiText("记忆分类")}>
          {CATEGORIES.map(item => (
            <button
              key={item.value || "all"}
              type="button"
              role="tab"
              aria-selected={category === item.value}
              className={category === item.value ? "active" : undefined}
              onClick={() => setCategory(item.value)}
            >
              {uiText(item.label)}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="nitra-assistant-error" role="alert">
          {error}
        </div>
      )}

      {editing && (
        <div className="nitra-assistant-memory-editor">
          <Input
            value={editing.title}
            onChange={event => setEditing({...editing, title: event.target.value})}
            placeholder={uiText("记忆标题（如：分支命名习惯）")}
          />
          <div className="nitra-assistant-memory-editor-row">
            <NativeSelect
              value={editing.category}
              onChange={event => setEditing({...editing, category: event.target.value as MemoryCategory})}
              aria-label={uiText("分类")}
            >
              {CATEGORIES.filter(c => c.value !== "").map(c => (
                <Option key={c.value} value={c.value}>
                  {uiText(c.label)}
                </Option>
              ))}
            </NativeSelect>
            <Input
              value={editing.topic_key}
              onChange={event => setEditing({...editing, topic_key: event.target.value})}
              placeholder={uiText("主题键（可选，如 branch-naming）")}
            />
          </div>
          <Textarea
            rows={3}
            value={editing.content}
            onChange={event => setEditing({...editing, content: event.target.value})}
            placeholder={uiText("详细内容…")}
          />
          <label className="nitra-assistant-pin-check">
            <input
              type="checkbox"
              checked={editing.pinned}
              onChange={event => setEditing({...editing, pinned: event.target.checked})}
            />
            <span>{uiText("置顶（每次开启新上下文都会自动带上）")}</span>
          </label>
          <label className="nitra-assistant-pin-check">
            <input type="checkbox" checked={!!editing.excluded}
              onChange={event => setEditing({...editing, excluded: event.target.checked})}/>
            <span>{uiText("从后续上下文中排除")}</span>
          </label>
          <div className="nitra-assistant-memory-editor-actions">
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>
              {uiText("取消")}
            </Button>
            <Button type="button" size="sm" disabled={saving} onClick={() => void handleSave()}>
              {saving ? uiText("保存中…") : uiText("保存")}
            </Button>
          </div>
        </div>
      )}

      <div className="nitra-assistant-memory-list">
        {loading && memories.length === 0 ? (
          <div className="nitra-assistant-empty-muted">{uiText("加载中…")}</div>
        ) : memories.length === 0 ? (
          <div className="nitra-assistant-empty-muted">
            {query || category ? uiText("没有匹配的记忆") : uiText("还没有记忆。可以直接告诉 Bot 要记住的偏好。")}
          </div>
        ) : (
          memories.map(mem => (
            <article key={mem.id} className="nitra-assistant-memory-card">
              <div className="nitra-assistant-memory-card-top">
                <div className="nitra-assistant-memory-meta">
                  <span className="nitra-assistant-badge">{categoryLabel(mem.category)}</span>
                  <span className="nitra-assistant-source-tag">
                    {mem.source === "auto" ? uiText("自动提炼") : uiText("手动")}
                  </span>
                  {mem.excluded && <span className="nitra-assistant-pin-tag">{uiText("已排除")}</span>}
                  {mem.pinned && <span className="nitra-assistant-pin-tag">{uiText("已置顶")}</span>}
                </div>
                <div className="nitra-assistant-memory-card-actions">
                  <button
                    type="button"
                    className={mem.pinned ? "active" : undefined}
                    title={mem.pinned ? uiText("取消置顶") : uiText("置顶")}
                    aria-label={mem.pinned ? uiText("取消置顶") : uiText("置顶")}
                    onClick={() => void handleTogglePin(mem)}
                  >
                    <Pin size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    title={uiText("编辑")}
                    aria-label={uiText("编辑")}
                    onClick={() => startEdit(mem)}
                  >
                    <Pencil size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    title={uiText("删除")}
                    aria-label={uiText("删除")}
                    onClick={() => void handleDelete(mem)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>
              <h4 className="nitra-assistant-memory-title">{mem.title}</h4>
              <p className="nitra-assistant-memory-body">{mem.content}</p>
            </article>
          ))
        )}
      </div>
    </aside>
  )
}
