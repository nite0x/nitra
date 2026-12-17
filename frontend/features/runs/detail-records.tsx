import { redactExecution } from "@/entities/conversations/execution"
import { Check, ChevronRight, FileCode2, Terminal } from "lucide-react"
import { useCallback, useMemo, useState } from "react"
import { uiText as t, uiLocale } from "@/shared/i18n"
import { Button } from "@/shared/ui/primitives/button"
import { Mark, type Controls } from "./common"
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
          {row.cwd && row.session && (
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

export function Topology({ row, onStep }: { row: Run; onStep: (id: string) => void }) {
  if (!row.children?.length) return <small>{t("暂无子活动")}</small>
  return (
    <div className="rc-topology">
      <div><Mark row={row} />{t("主 Agent")}</div>
      <ul>
        {row.children.map(child => {
          const step = row.steps?.find(s => s.id === child.step_id)
          const body = <>
            <strong title={redactExecution(child.id)}>{redactExecution(child.path || child.id)}</strong>
            {child.model && <small>{redactExecution(child.model)}</small>}
            {step && <span>{stepName(step)}</span>}
            <small>{stateName(child.status)}{step && <ChevronRight aria-hidden="true" />}</small>
          </>
          return <li key={child.id}>{step ?
            <button type="button" onClick={() => onStep(step.id)}>{body}</button> :
            <div>{body}</div>}</li>
        })}
      </ul>
    </div>
  )
}

export function Records({ row, focus, limit }: { row: Run; focus?: string; limit?: number }) {
  const steps = row.steps || []
  const entries = new Map(row.entries?.map(e => [`${e.turn_id}|${e.id}`, e]))
  const [initial] = useState(focus || steps.at(-1)?.id)
  const focusStep = useCallback((element: HTMLElement | null) => {
    if (!element) return
    element.scrollIntoView({ block: "nearest" })
    element.querySelector("summary")?.focus({ preventScroll: true })
  }, [])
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
          return <div key={step.id} className="rc-record" ref={step.id === focus ? focusStep : undefined}>{summary}</div>
        return (
          <details key={step.id} open={step.id === initial} ref={step.id === focus ? focusStep : undefined}>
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
