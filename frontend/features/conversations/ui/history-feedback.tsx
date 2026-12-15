import {uiText} from "@/shared/i18n"
import {Alert, AlertDescription, AlertTitle} from "@/shared/ui/primitives/alert"
import {Button} from "@/shared/ui/primitives/button"
import {EmptyState} from "@/shared/ui/feedback/empty-state"
import type {AgentProvider} from "../model/messages"

export function HistoryUnavailable() {
  return <EmptyState title={uiText("历史记录尚未加载")}
    description={uiText("这是一条已有对话，当前没有可显示的消息。请重试读取历史，或在原生终端中检查会话。")} />;
}

export function HistoryFeedback({error, code, provider, loading, running, hasMessages, onRetry}: {
  error: string; code?: string; provider: AgentProvider; loading: boolean; running: boolean; hasMessages: boolean; onRetry: () => void;
}) {
  if (running && code === "history_timeout") {
    return <details className="shrink-0 border-b px-4 py-2 text-xs text-muted-foreground" data-history-feedback>
      <summary className="cursor-pointer">{uiText("较早的消息加载超时，本轮仍在进行")}</summary>
      <div className="mt-2 grid justify-items-start gap-2">
        <Button type="button" size="sm" variant="outline" disabled={loading} onClick={onRetry}>{loading ? uiText("正在重试…") : uiText("重试读取历史")}</Button>
        <pre className="max-h-24 overflow-auto whitespace-pre-wrap wrap-anywhere">{error}</pre>
      </div>
    </details>;
  }
  let title = uiText("历史记录读取失败");
  let guidance = uiText("请稍后重试，或在原生终端中检查登录、网络和会话状态。");
  if (code === "history_timeout") {
    title = uiText("历史记录读取超时");
    guidance = uiText("Agent 未能及时返回历史记录，请检查网络连接后重试。");
  } else if (code === "history_session_unavailable") {
    title = uiText("Agent 暂时无法读取此会话");
    guidance = provider === "agy"
      ? uiText("请在 Antigravity 原生终端的 /resume 中检查此会话。如果列在 Other 下，请按提示导入，再刷新 Nitra 的会话列表并打开导入后的新会话。此错误不代表历史已删除。")
      : uiText("会话列表中可能仍保留记录。请在原生终端中检查此会话后重试；此错误不代表历史已删除。");
  } else if (code === "history_auth_required") {
    title = uiText("需要重新登录 Agent");
    guidance = provider === "agy" ? uiText("请在终端运行 agy 或 agy acp --login 完成登录后重试。") : provider === "opencode" ? uiText("请在终端运行 opencode auth login 完成认证后重试。") : provider === "pi" ? uiText("请在终端运行 pi 并执行 /login 完成认证后重试。") : uiText("请在原生终端完成登录后重试。");
  }
  return <Alert variant="destructive" className="max-h-[40%] shrink-0 overflow-y-auto rounded-none" data-history-feedback>
    <AlertTitle>{title}</AlertTitle>
    <AlertDescription className="min-w-0 gap-2">
      <p>{guidance}</p>
      {hasMessages && <p>{uiText("已保留当前显示的消息，历史记录可能不完整。")}</p>}
      <Button type="button" size="sm" variant="outline" disabled={loading} onClick={onRetry}>{loading ? uiText("正在重试…") : uiText("重试读取历史")}</Button>
      <details className="w-full min-w-0">
        <summary className="cursor-pointer">{uiText("错误详情")}</summary>
        <pre className="mt-2 whitespace-pre-wrap wrap-anywhere text-xs">{error}</pre>
      </details>
    </AlertDescription>
  </Alert>;
}
