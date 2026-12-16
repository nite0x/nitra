import {Fragment, useEffect, useRef, useState, type ComponentProps, type CSSProperties} from "react"
import {useAuiState} from "@assistant-ui/react"
import {cn} from "@/shared/lib/utils"

const highlighterURL = "/chat/highlight/code-highlight.js";
type HighlightedLines = Awaited<ReturnType<typeof import("./code-highlight").highlightCode>>;

// Keep the source searchable at every scroll position. Only nearby fences
// need the syntax token DOM. Share one observer per scrolling reader.
const windows = new WeakMap<Element, {observer: IntersectionObserver; listeners: Map<Element, (near: boolean) => void>}>();
function observeCode(node: HTMLElement, update: (near: boolean) => void) {
  const root = node.closest('[data-slot="aui_thread-viewport"]');
  if (!root || typeof IntersectionObserver === "undefined") {
    update(true);
    return;
  }
  let group = windows.get(root);
  if (!group) {
    const listeners = new Map<Element, (near: boolean) => void>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const element = entry.target;
        const selection = element.ownerDocument.getSelection();
        if (selection && !selection.isCollapsed && selection.containsNode(element, true)) continue;
        listeners.get(element)?.(entry.isIntersecting);
      }
    }, {root, rootMargin: "640px 0px"});
    group = {observer, listeners};
    windows.set(root, group);
  }
  const {observer, listeners} = group;
  listeners.set(node, update);
  observer.observe(node);
  return () => {
    observer.unobserve(node);
    listeners.delete(node);
    if (!listeners.size) {
      observer.disconnect();
      windows.delete(root);
    }
  };
}

export function CodePre({ className, ...props }: ComponentProps<"pre">) {
  return (
    <pre className={cn("aui-md-pre border-border/50 bg-muted/30 overflow-x-auto rounded-b-xl border border-t-0 p-3.5 text-[13px] leading-relaxed", className)} {...props} />
  );
}

export function CodeSource({ code, language, wrap }: { code: string; language: string; wrap: boolean }) {
  const running = useAuiState(state => state.part.status.type === "running");
  const source = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (source.current) return observeCode(source.current, setNear);
  }, []);
  const [highlight, setHighlight] = useState<{ code: string; language: string; lines: HighlightedLines }>();
  const cached = highlight?.code === code && highlight.language === language;
  useEffect(() => {
    // Render streaming output immediately and bound the work for large fences.
    if (!near || cached || running || !language || code.length > 50_000 || !code.trim()) return;
    let active = true;
    void (async () => {
      try {
        const { highlightCode }: typeof import("./code-highlight") = await import(highlighterURL);
        if (!active) return;
        const lines = await highlightCode(code, language);
        if (active && lines) setHighlight({ code, language, lines });
      } catch {
        // The original source remains selectable and copyable.
      }
    })();
    return () => { active = false; };
  }, [code, language, running, near, cached]);

  const lines = near && !running && cached ? highlight.lines : undefined;
  return (
    <CodePre data-wrap={wrap} tabIndex={wrap ? undefined : 0}>
      <code ref={source} className={language ? `language-${language}` : undefined}>
        {lines ? lines.map((line, row) => (
          /* biome-ignore lint/suspicious/noArrayIndexKey: Syntax rows and tokens are stateless positions within one immutable highlighted source snapshot. */
          <Fragment key={row}>
            {row > 0 && "\n"}
            {line.map((token, index) => (
              /* biome-ignore lint/suspicious/noArrayIndexKey: Syntax rows and tokens are stateless positions within one immutable highlighted source snapshot. */
              <span key={index} className="aui-code-token" style={{
                "--code-token-light": token.variants.light?.color,
                "--code-token-dark": token.variants.dark?.color,
              } as CSSProperties}>{token.content}</span>
            ))}
          </Fragment>
        )) : code}
      </code>
    </CodePre>
  );
}
