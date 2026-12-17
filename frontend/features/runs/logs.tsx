import { redactExecution } from "@/entities/conversations/execution"
import { Copy, Pause, Play, SquareTerminal } from "lucide-react"
import { BatchProgress } from "@/entities/conversations/batch-progress"
import { Fragment, useLayoutEffect, useRef, useState } from "react"
import { uiText as t } from "@/shared/i18n"
import { SearchField } from "@/shared/ui/forms/search-field"
import { FilterGroup } from "@/shared/ui/actions/filter-group"
import { Button } from "@/shared/ui/primitives/button"
import { done, type Run } from "./model"

function highlight(line: string, search: string) {
  if (!search) return line
  const at = line.toLowerCase().indexOf(search)
  if (at < 0) return line
  return (
    <Fragment>
      {line.slice(0, at)}
      <mark>{line.slice(at, at + search.length)}</mark>
      {line.slice(at + search.length)}
    </Fragment>
  )
}

export function RunLog({ row, visible = true }: { row: Run; visible?: boolean }) {
  const [text, setText] = useState("")
  const [level, setLevel] = useState(0)
  const [follow, setFollow] = useState(true)
  const [copied, setCopied] = useState("")
  const area = useRef<HTMLDivElement>(null)
  const filter = text.trim().toLowerCase()
  const safeOutput = redactExecution(row.output || "")
  const lines = safeOutput
    .split(/\r?\n/)
    .map((line, index) => ({
      line,
      index,
      level: /\b(error|failed|fatal|panic)\b|错误|失败/i.test(line) ? 2 : /\bwarn(ing)?\b|警告/i.test(line) ? 1 : 0,
    }))
    .filter((l) => l.line)
  const filtered = lines.filter((l) => (!level || l.level === level) && l.line.toLowerCase().includes(filter))
  const last = filtered.at(-1)?.index
  useLayoutEffect(() => {
    const el = area.current
    if (visible && el && follow && last != null) el.scrollTop = el.scrollHeight
  }, [visible, follow, last])
  if (row.log_error) return <p role="alert">{t("日志文件已变更或不可读")}</p>
  return (
    <section className="rc-log">
      {row.kind === "process" && <BatchProgress output={safeOutput} />}
      <div className="rc-bar">
        <h3>
          <SquareTerminal />
          {t("日志")}
        </h3>
        <Button size="xs" variant="ghost" onClick={() => setFollow(!follow)}>
          {follow ? <Pause /> : <Play />}
          {follow ? t("暂停跟随") : t("跟随最新")}
        </Button>
        {!!filtered.length && <Button
          size="xs"
          variant="ghost"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(filtered.map((l) => l.line).join("\n"))
              setCopied(t("已复制"))
            } catch {
              setCopied(t("复制失败"))
            }
          }}
        >
          <Copy />
          {copied || t("复制")}
        </Button>}
      </div>
      <SearchField className="rc-log-search" label={t("搜索日志")} value={text} onChange={setText} />
      <FilterGroup
        className="rc-log-level"
        label={t("日志")}
        value={level}
        onChange={setLevel}
        options={[t("全部"), t("警告"), t("错误")].map((label, value) => ({
          label, value, count: value ? lines.filter((line) => line.level === value).length : lines.length,
        }))}
      />
      <div
        className="rc-lines"
        ref={area}
        onScroll={(e) => {
          const el = e.currentTarget
          if (el.scrollHeight - el.scrollTop - el.clientHeight > 12) setFollow(false)
        }}
      >
        {filtered.map((l) => (
          <div key={l.index} data-level={l.level}>
            {highlight(l.line, filter)}
          </div>
        ))}
        {!filtered.length && (lines.length ? t("没有匹配的日志") : done(row.status) ? t("暂无日志") : t("等待日志输出"))}
      </div>
    </section>
  )
}
