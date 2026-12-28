import {useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode} from "react"
import {
  Check, ChevronRight, CodeXml, Copy, ExternalLink, FolderOpen, Maximize2, Minimize2,
  PanelRightOpen, RefreshCw, Scan, TriangleAlert, ZoomIn, ZoomOut,
} from "lucide-react"
import {useCopyToClipboard} from "@/shared/hooks/use-copy-to-clipboard"
import {IconButton} from "@/shared/ui/actions/button"
import {NativeSelect, NativeSelectOption} from "@/shared/ui/primitives/native-select"
import {FileActionsMenu} from "./file-actions-menu"
import type {FileAction} from "./file-context-menu"
import {uiText} from "@/shared/i18n"
import {Button} from "@/shared/ui/primitives/button"
import type {FileDisplay, FilePreview} from "./viewer"

let displayPromise: Promise<FileDisplay> | undefined
function loadDisplay() {
  const host = window as Window & { WorkHubFileDisplay?: FileDisplay }
  if (host.WorkHubFileDisplay) return Promise.resolve(host.WorkHubFileDisplay)
  if (!displayPromise) displayPromise = new Promise<FileDisplay>((resolve, reject) => {
    const script = document.createElement("script")
    script.type = "module"
    script.src = "/ui/files/file-display.js"
    script.onload = () => host.WorkHubFileDisplay ? resolve(host.WorkHubFileDisplay) : reject(new Error(uiText("文件查看器未就绪")))
    script.onerror = () => { script.remove(); reject(new Error(uiText("文件查看器加载失败，请重试"))) }
    document.head.append(script)
  }).catch(error => { displayPromise = undefined; throw error })
  return displayPromise
}

function Preview({ preview, split, id, markdown }: { preview: FilePreview; split: boolean; id: string; markdown: boolean }) {
  const target = useRef<HTMLElement>(null)
  const [error, setError] = useState("")
  useEffect(() => {
    const container = target.current
    if (!container) return
    let active = true
    let dispose: (() => void) | undefined
    setError("")
    // Avoid syntax highlighting large embedded assets and incomplete patches.
    if (preview.text.length > 512 * 1024 || preview.truncated || !preview.format || preview.format === "text") {
      container.textContent = preview.text
      return () => { container.replaceChildren() }
    }
    container.textContent = uiText("正在加载文件查看器…")
    void loadDisplay().then(async display => {
      if (!active) return
      const renderMarkdown = markdown ? await display.loadMarkdown() : undefined
      if (!active) return
      container.replaceChildren()
      dispose = renderMarkdown ? renderMarkdown(container, preview.text) : display.render(container, preview, split)
    }).catch(error => {
      if (!active) return
      container.textContent = preview.text
      setError(error instanceof Error ? error.message : String(error))
    })
    return () => { active = false; dispose?.(); container.replaceChildren() }
  }, [preview, split, markdown])
  return <>
    {error && <p role="status" className="quiet">{error}{uiText("，已显示纯文本内容。")}</p>}
    {/* biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users must be able to focus and scroll this read-only file viewport. */}
    <section ref={target} id={id} className={markdown && !error ? "changes-text file-markdown-preview" : "changes-text"} tabIndex={0} aria-label={uiText("只读文件内容与差异")} />
  </>
}

function ImagePreview({preview, id, width}: {preview: FilePreview; id: string; width?: number}) {
  const [failed, setFailed] = useState(false)
  const source = /^data:image\/(png|jpeg|gif|webp);base64,/.test(preview.data_url || "") ? preview.data_url : undefined
  // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users must be able to focus and scroll this read-only image viewport.
  return <section id={id} className="changes-text file-image-preview" tabIndex={0} aria-label={uiText("只读图片预览")}>
    {failed || !source ? <p role="alert">{uiText("图片无法显示，文件可能已损坏。")}</p> : <img src={source} alt={preview.name}
      style={width ? {width, maxWidth: "none", flex: "none"} : undefined}
      onError={() => setFailed(true)} />}
  </section>
}

function HtmlPreview({text, id, name}: {text: string; id: string; name: string}) {
  const srcDoc = useMemo(() => {
    // Parse inertly. srcdoc inherits the host style policy, even in an opaque sandbox.
    const template = document.createElement("template")
    template.innerHTML = text
    for (const node of template.content.querySelectorAll("script,base,meta,link,iframe,object,embed")) node.remove()
    for (const node of template.content.querySelectorAll("[href]")) {
      if (!node.getAttribute("href")?.startsWith("#")) node.removeAttribute("href")
    }
    const nonce = document.querySelector<HTMLMetaElement>('meta[name="style-nonce"]')?.content
    if (nonce) {
      for (const style of template.content.querySelectorAll("style")) style.setAttribute("nonce", nonce)
    }
    return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">${template.innerHTML}`
  }, [text])
  return <iframe id={id} title={name} className="min-h-0 w-full flex-1 border-0 bg-white" sandbox="" referrerPolicy="no-referrer" srcDoc={srcDoc} />
}

function ViewModes({label, source, onSource, diff = false}: {
  label: string; source: boolean; onSource: (source: boolean) => void; diff?: boolean
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: These display-mode buttons form an action group, not a form fieldset.
    <div role="group" aria-label={label} className="file-preview-modes">
      <Button type="button" variant={!source ? "secondary" : "ghost"} size="xs" aria-pressed={!source}
        onClick={() => onSource(false)}>{diff ? "Diff" : uiText("预览")}</Button>
      <Button type="button" variant={source ? "secondary" : "ghost"} size="xs" aria-pressed={source}
        title={diff ? uiText("工作目录中的源码") : undefined} onClick={() => onSource(true)}>{uiText("源码")}</Button>
    </div>
  )
}

function usePreview(preview: FilePreview | undefined, split: boolean, id: string, raw = false, imageWidth?: number) {
  const [source, setSource] = useState(!!preview?.line)
  const canRender = !raw && preview?.format === "file" && !preview.truncated
  const markdown = canRender && /\.md$/i.test(preview.name)
  const html = canRender && /\.html?$/i.test(preview.name)
  const modes = (markdown || html) && <ViewModes source={source} onSource={setSource}
    label={html ? uiText("HTML 显示方式") : uiText("Markdown 显示方式")} />
  const content = !preview ? null
    : html && !source ? <HtmlPreview text={preview.text} name={preview.name} id={id} />
    : preview.format === "image" ? <ImagePreview preview={preview} id={id} width={imageWidth} />
    : <Preview preview={preview} split={split} id={id} markdown={markdown && !source} />
  return {modes, content}
}

export function FileContent({preview, split, id}: {preview: FilePreview; split: boolean; id: string}) {
  const {modes, content} = usePreview(preview, split, id)
  const path = preview.path || preview.name
  return <>
    <div className="file-preview-header">
      <p className="file-preview-path" title={path}>{path}</p>
      {modes}
    </div>
    {content}
  </>
}

type ViewerProps = {
  path: string
  selected: string
  project?: string
  preview?: FilePreview
  previewError: string
  loading: boolean
  idPrefix: string
  mode: string
  split: boolean
  source: boolean
  deleted?: boolean
  onSource: (value: boolean) => void
  onSplit: (value: boolean) => void
  openFile?: (file: string, action: FileAction) => void
  onRefresh: () => void
  onPane?: () => void
  treeToggle: ReactNode
  revealDirectory: (directory: string) => void
}

function Breadcrumbs({selected, absolute, revealDirectory}: Pick<ViewerProps, "selected" | "revealDirectory"> & {absolute: string}) {
  const parts = selected.split("/")
  const name = parts.pop()
  return <div className="file-preview-path" title={absolute}>
    {parts.length > 0 && <span className="viewer-directories">
      {parts.map((part, i) => {
        const directory = parts.slice(0, i + 1).join("/")
        return <span key={directory}>
          <Button variant="ghost" type="button" size="xs" className="min-w-0 shrink px-1 font-normal text-muted-foreground"
            onClick={() => revealDirectory(directory)}><span className="truncate">{part}</span></Button>
          <ChevronRight aria-hidden="true" size={13} />
        </span>
      })}
    </span>}
    <span className="viewer-filename">{name}</span>
  </div>
}

function CopyContent({text}: {text: string}) {
  const {copyToClipboard, isCopied, copyFailed} = useCopyToClipboard()
  return <IconButton size="icon-sm" label={copyFailed ? uiText("复制失败") : isCopied ? uiText("已复制") : uiText("复制")}
    onClick={() => void copyToClipboard(text)}>
    {copyFailed ? <TriangleAlert className="text-destructive" /> : isCopied ? <Check /> : <Copy />}
  </IconButton>
}

function ViewerMenu({path, selected, project, absolute, openFile, onRefresh, onPane, children}: Pick<ViewerProps,
  "path" | "selected" | "project" | "openFile" | "onRefresh" | "onPane"> & {absolute: string; children: ReactNode}) {
  return <FileActionsMenu label={uiText("文件操作")}>{item => <>
      {children}
      {selected && <>
        <Button {...item} data-action="copy-path" data-path={selected}><Copy />{uiText("复制相对路径")}</Button>
        <Button {...item} data-action="copy-path" data-path={absolute}><Copy />{uiText("复制绝对路径")}</Button>
        {openFile && <Button {...item} onClick={() => openFile(selected, "reveal")}><FolderOpen />{uiText("在访达中显示")}</Button>}
      </>}
      {project && <Button {...item} data-action="project-open-vscode" data-id={project} data-path={path}>
        <CodeXml />{uiText("在 VS Code 中打开 ↗")}
      </Button>}
      {onPane && <Button {...item} onClick={onPane}><PanelRightOpen />{uiText("在面板中打开")}</Button>}
      <Button {...item} onClick={onRefresh}><RefreshCw />{uiText("刷新")}</Button>
      <span className="viewer-expand"><Button {...item} data-action="project-directory-files-expand">
        <Maximize2 />{uiText("全屏查看文件")}
      </Button></span>
    </>}</FileActionsMenu>
}

export function ProjectViewer(props: ViewerProps) {
  const {selected, path, preview, previewError, loading, idPrefix, treeToggle, revealDirectory,
    openFile, mode, source, onSource, split, onSplit, deleted} = props
  const [imageWidth, resizeImage] = useState<number>()
  const id = `${idPrefix}Text`
  const {modes, content} = usePreview(preview, split, id, source, imageWidth)
  const separator = path.includes("\\") && !path.includes("/") ? "\\" : "/"
  const absolute = preview?.path || path.replace(/[\\/]$/, "") + separator + selected.replaceAll("/", separator)
  const diff = mode !== "all" && (source || preview?.format === "patch")
  const image = preview?.format === "image"
  const external = !deleted && selected ? openFile : undefined
  const viewer = useRef<HTMLDivElement>(null)
  const zoom = (factor?: number) => {
    const node = viewer.current?.querySelector<HTMLImageElement>(".file-image-preview img")
    if (!node?.naturalWidth) return
    const width = factor ? node.width * factor : node.naturalWidth
    resizeImage(Math.max(1, Math.min(width, node.naturalWidth * 4)))
  }
  const [density, setDensity] = useState<"full" | "compact" | "minimal">("full")
  useLayoutEffect(() => {
    const node = viewer.current?.querySelector<HTMLElement>(".file-preview-header")
    if (!node || typeof ResizeObserver === "undefined") return
    const measure = (width: number) => setDensity(width < 300 ? "minimal" : width < 465 ? "compact" : "full")
    const observer = new ResizeObserver(([entry]) => measure(entry.contentRect.width))
    observer.observe(node)
    measure(node.clientWidth)
    return () => observer.disconnect()
  }, [])
  const viewToggle = diff && !deleted ? <ViewModes label={uiText("查看变更")} diff source={source} onSource={onSource} /> : modes
  const actions = <>
    <div className="viewer-layout" hidden={!diff || source}>
      <NativeSelect id={`${idPrefix}Layout`} value={split ? "split" : "unified"} disabled={!diff || source}
        size="sm" aria-label={uiText("差异布局")} className="border-0 shadow-none text-xs hover:bg-accent"
        onChange={event => onSplit(event.target.value === "split")}>
        <NativeSelectOption value="split">{uiText("并排")}</NativeSelectOption>
        <NativeSelectOption value="unified">{uiText("内联")}</NativeSelectOption>
      </NativeSelect>
    </div>
    {image ? <>
      <IconButton label={uiText("缩小")} size="icon-sm" onClick={() => zoom(0.5)}><ZoomOut /></IconButton>
      <IconButton label={uiText("恢复原始尺寸")} size="icon-sm" onClick={() => zoom()}><Scan /></IconButton>
      <IconButton label={uiText("放大")} size="icon-sm" onClick={() => zoom(2)}><ZoomIn /></IconButton>
    </> : preview?.text && !preview.truncated ? <CopyContent key={String(source)} text={preview.text} /> : null}
    {external && <IconButton size="icon-sm" label={uiText("用默认应用打开")} onClick={() => external(selected, "open")}><ExternalLink /></IconButton>}
  </>
  return <div ref={viewer} className="browser-content project-viewer">
    <div className="file-preview-header">
      {treeToggle}
      <Breadcrumbs {...{selected, absolute, revealDirectory}} />
      {density !== "minimal" && viewToggle}
      {density === "full" && actions}
      <ViewerMenu {...props} openFile={external} absolute={absolute}>
        {density === "minimal" && viewToggle}
        {density !== "full" && <div className="viewer-extra">{actions}</div>}
      </ViewerMenu>
      <span className="viewer-restore"><IconButton size="icon-sm" label={uiText("退出全屏")} data-action="project-directory-files-close">
        <Minimize2 />
      </IconButton></span>
    </div>
    <p id={`${idPrefix}Truncated`} role="status" hidden={!preview?.truncated}>
      {uiText("差异超过 256 KiB，已显示部分纯文本；请在 IDE 中查看完整内容。")}
    </p>
    {content || <div id={id} className="changes-text" role="status">
      {loading ? uiText("正在读取文件…") : previewError ? uiText("无法预览此文件，请在 IDE 中打开。")
        : mode === "all" ? uiText("选择文件查看内容。") : uiText("选择修改文件查看差异。")}
    </div>}
  </div>
}
