import {hostCapabilities} from "@/shared/lib/host-capabilities"
import {redactExecution} from "@/entities/conversations/execution"
import {uiText} from "@/shared/i18n"
import {createContext, useCallback, useContext, useMemo, type AnchorHTMLAttributes, type HTMLAttributes, type PropsWithChildren} from "react"
import {useIsMarkdownCodeBlock} from "@assistant-ui/react-markdown"
import type {ChatController} from "../runtime/controller"
import {fileReference, projectReference, sourceFileReference, type FileReference} from "../model/links"

const MarkdownAnchorContext = createContext(false);

const LinkContext = createContext<{controller: ChatController; open: (ref: FileReference) => void} | null>(null);

export function ChatFileProvider({controller, children}: PropsWithChildren<{controller: ChatController}>) {
  const open = useCallback((ref: FileReference) => {
    const session = controller.getSnapshot().session?.id;
    const event = new CustomEvent("workhub:open-file", {cancelable: true, detail: {...ref, session, environment: controller.options.environment}});
    if ((controller.options.pane?.host || window).dispatchEvent(event)) controller.setError(uiText("无法打开文件：请确认当前对话和文件路径有效"));
  }, [controller]);
  const links = useMemo(() => ({controller, open}), [controller, open]);
  return <LinkContext.Provider value={links}>{children}</LinkContext.Provider>;
}

export function ChatFileButton({reference, children}: PropsWithChildren<{reference: FileReference}>) {
  const links = useContext(LinkContext);
  if (!hostCapabilities.files) return <span>{children}</span>;
  return <button type="button" className="chat-file-reference" title={redactExecution(reference.line ? uiText("打开 {0}:{1}", reference.path, reference.line) : reference.path)} disabled={!links} onClick={event => {event.preventDefault(); event.stopPropagation(); links?.open(reference);}}>{children}</button>;
}

export function ChatInlineCode({children, className, ...props}: HTMLAttributes<HTMLElement>) {
  const block = useIsMarkdownCodeBlock();
  const linked = useContext(MarkdownAnchorContext);
  const reference = !block && !linked && typeof children === "string" ? sourceFileReference(children) : null;
  return <code {...props} className={[!block ? "aui-md-inline-code bg-muted rounded-md px-1.5 py-0.5 font-mono text-[0.85em]" : "",className].filter(Boolean).join(" ")}>{reference ? <ChatFileButton reference={reference}>{children}</ChatFileButton> : children}</code>;
}

export function ChatMarkdownLink({href, children, title}: AnchorHTMLAttributes<HTMLAnchorElement>) {
  const links = useContext(LinkContext);
  if (!href) return <span>{children}</span>;
  const file = fileReference(href);
  if (!hostCapabilities.files && (file || !/^https?:\/\//i.test(href))) return <span>{children}</span>;
  const project = links?.controller.isNitraAssistant() ? projectReference(href) : null;
  const openProject = links?.controller.options.openProject;
  if (href.startsWith("#/projects/") && !(project && openProject)) return <span>{children}</span>;
  return <a href={file ? "#file-preview" : href} data-chat-project-link={project ? "" : undefined} title={title || (file?.line ? `${file.path}:${file.line}` : file?.path)} className="aui-md-a text-primary hover:text-primary/80 underline decoration-primary/40 hover:decoration-primary underline-offset-3 transition-colors" target={file || project ? undefined : "_blank"} rel="noopener noreferrer" onClick={event => {
    if (!hostCapabilities.openExternal) return;
    event.preventDefault();
    if (!links) return;
    if (file) links.open(file);
    else if (project && openProject) openProject(project.id, project.path, project.environment);
    else if (/^https?:\/\//i.test(href) || href.startsWith("//")) {
      const url = new URL(href, window.location.href).href;
      const session = links.controller.getSnapshot().session?.id;
      void links.controller.options.request(`/api/sessions/${encodeURIComponent(session || "")}/open-link`, {method: "POST", body: JSON.stringify({url})}).catch(error => links.controller.setError((error as Error).message));
    }
  }} onAuxClick={event => event.preventDefault()}><MarkdownAnchorContext.Provider value={true}>{children}</MarkdownAnchorContext.Provider></a>;
}
