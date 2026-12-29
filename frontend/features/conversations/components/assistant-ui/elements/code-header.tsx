import type {CodeHeaderProps} from "@assistant-ui/react-markdown"
import type {ReactNode} from "react"
import {CheckIcon, CopyIcon} from "lucide-react"
import {Button} from "@/shared/ui/primitives/button"
import {useCopyToClipboard} from "@/shared/hooks/use-copy-to-clipboard"
import {uiText} from "@/shared/i18n"
import {TooltipIconButton} from "./tooltip-icon-button"

export function CodeHeader({ language, code, children }: CodeHeaderProps & { children?: ReactNode }) {
  const { isCopied, copyFailed, copyToClipboard } = useCopyToClipboard();
  const onCopy = () => {
    if (!code || isCopied) return;
    void copyToClipboard(code);
  };

  return (
    <div className="aui-code-header-root border-border/50 bg-muted/50 mt-3 flex items-center justify-between gap-2 rounded-t-lg border border-b-0 px-3.5 py-1.5 text-xs">
      <span className="aui-code-header-language text-muted-foreground min-w-0 truncate font-medium" title={language}>
        {language || uiText("代码")}
      </span>
      <div className="flex shrink-0 items-center gap-2">
        {children}
        <TooltipIconButton type="button" tooltip={uiText("复制")} onClick={onCopy}>
          {!isCopied && (
            <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />
          )}
          {isCopied && (
            <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />
          )}
        </TooltipIconButton>
        <span role="status" className="sr-only">{isCopied ? uiText("已复制到剪贴板") : ""}</span>
        {copyFailed && <span role="status" className="text-destructive">{uiText("复制失败")}</span>}
      </div>
    </div>
  );
}

export function PreviewSwitch({label, preview, onChange}: {label: string; preview: boolean; onChange: (preview: boolean) => void}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: These display-mode buttons form an action group, not a form fieldset.
    <div role="group" aria-label={label} className="flex items-center gap-1">
      <Button type="button" variant={preview ? "ghost" : "secondary"} size="xs" aria-pressed={!preview} onClick={() => onChange(false)}>{uiText("源码")}</Button>
      <Button type="button" variant={preview ? "secondary" : "ghost"} size="xs" aria-pressed={preview} onClick={() => onChange(true)}>{uiText("预览")}</Button>
    </div>
  );
}
