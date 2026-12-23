import {uiText} from "@/shared/i18n"
import {useEffect, useMemo, useRef, useState} from "react"
import {flushSync} from "react-dom"
import {createRecoverableRoot as createRoot} from "@/shared/ui/feedback/root"
import {ChevronDown, ChevronRight, CodeXml, Copy, ExternalLink, Folder, FolderOpen, PanelRightOpen, Search, RefreshCw} from "lucide-react"
import {FileTypeIcon} from "@/shared/ui/file-type-icon"
import {FileContextMenu, type FileAction} from "./file-context-menu"
import {FileSplit} from "./split"
import {Button} from "@/shared/ui/primitives/button"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {IconButton} from "@/shared/ui/actions/button"
import type {ChangedFile} from "@/features/files/model/changes"
import type {FileDisplay, FilePreview} from "./viewer"

export type BrowserRequest = <T>(path: string, options?: RequestInit & {environment?: string}) => Promise<T>
export type BrowserPosition = {expanded:Set<string>; treeTop?:number; previewTop?:number}
export interface BrowserProps { position?: BrowserPosition; compactContext?: boolean; initialFile?: string; initialSplit?: boolean; onLayout?: (split:boolean)=>void; project?: string; session?: string; binding?: string; git?: boolean; path: string; environment: string; request: BrowserRequest; idPrefix?: string; initialMode?: string; reference?: {path: string; line?: number; version: number; mode?: "working" | "index"}; onSelectFile?: (path: string, mode: string) => void; onOpenInPane?: (file: {path?: string; line?: number; mode: string}) => void }
interface Entry { name: string; path: string; directory: boolean; symlink?: boolean }
interface Directory { entries: Entry[]; truncated: boolean }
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

function ImagePreview({ preview, id }: { preview: FilePreview; id: string }) {
  const [failed, setFailed] = useState(false)
  const source = /^data:image\/(png|jpeg|gif|webp);base64,/.test(preview.data_url || "") ? preview.data_url : undefined
  // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users must be able to focus and scroll this read-only image viewport.
  return <section id={id} className="changes-text file-image-preview" tabIndex={0} aria-label={uiText("只读图片预览")}>
    {failed || !source ? <p role="alert">{uiText("图片无法显示，文件可能已损坏。")}</p> : <img src={source} alt={preview.name} onError={() => setFailed(true)} />}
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

export function FileContent({ preview, split, id }: { preview: FilePreview; split: boolean; id: string }) {
  const [view, setView] = useState<"preview" | "source">(preview.line ? "source" : "preview")
  const isMarkdown = preview.format === "file" && !preview.truncated && /\.md$/i.test(preview.name)
  const isHtml = preview.format === "file" && !preview.truncated && /\.html?$/i.test(preview.name)
  const path = preview.path || preview.name
  return <>
    <div className="file-preview-header">
      <p className="file-preview-path" title={path}>{path}</p>
      {(isMarkdown || isHtml) && (
        /* biome-ignore lint/a11y/useSemanticElements: These display-mode buttons form an action group, not a form fieldset. */
        <div role="group" aria-label={isHtml ? uiText("HTML 显示方式") : uiText("Markdown 显示方式")} className="file-preview-modes">
          <Button type="button" variant={view === "preview" ? "secondary" : "ghost"} size="xs" aria-pressed={view === "preview"} onClick={() => setView("preview")}>{uiText("预览")}</Button>
          <Button type="button" variant={view === "source" ? "secondary" : "ghost"} size="xs" aria-pressed={view === "source"} onClick={() => setView("source")}>{uiText("源码")}</Button>
        </div>
      )}
    </div>
    {isHtml && view === "preview" ? <HtmlPreview text={preview.text} name={preview.name} id={id} /> : preview.format === "image" ? <ImagePreview preview={preview} id={id} /> : <Preview preview={preview} split={split} id={id} markdown={isMarkdown && view === "preview"} />}
  </>
}

function DirectoryTree({ directory = "", position, search="", preferReadme, selected, choose, request, endpoint, environment, depth = 0 }: {
  directory?: string; position?:BrowserPosition; search?:string; preferReadme?:boolean; selected: string; choose: (file: string) => void; request: BrowserRequest; endpoint: string; environment: string; depth?: number
}) {
  const [data, setData] = useState<Directory>()
  const [error, setError] = useState("")
  const selectedRow = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const row = selectedRow.current
    if (data && selected && row) row.scrollIntoView?.({block: "nearest", inline: "nearest"})
  }, [data, selected])
  const chooseRef=useRef(choose)
  chooseRef.current=choose
  useEffect(()=>{
    if(!preferReadme||selected||!data)return
    const readme=data.entries.find(entry=>!entry.directory&&!entry.symlink&&entry.name.toLowerCase()==="readme.md")
    if(readme)chooseRef.current(readme.path)
  },[preferReadme,selected,data])
  const [expanded, setExpanded] = useState<string[]>(()=>[...position?.expanded||[]])
  useEffect(() => {
    const segments = selected.split("/").slice(0, -1)
    const parents = segments.map((_, index) => segments.slice(0, index + 1).join("/"))
    setExpanded(values => parents.every(parent => values.includes(parent)) ? values : [...new Set([...values, ...parents])])
  }, [selected])
  useEffect(() => {
    const abort = new AbortController()
    let active = true
    setData(undefined)
    setError("")
    void request<Directory>(`${endpoint}&${new URLSearchParams(search ? {search} : {dir: directory})}`, { environment, signal: abort.signal })
      .then(value => { if (active) setData(value) })
      .catch(error => { if (active) setError(error instanceof Error ? error.message : String(error)) })
    return () => { active = false; abort.abort() }
  }, [directory, endpoint, environment, request, search])
  if (error) return <p role="alert">{error}</p>
  if (!data) return <p role="status" className="quiet">{uiText("正在读取目录…")}</p>
  return <ul className="browser-tree">{data.entries.map(entry => <li key={entry.path}>
    <Button ref={selected === entry.path ? selectedRow : undefined} type="button" variant={selected === entry.path ? "secondary" : "ghost"} className="browser-tree-entry aria-pressed:bg-[var(--nitra-selected)] aria-pressed:text-primary justify-start text-left font-normal [&&]:pl-[var(--tree-indent)]" style={{ "--tree-indent": `${8 + depth * 16}px` } as React.CSSProperties}
      disabled={entry.symlink} title={entry.symlink ? uiText("{0} · 符号链接请在 IDE 中打开", entry.path) : entry.path}
      aria-expanded={entry.directory ? expanded.includes(entry.path) : undefined} aria-pressed={entry.directory ? undefined : selected === entry.path}
      data-change-file={entry.directory ? undefined : entry.path}
      onClick={() => {
        if (!entry.directory) return choose(entry.path)
        const open = expanded.includes(entry.path)
        if (open) position?.expanded.delete(entry.path)
        else position?.expanded.add(entry.path)
        setExpanded(open ? expanded.filter(value => value !== entry.path) : [...expanded, entry.path])
      }}>
      {entry.directory ? <>{expanded.includes(entry.path) ? <ChevronDown /> : <ChevronRight />}{expanded.includes(entry.path) ? <FolderOpen className="browser-folder is-open" /> : <Folder className="browser-folder" />}</> : <FileTypeIcon path={entry.path} />}<span>{search ? entry.path : entry.name}</span>{entry.symlink && <span>↗</span>}
    </Button>
    {entry.directory && expanded.includes(entry.path) && <DirectoryTree position={position} directory={entry.path} selected={selected} choose={choose} request={request} endpoint={endpoint} environment={environment} depth={depth + 1} />}
  </li>)}{!data.entries.length && <li className="quiet">{uiText("空目录")}</li>}{data.truncated && <li role="status">{search ? "100+" : uiText("目录超过 5000 项，请在 IDE 中查看完整列表。")}</li>}</ul>
}

export function FileBrowser({ position,compactContext,initialFile,initialSplit,onLayout,project, session, binding, git = !!project, path, environment, request, idPrefix = "changes", initialMode = "working", reference: inputReference, onSelectFile, onOpenInPane }: BrowserProps) {
  const host=useRef<HTMLDivElement>(null)
  const autoIndex=useRef(compactContext && !initialFile)
  const [term,search]=useState<string>()
  const [filter,applyFilter]=useState("")
  useEffect(()=>{
    if(!term){applyFilter("");return}
    const timer=setTimeout(()=>applyFilter(term.trim()),200)
    return ()=>clearTimeout(timer)
  },[term])
  const reference = useMemo(() => {
    if (!inputReference) return undefined
    // Match directory entries without resolving traversal or changing absolute paths.
    return {...inputReference, path: inputReference.path.replace(/^(?:\.\/+)+/, "")}
  }, [inputReference])
  const [mode, setMode] = useState(reference?.mode || (reference ? "all" : git ? initialMode : "all"))
  const [files, setFiles] = useState<ChangedFile[]>([])
  const [selected, setSelected] = useState(reference?.path || initialFile || "")
  const [preview, setPreview] = useState<FilePreview>()
  const [listingError, setListingError] = useState("")
  const [previewError, setPreviewError] = useState("")
  const [fileActionError, setFileActionError] = useState("")
  const [loading, setLoading] = useState(false)
  const [listing, setListing] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [split, setSplit] = useState(initialSplit??true)
  const [branch, setBranch] = useState("")
  const fileAction = useRef(new Map<FileAction, AbortController>())
  useEffect(() => {
    const actions = fileAction.current
    return () => { for (const action of actions.values()) action.abort() }
  }, [])
  const canOpenFile = environment === "local" && !!(session || project) &&
    document.querySelector<HTMLMetaElement>('meta[name="host-file-actions"]')?.content === "finder"
  const openFile = (file: string, action: FileAction) => {
    if (fileAction.current.has(action)) return
    const abort = new AbortController()
    fileAction.current.set(action, abort)
    setFileActionError("")
    void request("/api/files/open", {
      method: "POST", environment, signal: abort.signal,
      body: JSON.stringify({...(session ? {session} : {project}), path, file, action}),
    }).catch(error => {
      if (!abort.signal.aborted) setFileActionError(error instanceof Error ? error.message : String(error))
    }).finally(() => { fileAction.current.delete(action) })
  }
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  // Selection is an event; changing a host callback must not reload the resource.
  const onSelectRef = useRef(onSelectFile)
  onSelectRef.current = onSelectFile
  const choose = (file: string) => { if(position && file!==selected)position.previewTop=0; setSelected(file); onSelectRef.current?.(file, mode) }
  const endpoint = `/api/projects/${encodeURIComponent(project || "")}`
  const filesEndpoint = session ? `/api/sessions/${encodeURIComponent(session)}/files` : `${endpoint}/files`
  useEffect(() => {
    if (reference) { setMode(reference.mode || "all"); setSelected(reference.path) }
  }, [reference])
  const bindingEndpoint = session && binding ? `/api/sessions/${encodeURIComponent(session)}/bindings` : ""
  const previewEndpoint = mode === "all" ? filesEndpoint : bindingEndpoint ? `${bindingEndpoint}/${encodeURIComponent(binding || "")}/diff` : `${endpoint}/changes`
  const query = new URLSearchParams({ path }).toString()
  const visible = files.filter(file => mode === "index" ? !file.untracked && file.index !== " " && file.index !== "?" : file.untracked || file.working !== " ")
  // biome-ignore lint/correctness/useExhaustiveDependencies: The refresh counter explicitly reloads this resource without changing its API URL.
  useEffect(() => {
    if (mode === "all") { setListingError(""); return }
    let active = true
    const abort = new AbortController()
    setListing(true); setListingError("")
    const load = bindingEndpoint
      ? request<{bindings:{id:string; branch?:string; git?:{files?:ChangedFile[]}}[]}>(bindingEndpoint, {environment,signal:abort.signal})
        .then(({bindings}) => {
          const selected = bindings.find(item => item.id === binding)
          return {files:selected?.git?.files || [],branch:selected?.branch || ""}
        })
      : request<{files:ChangedFile[];branch:string}>(`${endpoint}/changes?${query}`, {environment,signal:abort.signal})
    void load.then(data => {
      if (!active) return
      setFiles(data.files); setBranch(data.branch)
      const fallback=autoIndex.current
      autoIndex.current=false
      if(fallback && mode==="working" && data.files.length && !data.files.some(f=>f.untracked||f.working!==" ")){
        setMode("index")
        return
      }
      const choices = data.files.filter(file => mode === "index" ? !file.untracked && file.index !== " " && file.index !== "?" : file.untracked || file.working !== " ")
      const next = choices.some(file => file.path === selectedRef.current) ? selectedRef.current : choices[0]?.path || ""
      setSelected(next)
      onSelectRef.current?.(next, mode)
    }).catch(error => { if (active) setListingError(error instanceof Error ? error.message : String(error)) })
      .finally(() => { if (active) setListing(false) })
    return () => { active = false; abort.abort() }
  }, [endpoint, bindingEndpoint, binding, query, environment, mode, refresh, request])
  // biome-ignore lint/correctness/useExhaustiveDependencies: The refresh counter explicitly reloads this resource without changing its API URL.
  useEffect(() => {
    setPreview(undefined)
    setPreviewError("")
    if (!selected) { setLoading(false); return }
    let active = true
    const abort = new AbortController()
    setLoading(true)
    const params = new URLSearchParams({ path, file: selected, mode })
    void request<FilePreview>(`${previewEndpoint}?${params}`, { environment, signal: abort.signal }).then(data => {
      if (active) setPreview({ ...data, name: selected, format: mode === "all" && data.format !== "image" ? "file" : data.format, line: reference?.path === selected ? reference.line : undefined })
    }).catch(error => {
      if(!active)return
      if(compactContext && mode==="all" && selected===initialFile && (error.status===404 || error.status===422)){
        setSelected("")
        onSelectRef.current?.("",mode)
      }else setPreviewError(error instanceof Error ? error.message : String(error))
    })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false; abort.abort() }
  }, [previewEndpoint, path, environment, mode, selected, refresh, request, reference, compactContext, initialFile])
  useEffect(()=>{
    const node=host.current
    if(!node||!position)return
    const restore=(selector:string,top?:number)=>{
      if(!top)return
      const target=node.querySelector<HTMLElement>(selector)
      if(!target)return
      const observer=new MutationObserver(()=>{
        const scroll=target.querySelector<HTMLElement>(".changes-text")||target
        scroll.scrollTop=top
        if(scroll.scrollTop>=top-1)observer.disconnect()
      })
      target.scrollTop=top
      if(target.scrollTop<top-1)observer.observe(target,{childList:true,subtree:true})
      return observer
    }
    const tree=restore(".browser-files",position.treeTop)
    const text=restore(".browser-content",position.previewTop)
    const stop=()=>{tree?.disconnect();text?.disconnect()}
    const timeout=setTimeout(stop,5000)
    return ()=>{clearTimeout(timeout);stop()}
  },[position])
  const error = [listingError, previewError, fileActionError].filter(Boolean).join("\n")
  const tree = <FileContextMenu key={mode} onAction={canOpenFile ? openFile : undefined} className="browser-files" id={`${idPrefix}Files`} aria-label={mode === "all" ? uiText("全部文件") : uiText("改动文件")}>
    {mode === "all" ? <>{reference && /^(?:\/|[a-z]:[\\/])/i.test(reference.path) && <Button type="button" variant={selected === reference.path ? "secondary" : "ghost"} className="h-auto w-full justify-start whitespace-normal text-left break-all aria-pressed:bg-[var(--nitra-selected)] aria-pressed:text-primary" data-change-file={reference.path} aria-pressed={selected === reference.path} onClick={() => choose(reference.path)}><FileTypeIcon path={reference.path} /><span>{reference.path}</span></Button>}{term!==undefined&&<input ref={node=>{if(node && !term)node.focus()}} type="search" className="w-full rounded border p-1" value={term} placeholder={uiText("查找文件")} aria-label={uiText("查找文件")} onChange={e=>search(e.target.value)} onKeyDown={e=>{if(e.key==="Escape"){e.stopPropagation();search(undefined)}}}/>}<DirectoryTree position={position} search={filter} preferReadme={compactContext&&!filter} key={refresh} selected={selected} choose={choose} request={request} endpoint={`${filesEndpoint}?${query}`} environment={environment} /></> : listing ? <p role="status">{uiText("正在读取改动文件…")}</p> : <div className="changes-file-list">{visible.length ? visible.map(file => <Button type="button" key={file.path} variant={file.path === selected ? "secondary" : "ghost"} className="h-auto w-full justify-start whitespace-normal text-left break-all aria-pressed:bg-[var(--nitra-selected)] aria-pressed:text-primary" data-change-file={file.path} aria-pressed={file.path === selected} onClick={() => choose(file.path)}><FileTypeIcon path={file.path} /><code className="shrink-0 browser-change-status" data-status={file.untracked || file.index === "A" ? "added" : file.index === "D" || file.working === "D" ? "deleted" : "modified"}>{file.untracked ? "??" : `${file.index}${file.working}`}</code><span>{file.previous ? `${file.previous} → ` : ""}{file.path}</span></Button>) : <p className="quiet">{uiText("此区域没有改动。")}</p>}</div>}
  </FileContextMenu>
  return <div ref={host} className="file-browser" data-mode={mode} onScrollCapture={e=>{
    if(!position || !(e.target instanceof HTMLElement))return
    if(e.target.classList.contains("browser-files"))position.treeTop=e.target.scrollTop
    if(e.target.classList.contains("changes-text"))position.previewTop=e.target.scrollTop
  }}>
    {!compactContext&&<p id={`${idPrefix}Context`} className="dialog-description break-all" title={path}>{path}{branch ? ` · ${branch}` : ""}{" "}{uiText("· 只读")}</p>}
    <div className="changes-controls"><div className="changes-control-field"><label htmlFor={`${idPrefix}Mode`}>{uiText("查看")}</label><NativeSelect size="sm" className="border-0 shadow-none text-xs hover:bg-accent" id={`${idPrefix}Mode`} value={mode} onChange={event => { autoIndex.current=false; search(undefined); setMode(event.target.value); setSelected(""); setFiles([]); setPreview(undefined); setListingError(""); setPreviewError(""); onSelectFile?.("", event.target.value) }}>
      <Option value="all">{uiText("全部文件")}</Option>{git && <><Option value="working">{uiText("未暂存改动（含未跟踪）")}</Option><Option value="index">{uiText("修改文件 · 暂存区")}</Option></>}
    </NativeSelect></div>
      <div className="changes-control-field" hidden={mode === "all"}><label htmlFor={`${idPrefix}Layout`}>{uiText("差异布局")}</label><NativeSelect size="sm" className="border-0 shadow-none text-xs hover:bg-accent" id={`${idPrefix}Layout`} value={split ? "split" : "unified"} onChange={event => {setSplit(event.target.value === "split");onLayout?.(event.target.value==="split")}} disabled={mode === "all"}><Option value="split">{uiText("并排")}</Option><Option value="unified">{compactContext?uiText("内联"):uiText("统一")}</Option></NativeSelect></div>
      <div className="changes-control-actions">{compactContext&&<span title={path}>{uiText("只读")}</span>}
        {compactContext&&mode==="all"&&<IconButton size="icon-sm" label={uiText("查找文件")} onClick={()=>search(term===undefined?"":undefined)}><Search /></IconButton>}
        {compactContext&&selected&&<IconButton size="icon-sm" label={uiText("复制相对路径")} data-action="copy-path" data-path={selected}><Copy /></IconButton>}
        {canOpenFile && selected && <>
          <IconButton size="icon-sm" label={uiText("在访达中显示")} onClick={() => openFile(selected, "reveal")}><FolderOpen aria-hidden="true" /></IconButton>
          <IconButton size="icon-sm" label={uiText("用默认应用打开")} onClick={() => openFile(selected, "open")}><ExternalLink aria-hidden="true" /></IconButton>
        </>}
        <IconButton size="icon-sm" label={uiText("刷新")} id={`${idPrefix}Refresh`} onClick={() => setRefresh(value => value + 1)}><RefreshCw aria-hidden="true" /></IconButton>
        {project && <IconButton size="icon-sm" label={uiText("在 VS Code 中打开 ↗")} data-action="project-open-vscode" data-id={project} data-path={path}><CodeXml aria-hidden="true" /></IconButton>}
        {onOpenInPane && <IconButton size="icon-sm" label={uiText("在面板中打开")} onClick={() => onOpenInPane({path: selected || undefined, line: reference?.path === selected ? reference.line : undefined, mode})}><PanelRightOpen aria-hidden="true" /></IconButton>}
      </div>
    </div>
    <FileSplit tree={tree}><div className="min-w-0 browser-content"><p id={`${idPrefix}Truncated`} role="status" hidden={!preview?.truncated}>{uiText("差异超过 256 KiB，已显示部分纯文本；请在 IDE 中查看完整内容。")}</p>
      {preview ? <FileContent key={JSON.stringify([preview.name, preview.line])} preview={preview} split={split} id={`${idPrefix}Text`} /> : <>
        {selected && <div className="file-preview-header"><p className="file-preview-path" title={selected}>{selected}</p></div>}
        <div id={`${idPrefix}Text`} className="changes-text" role="status">{loading ? uiText("正在读取文件…") : previewError ? uiText("无法预览此文件，请在 IDE 中打开。") : mode === "all" ? uiText("选择文件查看内容。") : uiText("选择修改文件查看差异。")}</div>
      </>}
    </div></FileSplit><p id={`${idPrefix}Error`} role="alert" hidden={!error}>{error}</p>
  </div>
}

const mounts = new WeakMap<HTMLElement, ReturnType<typeof createRoot>>()
export function mountFileBrowser(container: HTMLElement, props?: BrowserProps) {
  let root = mounts.get(container)
  if (!root) { root = createRoot(container); mounts.set(container, root) }
  // Each retained mount owns one directory resource. References within that
  // resource preserve the reading UI; a different resource starts cleanly.
  const resource = props && JSON.stringify([props.environment, props.session ? ["session", props.session, props.binding] : ["project", props.project], props.path])
  flushSync(() => root.render(props ? <FileBrowser key={resource} {...props} /> : null))
}
