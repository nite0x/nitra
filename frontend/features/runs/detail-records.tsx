import {hostCapabilities} from "@/shared/lib/host-capabilities"
import { redactExecution } from "@/entities/conversations/execution"
import { Check, ChevronRight, FileCode2, Terminal } from "lucide-react"
import { useMemo, useState } from "react"
import { uiText as t, uiLocale } from "@/shared/i18n"
import { Button } from "@/shared/ui/primitives/button"
import type { Controls } from "./common"
import { reviewFiles } from "./detail-model"
import { failed, stateName, stepName, totals, type Run } from "./model"

export function RunFiles({ row, controls, review }: { row: Run; controls: Controls; review?: boolean }) {
  const files = useMemo(() => reviewFiles(row), [row])
  if (!files.length) return <small>{t("此任务暂无文件变更")}</small>
  const [added, deleted] = totals(row)
  return (
    <section className="rc-diffs">
      <h3>
        {t("文件变更")} · {files.length}　{!files.some(file => file.counts_unknown) && <><span className="rc-add">+{added}</span> <span className="rc-del">−{deleted}</span></>}
      </h3>
      {files.map(file => (
        <details key={JSON.stringify([file.binding_id,file.path])} open={review || files.length <= 3}>
          <summary className="rc-file">
            <ChevronRight aria-hidden="true" />
            <span>{redactExecution(file.path)}</span>
            {!file.counts_unknown && <small><span className="rc-add">+{file.additions}</span> <span className="rc-del">−{file.deletions}</span></small>}
          </summary>
          {file.patches.length ? file.patches.map((patch, n) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: Immutable patch previews follow the order of edits within this file.
            <pre key={n}>
              {redactExecution(patch).split("\n").map((line, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: Diff source lines are stateless and can repeat.
                <span key={i} className={line.startsWith("+") ? "rc-add" : line.startsWith("-") ? "rc-del" : undefined}>
                  {line || " "}
                </span>
              ))}
            </pre>
          )) : <p>{t("此文件没有可显示的文本差异，或差异预览已达到长度上限。")}</p>}
          {hostCapabilities.projectTools && row.cwd && row.session && (
            <Button type="button" size="xs" variant="ghost"
              onClick={() => controls.go(row, { route: "/files", file: { path: file.path, cwd: row.cwd, sessionId: row.session, bindingId:file.binding_id, line: file.line } })}>
              <FileCode2 /> {t("打开当前文件")}
            </Button>
          )}
        </details>
      ))}
    </section>
  )
}

export function Records({ row, limit }: { row: Run; limit?: number }) {
  const steps = row.steps || []
  const entries = new Map(row.entries?.map(e => [`${e.turn_id}|${e.id}`, e]))
  const [initial] = useState(steps.at(-1)?.id)
  if (!steps.length) return <small>{t("暂无执行记录")}</small>
  return (
    <section className="rc-records">
      {steps.slice(limit ? -limit : 0).reverse().map(step => {
        const entry = entries.get(step.id)
        const started = entry?.started_at_ms
        const duration = step.duration ?? entry?.duration_ms
        const title = stepName(step)
        const status = step.status && stateName(step.status)
        const text = entry?.command || entry?.text
        const summary = <>
          {step.kind === "command" ? <Terminal aria-hidden="true" /> :
            step.status === "completed" ? <Check aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
          <span>{title}</span>
          {status && <small className={failed(step.status) ? "rc-del" : undefined}>{status}</small>}
          {duration != null && duration > 0 && <small>{duration} ms</small>}
        </>
        if (!started && !text && !entry?.output && !entry?.cwd && entry?.exit_code == null)
          return <div key={step.id} className="rc-record">{summary}</div>
        return (
          <details key={step.id} open={step.id === initial}>
            <summary className="rc-record">{summary}</summary>
            {started != null && started > 0 && <time>{new Date(started).toLocaleString(uiLocale())}</time>}
            {entry?.cwd && <p>{redactExecution(entry.cwd)}</p>}
            {text && <pre>{redactExecution(text)}</pre>}
            {entry?.output && <pre>{redactExecution(entry.output)}</pre>}
            {entry?.exit_code != null && <small>{t("退出码 {0}", entry.exit_code)}</small>}
          </details>
        )
      })}
    </section>
  )
}
