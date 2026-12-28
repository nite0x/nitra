"use client";

import "@assistant-ui/react-markdown/styles/dot.css";

import {type CodeHeaderProps, MarkdownTextPrimitive, type MarkdownTextPrimitiveProps, type SyntaxHighlighterProps, memoizeMarkdownComponents, useIsMarkdownCodeBlock} from "@assistant-ui/react-markdown"
import remarkGfm from "remark-gfm";
import {createContext, type FC, type ReactNode, memo, useContext, useMemo, useRef, useState} from "react"
import {type TextMessagePartProps, useAuiState} from "@assistant-ui/react"
import {CheckIcon, CopyIcon, WrapTextIcon} from "lucide-react"

import {TooltipIconButton} from "./tooltip-icon-button"
import {Button} from "@/shared/ui/primitives/button"
import {useCopyToClipboard} from "@/shared/hooks/use-copy-to-clipboard"
import {cn} from "@/shared/lib/utils"
import {uiText} from "@/shared/i18n"
import {MermaidBlock} from "./mermaid-block"
import {CodePre, CodeSource} from "./code-source"
import {MarkdownDocument, markdownElements} from "@/shared/ui/data-display/markdown-document"

type MarkdownTextProps = Partial<TextMessagePartProps> & {
  components?: Parameters<typeof memoizeMarkdownComponents>[0];
  componentsByLanguage?: MarkdownTextPrimitiveProps["componentsByLanguage"];
  urlTransform?: MarkdownTextPrimitiveProps["urlTransform"];
  remarkPlugins?: MarkdownTextPrimitiveProps["remarkPlugins"];
};

const MarkdownPreviewContext = createContext<Pick<MarkdownTextPrimitiveProps, "components" | "urlTransform">>({});
const markdownBlock = { SyntaxHighlighter: MarkdownCodeBlock };
const useShallowStable = <T extends Record<string, unknown> | undefined>(
  value: T,
): T => {
  const ref = useRef(value);
  if (value !== ref.current) {
    const prev = ref.current;
    const stable =
      value !== undefined &&
      prev !== undefined &&
      Object.keys(prev).length === Object.keys(value).length &&
      Object.keys(value).every((key) => prev[key] === value[key]);
    if (!stable) ref.current = value;
  }
  return ref.current;
};

const MarkdownTextImpl: FC<MarkdownTextProps> = ({
  components,
  componentsByLanguage,
  urlTransform,
  remarkPlugins,
}) => {
  const stableComponents = useShallowStable(components);
  const stableComponentsByLanguage = useShallowStable(componentsByLanguage);
  const markdownComponents = useMemo(() => {
    if (!stableComponents) return defaultComponents;
    return {
      ...defaultComponents,
      ...memoizeMarkdownComponents(stableComponents),
    };
  }, [stableComponents]);
  const languageComponents = useMemo(() => ({
    mermaid: { CodeHeader, SyntaxHighlighter: MermaidBlock },
    md: markdownBlock,
    markdown: markdownBlock,
    ...stableComponentsByLanguage,
  }), [stableComponentsByLanguage]);
  const plugins = useMemo(() => [remarkGfm, ...(remarkPlugins || [])], [remarkPlugins]);
  const previewOptions = useMemo(() => {
    const { CodeHeader, SyntaxHighlighter, code, pre, ...components } = markdownComponents;
    return { components: { ...components, pre: MarkdownPreviewPre }, urlTransform };
  }, [markdownComponents, urlTransform]);

  return (
    <MarkdownPreviewContext.Provider value={previewOptions}>
      <MarkdownTextPrimitive
        remarkPlugins={plugins}
        className="aui-md"
        components={markdownComponents}
        componentsByLanguage={languageComponents}
        urlTransform={urlTransform}
        defer
      />
    </MarkdownPreviewContext.Provider>
  );
};

export const MarkdownText = memo(MarkdownTextImpl);

function CodeHeader({ language, code, children }: CodeHeaderProps & { children?: ReactNode }) {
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

function WrapCodeButton({ wrap, onToggle }: { wrap: boolean; onToggle: () => void }) {
  return (
    <TooltipIconButton type="button" tooltip={uiText("自动换行")} aria-pressed={wrap} onClick={onToggle}
      className="aria-pressed:bg-accent">
      <WrapTextIcon aria-hidden="true" />
    </TooltipIconButton>
  );
}

function CodeSnippet({ code, language }: Pick<SyntaxHighlighterProps, "code" | "language">) {
  const [wrap, setWrap] = useState(true);
  return (
    <>
      <CodeHeader language={language} code={code}>
        <WrapCodeButton wrap={wrap} onToggle={() => setWrap(value => !value)} />
      </CodeHeader>
      <CodeSource code={code} language={language} wrap={wrap} />
    </>
  );
}

function MarkdownCodeBlock({ code, language }: SyntaxHighlighterProps) {
  const running = useAuiState((state) => state.part.status.type === "running");
  const [view, setView] = useState<"source" | "preview">();
  const [wrap, setWrap] = useState(true);
  const preview = view ? view === "preview" : !running;
  const options = useContext(MarkdownPreviewContext);

  return (
    <>
      <CodeHeader language={language} code={code}>
        {/* biome-ignore lint/a11y/useSemanticElements: These display-mode buttons form an action group, not a form fieldset. */}
        <div role="group" aria-label={uiText("Markdown 显示方式")} className="flex items-center gap-1">
          <Button type="button" variant={preview ? "ghost" : "secondary"} size="xs" aria-pressed={!preview} onClick={() => setView("source")}>{uiText("源码")}</Button>
          <Button type="button" variant={preview ? "secondary" : "ghost"} size="xs" aria-pressed={preview} onClick={() => setView("preview")}>{uiText("预览")}</Button>
        </div>
        {!preview && <WrapCodeButton wrap={wrap} onToggle={() => setWrap(value => !value)} />}
      </CodeHeader>
      {preview ? (
        <div className="aui-md-preview min-w-0 overflow-x-auto rounded-b-lg border border-t-0 border-border/50 bg-background p-3.5 [overflow-wrap:anywhere]">
          <MarkdownDocument {...options}>{code}</MarkdownDocument>
        </div>
      ) : <CodeSource code={code} language={language} wrap={wrap} />}
    </>
  );
}

const MarkdownPre: NonNullable<MarkdownTextPrimitiveProps["components"]>["pre"] =
  ({ node: _node, ...props }) => <CodePre {...props} />;

const MarkdownPreviewPre: typeof MarkdownPre = ({ node, children, ...props }) => {
  const code = node?.children[0];
  if (code?.type !== "element" || code.tagName !== "code") {
    return <MarkdownPre {...props}>{children}</MarkdownPre>;
  }
  const language = code.properties.className;
  const label = Array.isArray(language)
    ? language.find((value): value is string => typeof value === "string" && value.startsWith("language-"))?.slice(9)
    : undefined;
  const source = code.children.map(child => child.type === "text" ? child.value : "").join("");
  return <CodeSnippet code={source} language={label || ""} />;
};

const defaultComponents = memoizeMarkdownComponents({
  ...markdownElements,
  pre: MarkdownPre,
  code: function Code({ className, ...props }) {
    const isCodeBlock = useIsMarkdownCodeBlock();
    return (
      <code
        className={cn(
          !isCodeBlock &&
            "aui-md-inline-code bg-muted rounded-md px-1.5 py-0.5 font-mono text-[0.85em]",
          className,
        )}
        {...props}
      />
    );
  },
  SyntaxHighlighter: CodeSnippet,
});

