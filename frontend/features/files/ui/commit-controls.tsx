import {uiText} from "@/shared/i18n"
import {Button} from "@/shared/ui/primitives/button"

export type FileActionName = "stage" | "unstage" | "commit"
type Props = {
  selected: string[]
  message: string
  edit: (message: string) => void
  branch?: string
  path: string
  run: (action: FileActionName, title: string) => Promise<unknown>
}

export function CommitControls({selected, message, edit, branch, path, run}: Props) {
  const commit = async () => {
    if (!window.confirm(uiText("提交所选文件到 {0}？\n{1}", branch || path, path))) return
    if (await run("commit", uiText("提交所选文件"))) edit("")
  }
  return <>
    <div className="commit-actions">
      <Button size="xs" variant="outline" disabled={!selected.length} onClick={() => run("stage", uiText("暂存"))}>
        {uiText("暂存")}
      </Button>
      <Button size="xs" variant="outline" disabled={!selected.length} onClick={() => run("unstage", uiText("取消暂存"))}>
        {uiText("取消暂存")}
      </Button>
      <Button size="xs" variant="ghost" disabled={!selected.length} onClick={() =>
        edit(uiText("更新 {0}", selected.slice(0, 3).join(", ")) + (selected.length > 3 ? " …" : ""))
      }>
        {uiText("生成提交说明")}
      </Button>
    </div>
    <textarea className="rounded-md border p-2" value={message} onChange={e => edit(e.target.value)}
      placeholder={uiText("提交说明")} aria-label={uiText("提交说明")} />
    <Button size="sm" disabled={!selected.length || !message.trim()} onClick={commit}>
      {uiText("提交所选文件")} ({selected.length})
    </Button>
  </>
}
