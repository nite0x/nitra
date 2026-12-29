import {uiText} from "@/shared/i18n"
import {useEffect, useRef, useState, useSyncExternalStore} from "react"
import {ArrowUpIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon} from "lucide-react"
import {PendingButton, IconButton} from "@/shared/ui/actions/button"
import {Button} from "@/shared/ui/primitives/button"
import {Input} from "@/shared/ui/primitives/input"
import {Textarea} from "@/shared/ui/primitives/textarea"
import type {ChatController} from "../runtime/controller"
import {cleanText, questionDraftKey, type Approval, type Question, type QuestionDraft} from "../model/messages"

function answerText(question: Question, draft?: QuestionDraft) {
  const choice = question.options?.find(option => option.label === draft?.choice)?.label;
  return [choice, draft?.text.trim()].filter(Boolean).join("\n\n");
}

// Both blocking requests and async message questions share the composer UI.
// The controller routes their answers through the corresponding protocol.
export function QuestionComposer({approval, controller}: {approval: Approval; controller: ChatController}) {
  const state = useSyncExternalStore(controller.subscribe, controller.getViewSnapshot);
  const key = questionDraftKey(approval, state.chat.id);
  const questions = approval.questions;
  if (!questions?.length) throw new Error("A question composer requires questions");
  const drafts = controller.questionDrafts.get(key) || {};
  const [index, setIndex] = useState(0);
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const question = questions[index];
  const draft = drafts[question.id] || {text: ""};
  const disabled = !!state.connectionFailure || !!state.answering || state.submitting || state.stopping || (approval.delivery === "async"
    ? approval.question_status === "pending" || !!state.session?.archived || !!state.chat.blocked || !!state.chat.external && (state.chat.busy || state.chat.status === "unknown") || state.chat.busy && (!state.chat.turn_id || !["running", "waiting"].includes(state.chat.status))
    : !state.chat.busy || state.chat.status === "stopping");
  const completed = questions.filter(q => answerText(q, drafts[q.id])).length;
  const update = (patch: Partial<QuestionDraft>) => {
    const next = {...drafts, [question.id]: {...draft, ...patch}};
    controller.setQuestionDraft(key, next); setError("");
  };
  /* biome-ignore lint/correctness/useExhaustiveDependencies: Changing the selected question must focus its newly mounted native field. */
  useEffect(() => {
    form.current?.querySelector<HTMLElement>('input:checked, input, textarea')?.focus();
  }, [question.id]);
  const submit = () => {
    if (disabled || approval.redacted) return;
    const missing = questions.findIndex(q => !answerText(q, drafts[q.id]));
    if (missing >= 0) { setIndex(missing); setError(uiText("请回答这个问题，或跳过此次问询")); return; }
    const answers = Object.fromEntries(questions.map(q => [q.id, [answerText(q, drafts[q.id])]]));
    if (Object.values(answers).some(([value]) => new TextEncoder().encode(value).length > 8000)) {
      setError(uiText("每个回答最多 8000 字节，请缩短后提交")); return;
    }
    void controller.answer(approval, "accept", answers);
  };
  return <form ref={form} data-request-id={approval.id} data-request-turn={approval.turn_id} className="chat-question-composer" aria-label={uiText("回答 Codex 问询")} onSubmit={event => {
    event.preventDefault(); submit();
  }} onKeyDown={event => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
      event.preventDefault(); submit();
    }
  }}>
    <div className="chat-question-heading" aria-live="polite"><span>{uiText("需要你的回答")}</span><span>{index + 1} / {questions.length}</span></div>
    {approval.delivery === "async" && <p className="m-0 text-xs text-muted-foreground">{approval.question_status === "pending" ? uiText("回答的投递结果未确认，请检查对话历史。你的选择已保留。") : uiText("回答会作为消息发送到当前对话。")}</p>}
    {questions.length > 1 && /* biome-ignore lint/a11y/useSemanticElements: These question-navigation buttons form an action group, not answer fields. */
    <div className="chat-question-tabs" role="group" aria-label={uiText("切换问题")}>{questions.map((q, i) => <Button key={q.id} type="button" variant={i === index ? "secondary" : "ghost"} size="sm" aria-pressed={i === index} disabled={disabled} onClick={() => {setIndex(i); setError("");}}>{answerText(q, drafts[q.id]) && <CheckIcon aria-hidden="true" />}{cleanText(q.header) || uiText("问题 {0}", i + 1)}</Button>)}</div>}
    <fieldset key={question.id} disabled={disabled} className="chat-question-fields">
      <legend>{cleanText(question.question || question.header)}</legend>
      {!!question.options?.length && <div className="chat-question-options">{question.options.map((option, i) => <label key={option.label} className="chat-question-option ui-choice" data-selected={draft.choice === option.label}>
        <input type="radio" name={`choice:${question.id}`} value={option.label} checked={draft.choice === option.label} onChange={() => update({choice: option.label})} />
        <span className="chat-question-option-number" aria-hidden="true">{i + 1}</span><span><strong>{cleanText(option.label)}</strong>{option.description && <span className="chat-question-option-description">{cleanText(option.description)}</span>}</span>
      </label>)}{question.isOther !== false && <label className="chat-question-option ui-choice" data-selected={draft.choice === ""}>
        <input type="radio" name={`choice:${question.id}`} value="" checked={draft.choice === ""} onChange={() => {update({choice: ""}); form.current?.querySelector<HTMLElement>('[name^="text:"]')?.focus();}} />
        <span className="chat-question-option-number" aria-hidden="true">{question.options.length + 1}</span><span><strong>{uiText("其他")}</strong><span className="chat-question-option-description">{uiText("填写自己的回答")}</span></span>
      </label>}</div>}
      {question.isSecret
        ? <Input name={`text:${question.id}`} type="password" autoComplete="off" aria-label={uiText("{0}（回答）", question.question)} value={draft.text} onChange={event => update({text: event.target.value})} placeholder={uiText("输入回答")} />
        : <Textarea name={`text:${question.id}`} aria-label={uiText("{0}（回答或补充）", question.question)} value={draft.text} onChange={event => update({text: event.target.value})} placeholder={draft.choice ? uiText("补充说明（可选）…") : uiText("输入你的回答…")} rows={2} maxLength={8000} />}
    </fieldset>
    {approval.redacted && <p role="alert">{uiText("授权范围无法安全显示，不能批准此请求。")}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="chat-question-actions">
      <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => void controller.answer(approval, "decline", {})}>{uiText("跳过问询")}</Button>
      <div className="chat-question-navigation">
        {questions.length > 1 && <><IconButton size="icon-sm" label={uiText("上一个问题")} disabled={disabled || index === 0} onClick={() => {setIndex(index - 1); setError("");}}><ChevronLeftIcon /></IconButton><IconButton size="icon-sm" label={uiText("下一个问题")} disabled={disabled || index === questions.length - 1} onClick={() => {setIndex(index + 1); setError("");}}><ChevronRightIcon /></IconButton></>}
        {state.chat.busy && !state.chat.external && <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => void controller.stop()}>{uiText("停止本轮")}</Button>}
        {index < questions.length - 1 ? <Button key="next" type="button" size="sm" disabled={disabled || !answerText(question, draft)} onClick={event => {event.preventDefault(); setIndex(index + 1); setError("");}}>{uiText("下一题")}<ChevronRightIcon /></Button> : <PendingButton key="submit" type="submit" size="sm" pending={state.answering === approval.id} pendingLabel={uiText("提交中…")} disabled={disabled || approval.redacted}>{uiText("提交回答{0}", questions.length > 1 ? `（${completed}/${questions.length}）` : "")}<ArrowUpIcon /></PendingButton>}
      </div>
    </div>
  </form>;
}
