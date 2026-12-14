import {QueryError} from "@/shared/ui/feedback/query-error"
import {useEffect, useRef, useState} from "react"
import {ExternalLink, Send} from "lucide-react"
import {uiText} from "@/shared/i18n"
import {useAPIQuery} from "@/shared/hooks/use-api-query"
import {Button} from "@/shared/ui/primitives/button"
import {Input} from "@/shared/ui/primitives/input"
import {Textarea} from "@/shared/ui/primitives/textarea"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {Field} from "@/shared/ui/forms/field"
import {ConsoleSection, InlineEmpty, timestamp} from "./parts"
import type {TaskViewProps} from "./view-types"

function safeURL(value: string) {try {const url = new URL(value); return ["https:", "http:"].includes(url.protocol) ? url.href : undefined} catch {return undefined}}
export function ResultsView(props: TaskViewProps) {
  const {data, busy, mutate} = props
  const [kind, setKind] = useState("summary")
  const [title, setTitle] = useState("")
  const [uri, setURI] = useState("")
  const [summary, setSummary] = useState("")
  return <>
    <ConsoleSection title={uiText("执行成果")}>{!data.artifacts.length ? <InlineEmpty>{uiText("添加 Commit、PR、文件、测试或审查结果引用。Agent 声明不会自动标记为验证通过。")}</InlineEmpty> : <ul className="task-artifact-list">{data.artifacts.map(artifact => <li key={artifact.id}><header><strong>{artifact.title}</strong><span>{artifact.kind} · {uiText(artifact.verified ? "已验证" : "待验证")}</span></header><p className="task-prose">{artifact.summary}</p>{safeURL(artifact.uri) ? <a href={safeURL(artifact.uri)} target="_blank" rel="noopener noreferrer">{artifact.uri}<ExternalLink aria-hidden="true" /></a> : <code className="task-path">{artifact.uri}</code>}</li>)}</ul>}
      <details className="task-disclosure"><summary>{uiText("添加成果引用")}</summary><form className="task-editor" onSubmit={event => {event.preventDefault(); void mutate("/artifacts", {kind, title, uri, summary, verified: false}).then(() => {setTitle(""); setURI(""); setSummary("")}).catch(() => {})}}><div className="task-form-grid"><Field id="taskArtifactKind" label={uiText("成果类型")}><NativeSelect id="taskArtifactKind" value={kind} onChange={event => setKind(event.target.value)}>{["summary", "commit", "pull_request", "file", "change", "test", "review", "document", "other"].map(value => <Option key={value} value={value}>{value}</Option>)}</NativeSelect></Field><Field id="taskArtifactTitle" label={uiText("标题")}><Input id="taskArtifactTitle" value={title} onChange={event => setTitle(event.target.value)} required maxLength={300} /></Field></div><Field id="taskArtifactURI" label={uiText("资源引用")}><Input id="taskArtifactURI" value={uri} onChange={event => setURI(event.target.value)} placeholder="https://… / path / commit SHA" /></Field><Field id="taskArtifactSummary" label={uiText("成果说明")}><Textarea id="taskArtifactSummary" value={summary} onChange={event => setSummary(event.target.value)} rows={3} /></Field><Button size="sm" type="submit" disabled={busy || !title.trim()}>{uiText("保存成果")}</Button></form></details>
    </ConsoleSection>
    <ConsoleSection title={uiText("验收记录")}>{data.acceptance.length ? <ul className="task-compact-list task-runs">{data.acceptance.map(result => <li key={result.id}><div><strong>{uiText(result.accepted ? "已验收" : "未通过验收")}</strong><p className="task-prose">{result.summary}</p><time dateTime={result.created_at}>{timestamp(result.created_at)}</time></div></li>)}</ul> : <InlineEmpty>{uiText("请在概览中核实验收条件并确认完成。")}</InlineEmpty>}</ConsoleSection>
    <DeliveryView {...props} />
    <ConsoleSection title={uiText("执行事件")}>{!data.events.length ? <InlineEmpty>{uiText("暂无事件。")}</InlineEmpty> : <ol className="task-event-list">{data.events.map(event => <li key={event.id}><time dateTime={event.created_at}>{timestamp(event.created_at)}</time><strong>{event.kind}</strong><p>{event.message}</p></li>)}</ol>}</ConsoleSection>
  </>
}
interface DeliveryCapability {issue_id: string; capabilities: string[]; error?: string; transitions?: {id: string; name: string}[]}
function DeliveryView({data, context, busy, mutate}: TaskViewProps) {
  const [selected, setSelected] = useState<string[]>([])
  const [summary, setSummary] = useState("")
  const [status, setStatus] = useState("")
  const [preview, setPreview] = useState<{hash: string; deliveries: {issue_id: string; comment: string; status?: string}[]} | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState("")
  const [previewing, setPreviewing] = useState(false)
  const [resolution, setResolution] = useState("")
  const [resolutionOutcome, setResolutionOutcome] = useState("succeeded")
  const pending = useRef(false)
  const alive = useRef(true)
  const version = useRef(0)
  const requestID = useRef(crypto.randomUUID())
  const capabilityQuery = useAPIQuery<{issues: DeliveryCapability[]}>(context.request, `/api/tasks/${data.task.id}/delivery/capabilities`, context.environment, context.active && data.issues.length > 0, 10000)
  const capabilities = new Map(capabilityQuery.data?.issues.map(issue => [issue.issue_id, issue]) || [])
  const canComment = selected.length > 0 && selected.every(id => capabilities.get(id)?.capabilities.includes("comment.create"))
  const canTransition = canComment && selected.every(id => capabilities.get(id)?.capabilities.includes("issue.transition"))
  const transitionOptions = selected.length ? (capabilities.get(selected[0])?.transitions || []).filter(option => selected.every(id => capabilities.get(id)?.transitions?.some(item => item.id === option.id))) : []
  const effectiveStatus = canTransition ? status : ""
  const invalidate = () => {version.current++; setPreview(null); setConfirmed(false); requestID.current = crypto.randomUUID()}
  useEffect(() => {alive.current = true; return () => {alive.current = false}}, [])
  const submit = async () => {
    if (pending.current || busy || !canComment || data.task.status !== "completed" || !summary.trim()) return
    setError("")
    pending.current = true
    const current = version.current
    if (!preview) {
      setPreviewing(true)
      try {
        const result = await context.request<{hash: string; deliveries: {issue_id: string; comment: string; status?: string}[]}>(`/api/tasks/${data.task.id}/delivery/preview`, {method: "POST", environment: context.environment, body: JSON.stringify({issue_ids: selected, summary, status: effectiveStatus})})
        if (alive.current && current === version.current) setPreview(result)
      } catch (cause) {if (alive.current && current === version.current) setError(cause instanceof Error ? cause.message : String(cause))}
      finally {pending.current = false; if (alive.current) setPreviewing(false)}
    } else {
      try {
        if (!confirmed) return
        await mutate("/delivery", {request_id: requestID.current, issue_ids: selected, summary, status: effectiveStatus, confirmed: true, preview_hash: preview.hash})
        if (alive.current && current === version.current) invalidate()
      } catch { /* Preserve the identity and preview for an explicit retry. */ }
      finally {pending.current = false}
    }
  }
  return <ConsoleSection title={uiText("Issue 回写")}>
    {data.task.status !== "completed" && <InlineEmpty>{uiText("任务通过验收后，才可确认回写。回写失败不影响任务完成状态。")}</InlineEmpty>}
    {!data.issues.length ? <InlineEmpty>{uiText("关联外部 Issue 后可以生成交付摘要。")}</InlineEmpty> : <form className="task-editor" onSubmit={event => {event.preventDefault(); void submit()}}>
      <QueryError error={capabilityQuery.error} retry={capabilityQuery.reload} />
      <fieldset className="task-delivery-issues" disabled={busy || previewing}><legend>{uiText("选择回写对象")}</legend>{data.issues.map(issue => {
        const source = capabilities.get(issue.issue_id)
        const allowed = source?.capabilities.includes("comment.create") || false
        return <div key={issue.issue_id}><label className="task-check"><input type="checkbox" checked={selected.includes(issue.issue_id)} disabled={!allowed} onChange={event => {setSelected(value => event.target.checked ? [...value, issue.issue_id] : value.filter(id => id !== issue.issue_id)); invalidate()}} />{issue.identifier} · {issue.title}</label>{!allowed && <p className="task-empty-copy">{source?.error || uiText(capabilityQuery.loading ? "正在检查来源权限…" : "此来源尚未授权评论回写。请在来源设置中检查连接权限。")}</p>}</div>
      })}</fieldset>
      <Field id="taskDeliverySummary" label={uiText("交付摘要")}><Textarea id="taskDeliverySummary" value={summary} disabled={busy || previewing} onChange={event => {setSummary(event.target.value); invalidate()}} rows={5} required /></Field>
      {canTransition && <Field id="taskDeliveryStatus" label={uiText("远程状态（可选）")} help={uiText("填写来源支持的目标状态标识，留空则只发表评论。状态修改也将包含在确认预览中。") }>{transitionOptions.length ? <NativeSelect id="taskDeliveryStatus" value={status} disabled={busy || previewing} onChange={event => {setStatus(event.target.value); invalidate()}}><Option value="">{uiText("仅发表评论")}</Option>{transitionOptions.map(option => <Option key={option.id} value={option.id}>{option.name}</Option>)}</NativeSelect> : <Input id="taskDeliveryStatus" value={status} disabled={busy || previewing} onChange={event => {setStatus(event.target.value); invalidate()}} />}</Field>}
      <QueryError error={error} />
      {preview && <div className="task-delivery-preview">{preview.deliveries.map(item => <section key={item.issue_id}><strong>{data.issues.find(issue => issue.issue_id === item.issue_id)?.identifier || item.issue_id}</strong><pre>{item.comment}</pre>{item.status && <p>{uiText("远程状态")}: {item.status}</p>}</section>)}<label className="task-check"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />{uiText("我确认将上述内容写入所选外部 Issue。")}</label></div>}
      <Button size="sm" type="submit" disabled={busy || previewing || !canComment || !summary.trim() || data.task.status !== "completed" || !!preview && !confirmed}><Send aria-hidden="true" />{uiText(preview ? "确认回写" : "预览回写内容")}</Button>
    </form>}
    {data.deliveries.length > 0 && <ul className="task-compact-list task-runs">{data.deliveries.map(delivery => <li key={delivery.id}><div><strong>{data.issues.find(issue => issue.issue_id === delivery.issue_id)?.identifier || delivery.issue_id} · {delivery.status}</strong><time dateTime={delivery.created_at}>{timestamp(delivery.created_at)}</time>{delivery.error && <p className="task-inline-error">{delivery.error}</p>}{delivery.status === "uncertain" && <div className="task-editor"><label className="task-check"><input type="checkbox" checked={resolution === delivery.id} disabled={busy} onChange={event => setResolution(event.target.checked ? delivery.id : "")} />{uiText("我已打开来源 Issue，核实此次评论和状态修改的实际结果。")}</label><NativeSelect aria-label={uiText("实际回写结果")} value={resolutionOutcome} disabled={busy} onChange={event => setResolutionOutcome(event.target.value)}><Option value="succeeded">{uiText("来源已应用此次回写")}</Option><Option value="failed">{uiText("已确认此次回写未完成，可以重试")}</Option></NativeSelect><Button type="button" size="sm" variant="outline" disabled={busy || resolution !== delivery.id} onClick={() => void mutate(`/deliveries/${delivery.id}/resolve`, {confirmed: true, outcome: resolutionOutcome}).then(() => {setResolution(""); invalidate()}).catch(() => {})}>{uiText("确认回写核实结果")}</Button></div>}</div></li>)}</ul>}
  </ConsoleSection>
}
