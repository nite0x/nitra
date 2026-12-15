import type {Components} from "react-markdown"
import {MarkdownDocument, markdownElements} from "@/shared/ui/data-display/markdown-document"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"

const fileMarkdownElements: Components = {
  ...markdownElements,
  // Keep repository documents inside the reader. Repository-relative URLs
  // otherwise resolve against Nitra's routes, and image requests use its origin.
  a: ({href, children, node: _node, ...props}) => href?.startsWith("#") && href.length > 1 ? (
    <markdownElements.a {...props} href={href} onClick={event => {
      event.preventDefault()
      event.currentTarget.closest(".file-markdown-document")?.querySelector(`#${CSS.escape(href.slice(1))}`)?.scrollIntoView({block: "nearest"})
    }} onAuxClick={event => event.preventDefault()}>{children}</markdownElements.a>
  ) : <span title={href}>{children}</span>,
  img: ({alt}) => alt ? <span>{alt}</span> : null,
}

export function renderMarkdownPreview(container: HTMLElement, text: string) {
  const root = createRecoverableRoot(container)
  root.render(<article className="file-markdown-document"><MarkdownDocument components={fileMarkdownElements}>{text}</MarkdownDocument></article>)
  return () => root.unmount()
}
