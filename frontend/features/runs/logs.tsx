import { Copy, Pause, Play, SquareTerminal } from "lucide-react"
import { BatchProgress } from "@/entities/conversations/batch-progress"
import { Fragment, useLayoutEffect, useRef, useState } from "react"
import { uiText as t } from "@/shared/i18n"
import { Input } from "@/shared/ui/primitives/input"
import { Button } from "@/shared/ui/primitives/button"
import type { Run } from "./model"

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

export function RunLog({ row }: { row: Run }) {
  const [text, setText] = useState("")
  const [level, setLevel] = useState(0)
  const [follow, setFollow] = useState(true)
  const [copied, setCopied] = useState("")
  const area = useRef<HTMLDivElement>(null)
  const filter = text.trim().toLowerCase()
  const lines = (row.output || "")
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
    if (el && follow && last != null) el.scrollTop = el.scrollHeight
  }, [follow, last])
  if (row.log_error) return <p role="alert">{t("日志文件已变更或不可读")}</p>
  return (
    <section className="rc-log">
      {row.kind === "process" && <BatchProgress output={row.output} />}
      <div className="rc-bar">
        <h3>
          <SquareTerminal />
          {t("日志")}
        </h3>
        <Button size="xs" variant="ghost" onClick={() => setFollow(!follow)}>
          {follow ? <Pause /> : <Play />}
          {follow ? t("暂停跟随") : t("跟随最新")}
        </Button>
        <Button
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
        </Button>
      </div>
      <Input
        type="search"
        placeholder={t("搜索日志")}
        aria-label={t("搜索日志")}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="rc-modes">
        {[t("全部"), t("警告"), t("错误")].map((name, i) => (
          <button type="button" key={name} aria-pressed={i === level} onClick={() => setLevel(i)}>
            {name} {i ? lines.filter((l) => l.level === i).length : lines.length}
          </button>
        ))}
      </div>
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
        {!filtered.length && (lines.length ? t("没有匹配的日志") : t("等待日志输出"))}
      </div>
    </section>
  )
}
