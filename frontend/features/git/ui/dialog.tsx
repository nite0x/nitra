import {uiText} from "@/shared/i18n"
import {Action} from "@/shared/ui/actions/button"
import {Feedback} from "@/shared/ui/feedback/message"
import {ModalHeader, ModalFooter} from "@/shared/ui/layout/dialog"

export function GitDialog({
  title,
  children,
  progress,
  error,
  authHelp,
  result,
}: {
  title?: string
  children?: React.ReactNode
  progress?: string
  error?: string
  authHelp?: boolean
  result?: {title: string; output: string} | null
} = {}) {
  return (
    <>
      <ModalHeader id="gitTitle" title={title || uiText("Git 操作")} />
      {(!children || progress) && (
        <Feedback
          id="gitProgress"
          className="git-progress bg-muted text-muted-foreground"
          role="status"
          hidden={!progress}
        >
          {progress}
        </Feedback>
      )}
      {(!children || error) && (
        <Feedback id="gitError" tone="error" hidden={!error}>
          {error}
        </Feedback>
      )}
      {(!children || authHelp) && (
        <Feedback id="gitAuthHelp" className="bg-muted" hidden={!authHelp}>
          <span>{uiText("在终端完成一次登录，接入的凭证助手会保存并供页面复用。")}</span>
          <Action action="git-fetch-terminal" variant="default">
            {uiText("在终端登录并获取分支 ↗")}
          </Action>
        </Feedback>
      )}
      {(!children || result) && (
        <Feedback id="gitResult" role="status" className="git-result bg-muted" hidden={!result}>
          <strong id="gitResultTitle">{result?.title}</strong>
          <pre id="gitOutput">{result?.output}</pre>
        </Feedback>
      )}
      <div id="gitContent">{children}</div>
      {!title && <ModalFooter closeLabel={uiText("关闭")} />}
    </>
  )
}
