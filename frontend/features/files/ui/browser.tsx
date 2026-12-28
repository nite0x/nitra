import {uiText} from "@/shared/i18n"
import {useEffect, useMemo, useRef, useState} from "react"
import {flushSync} from "react-dom"
import {createRecoverableRoot as createRoot} from "@/shared/ui/feedback/root"
import {ChevronDown, ChevronRight, CodeXml, ExternalLink, Folder, FolderOpen, PanelRightOpen, RefreshCw} from "lucide-react"
import {FileTypeIcon} from "@/shared/ui/file-type-icon"
import {FileContextMenu, type FileAction} from "./file-context-menu"
import {FileSplit} from "./split"
import {Button} from "@/shared/ui/primitives/button"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {IconButton} from "@/shared/ui/actions/button"
import type {ChangedFile} from "@/features/files/model/changes"
import type {FilePreview} from "./viewer"
import {FileContent, ProjectViewer} from "./file-content"
import {ChangeGroups, ChangeRows, ChangeStatus, ExplorerToolbar, conflicted} from "./project-explorer"
export {FileContent}

export type BrowserRequest = <T>(path: string, options?: RequestInit & {environment?: string}) => Promise<T>
export interface BrowserProps {
  expandedPaths?: Set<string>
  changeCount?: number
  compactContext?: {
    term: string
    field: React.ReactNode
    toggle: React.ReactNode
    search: () => void
    reveal: () => void
  }
  initialFile?: string
  initialSplit?: boolean
  onLayout?: (split: boolean) => void
  project?: string
  session?: string
  binding?: string
  git?: boolean
  path: string
  environment: string
  request: BrowserRequest
  idPrefix?: string
  initialMode?: string
  reference?: {path: string; line?: number; version: number; mode?: "working" | "index"}
  onSelectFile?: (path: string, mode: string) => void
  onOpenInPane?: (file: {path?: string; line?: number; mode: string}) => void
}
interface Entry { name: string; path: string; directory: boolean; symlink?: boolean }
interface Directory { entries: Entry[]; truncated: boolean }
type TreeCommand = {directory?: string; revealFile?: boolean}
function DirectoryTree({ directory = "", command, statuses, expandedPaths, search="", preferReadme, selected, choose, request, endpoint, environment, depth = 0 }: {
  command?: TreeCommand; statuses?: Map<string, ChangedFile>
  directory?: string; expandedPaths?:Set<string>; search?:string; preferReadme?:boolean; selected: string; choose: (file: string) => void; request: BrowserRequest; endpoint: string; environment: string; depth?: number
}) {
  const [data, setData] = useState<Directory>()
  const [error, setError] = useState("")
  const target = command?.directory ?? selected
  const selectedRow = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const row = selectedRow.current
    if (!data || !target || !row || (command && !command.directory && !command.revealFile)) return
    if (command?.directory) row.focus({preventScroll: true})
    row.scrollIntoView?.({block: "nearest", inline: "nearest"})
  }, [data, target, command])
  const chooseRef=useRef(choose)
  chooseRef.current=choose
  useEffect(()=>{
    if(!preferReadme||selected||!data)return
    const readme=data.entries.find(entry=>!entry.directory&&!entry.symlink&&entry.name.toLowerCase()==="readme.md")
    if(readme)chooseRef.current(readme.path)
  },[preferReadme,selected,data])
  const [expanded, setExpanded] = useState<string[]>(()=>[...expandedPaths||[]])
  useEffect(() => {
    // A project restores explicit disclosure state even if a selected file
    // lives under a folder the user subsequently collapsed.
    if (expandedPaths && !command) return
    if (command && !command.directory && !command.revealFile) {
      setExpanded([])
      return
    }
    const segments = command?.directory ? target.split("/") : target.split("/").slice(0, -1)
    const parents = segments.map((_, index) => segments.slice(0, index + 1).join("/"))
    for (const parent of parents) expandedPaths?.add(parent)
    setExpanded(values => parents.every(parent => values.includes(parent)) ? values : [...new Set([...values, ...parents])])
  }, [target, command, expandedPaths])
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
  return <ul className="browser-tree">{data.entries.map(entry => {
    const status = statuses?.get(entry.path)
    return <li key={entry.path}>
    <Button ref={target === entry.path ? selectedRow : undefined} type="button" variant={selected === entry.path ? "secondary" : "ghost"} className="browser-tree-entry aria-pressed:bg-[var(--nitra-selected)] aria-pressed:text-primary justify-start text-left font-normal [&&]:pl-[var(--tree-indent)]" style={{ "--tree-indent": `${8 + depth * 16}px` } as React.CSSProperties}
      disabled={entry.symlink} title={entry.symlink ? uiText("{0} · 符号链接请在 IDE 中打开", entry.path) : entry.path}
      aria-expanded={entry.directory ? expanded.includes(entry.path) : undefined} aria-pressed={entry.directory ? undefined : selected === entry.path}
      data-change-file={entry.directory ? undefined : entry.path}
      onClick={() => {
        if (!entry.directory) return choose(entry.path)
        const open = expanded.includes(entry.path)
        if (open) expandedPaths?.delete(entry.path)
        else expandedPaths?.add(entry.path)
        setExpanded(open ? expanded.filter(value => value !== entry.path) : [...expanded, entry.path])
      }}>
      {entry.directory ? <>{expanded.includes(entry.path) ? <ChevronDown /> : <ChevronRight />}{expanded.includes(entry.path) ? <FolderOpen className="browser-folder is-open" /> : <Folder className="browser-folder" />}</> : <FileTypeIcon path={entry.path} />}<span>{search ? entry.path : entry.name}</span>{entry.symlink && <span>↗</span>}{status && <ChangeStatus file={status} tree />}
    </Button>
    {entry.directory && expanded.includes(entry.path) && <DirectoryTree command={command} statuses={statuses} expandedPaths={expandedPaths} directory={entry.path} selected={selected} choose={choose} request={request} endpoint={endpoint} environment={environment} depth={depth + 1} />}
  </li>})}{!data.entries.length && <li className="quiet">{uiText("空目录")}</li>}{data.truncated && <li role="status">{search ? "100+" : uiText("目录超过 5000 项，请在 IDE 中查看完整列表。")}</li>}</ul>
}

const emptyFiles: ChangedFile[] = []

function changedInMode(files: ChangedFile[], mode: string) {
  return files.filter((file) =>
    mode === "index" ? !file.untracked && file.index !== " " && file.index !== "?" : file.untracked || file.working !== " ",
  )
}

export function FileBrowser({
  expandedPaths,
  compactContext: explorer,
  changeCount,
  initialFile,
  initialSplit,
  onLayout,
  project,
  session,
  binding,
  git = !!project,
  path,
  environment,
  request,
  idPrefix = "changes",
  initialMode = "working",
  reference: inputReference,
  onSelectFile,
  onOpenInPane,
}: BrowserProps) {
  const compactContext = !!explorer
  const [command, navigate] = useState<TreeCommand>()
  const [source, setSource] = useState(false)
  const filter = explorer?.term || ""
  const reference = useMemo(() => {
    if (!inputReference) return undefined
    // Match directory entries without resolving traversal or changing absolute paths.
    return {...inputReference, path: inputReference.path.replace(/^(?:\.\/+)+/, "")}
  }, [inputReference])
  const [mode, setMode] = useState(reference?.mode || (reference ? "all" : git ? initialMode : "all"))
  const [inventory, setInventory] = useState<ChangedFile[]>()
  const files = inventory ?? emptyFiles
  const [savedFile] = useState(initialFile)
  const [selected, setSelected] = useState(reference?.path || savedFile || "")
  const [preview, setPreview] = useState<FilePreview>()
  const [listingError, setListingError] = useState("")
  const [previewError, setPreviewError] = useState("")
  const [fileActionError, setFileActionError] = useState("")
  const [loading, setLoading] = useState(false)
  const [listing, setListing] = useState(compactContext && mode !== "all")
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
  // Selection is an event; changing a host callback must not reload the resource.
  const onSelectRef = useRef(onSelectFile)
  onSelectRef.current = onSelectFile
  const lastFile = useRef(mode === "all" ? selected : "")
  const choose = (file: string, scope = mode) => {
    if (file !== selected || scope !== mode || source) setPreview(undefined)
    if (scope === "all") lastFile.current = file
    navigate(scope === "all" && filter ? {revealFile: true} : undefined)
    setSource(false)
    setMode(scope)
    setSelected(file)
    onSelectRef.current?.(file, scope)
  }
  const switchView = (changes: boolean) => {
    if (changes === (mode !== "all")) return
    explorer?.reveal()
    if (changes && listingError) setRefresh(value => value + 1)
    setListingError("")
    setPreviewError("")
    choose(changes ? "" : lastFile.current, changes ? "working" : "all")
  }
  const endpoint = `/api/projects/${encodeURIComponent(project || "")}`
  const filesEndpoint = session ? `/api/sessions/${encodeURIComponent(session)}/files` : `${endpoint}/files`
  useEffect(() => {
    if (reference) { setMode(reference.mode || "all"); setSelected(reference.path) }
  }, [reference])
  const bindingEndpoint = session && binding ? `/api/sessions/${encodeURIComponent(session)}/bindings` : ""
  const previewMode = source ? "all" : mode
  const previewEndpoint = previewMode === "all" ? filesEndpoint : bindingEndpoint ? `${bindingEndpoint}/${encodeURIComponent(binding || "")}/diff` : `${endpoint}/changes`
  const query = new URLSearchParams({ path }).toString()
  const visible = useMemo(() => compactContext ? [] : changedInMode(files, mode), [compactContext, files, mode])
  const statuses = useMemo(() => compactContext ? new Map(files.map(file => [file.path, file])) : undefined, [compactContext, files])
  const entry = statuses?.get(selected)
  const deleted = mode !== "all" && (entry?.working === "D" || entry?.index === "D")
  // A single project listing contains every scope. Changing sides of a partially
  // staged file should fetch only the requested diff, never re-list the worktree.
  const listingMode = compactContext && (mode !== "all" || changeCount || refresh) ? "changes" : mode
  // biome-ignore lint/correctness/useExhaustiveDependencies: The refresh counter explicitly reloads this resource without changing its API URL.
  useEffect(() => {
    if (listingMode === "all") { setInventory(undefined); setListing(false); setListingError(""); return }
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
      setInventory(data.files)
      setBranch(data.branch)
    }).catch(error => {
      if (!active) return
      setListingError(error instanceof Error ? error.message : String(error))
    }).finally(() => { if (active) setListing(false) })
    return () => { active = false; abort.abort() }
  }, [endpoint, bindingEndpoint, binding, query, environment, listingMode, refresh, request, changeCount])
  // Select only when the inventory or view changes. Clicking a different row
  // within a group already updates the selection and should not re-list files.
  const selection = useRef({selected, mode})
  selection.current = {selected, mode}
  const view = mode === "all" ? "all" : listingMode
  useEffect(() => {
    if (view === "all" || !inventory || listing || listingError) return
    let scope = selection.current.mode
    let choices = changedInMode(inventory, scope)
    if (view === "changes") {
      if (scope === "index") choices = choices.filter(file => !conflicted(file))
      if (!choices.length && inventory.length) {
        scope = scope === "index" ? "working" : "index"
        choices = changedInMode(inventory, scope)
      }
    }
    const file = selection.current.selected
    const next = choices.some(entry => entry.path === file) ? file : choices[0]?.path || ""
    if (next !== file || scope !== selection.current.mode) {
      setSource(false)
      setPreview(undefined)
      setMode(scope)
      setSelected(next)
    }
    onSelectRef.current?.(next, scope)
  }, [view, inventory, listing, listingError])
  // biome-ignore lint/correctness/useExhaustiveDependencies: The refresh counter explicitly reloads this resource without changing its API URL.
  useEffect(() => {
    setPreview(undefined)
    setPreviewError("")
    if (!selected) { setLoading(false); return }
    let active = true
    const abort = new AbortController()
    setLoading(true)
    const params = new URLSearchParams({ path, file: selected, mode: previewMode })
    void request<FilePreview>(`${previewEndpoint}?${params}`, { environment, signal: abort.signal }).then(data => {
      if (active) setPreview({ ...data, name: selected, format: previewMode === "all" && data.format !== "image" ? "file" : data.format, line: reference?.path === selected ? reference.line : undefined })
    }).catch(error => {
      if(!active)return
      if(compactContext && mode==="all" && selected===savedFile && (error.status===404 || error.status===422)){
        setSelected("")
        onSelectRef.current?.("",mode)
      }else setPreviewError(error instanceof Error ? error.message : String(error))
    })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false; abort.abort() }
  }, [previewEndpoint, path, environment, previewMode, mode, selected, refresh, request, reference, compactContext, savedFile])
  const error = [mode !== "all" && listingError, previewError, fileActionError].filter(Boolean).join("\n")
  const tree = <FileContextMenu key={view} onAction={canOpenFile ? openFile : undefined} className="browser-files" id={`${idPrefix}Files`} aria-label={mode === "all" ? uiText("全部文件") : uiText("改动文件")}>
    {mode === "all" ? <>
      {reference && /^(?:\/|[a-z]:[\\/])/i.test(reference.path) && <Button type="button" variant={selected === reference.path ? "secondary" : "ghost"} className="h-auto w-full justify-start whitespace-normal text-left break-all aria-pressed:bg-[var(--nitra-selected)] aria-pressed:text-primary" data-change-file={reference.path} aria-pressed={selected === reference.path} onClick={() => choose(reference.path)}><FileTypeIcon path={reference.path} /><span>{reference.path}</span></Button>}
      <DirectoryTree {...{command, statuses, expandedPaths, selected, choose, request, environment}}
        search={filter} preferReadme={compactContext && !filter} key={refresh} endpoint={`${filesEndpoint}?${query}`} />
    </> : listing ? <p role="status">{uiText("正在读取改动文件…")}</p> :
      explorer ? (!listingError || !!inventory) && <ChangeGroups {...{files, mode, selected, filter, choose}} collapsedBy={command} /> :
      <ChangeRows files={visible} {...{selected, mode, choose}} />}
  </FileContextMenu>
  const reload = () => setRefresh(value => value + 1)
  const alert = <p id={`${idPrefix}Error`} role="alert" hidden={!error}>{error}</p>
  if (explorer) return <div className="file-browser" data-mode={mode}>
    <FileSplit project tree={<>
      <ExplorerToolbar idPrefix={idPrefix} changes={mode !== "all"} switchView={switchView}
        count={!listing && !listingError && inventory ? inventory.length : changeCount}
        refresh={reload} search={explorer.search} collapse={() => {
          if (mode === "all") expandedPaths?.clear()
          navigate({})
        }} />
      {explorer.field}
      {tree}
    </>}>
      <ProjectViewer key={JSON.stringify([mode, selected])}
        {...{path, selected, preview, project, split, mode, loading, previewError, idPrefix, source, deleted}}
        openFile={canOpenFile ? openFile : undefined}
        onSource={value => {if (source !== value) {setSource(value); setPreview(undefined)}}}
        onSplit={value => {setSplit(value); onLayout?.(value)}}
        onRefresh={reload}
        onPane={onOpenInPane ? () => onOpenInPane({path: selected || undefined, mode: previewMode}) : undefined}
        revealDirectory={directory => {
          explorer.reveal()
          if (mode !== "all") choose(deleted ? "" : selected, "all")
          navigate({directory})
        }}
        treeToggle={explorer.toggle}
      />
    </FileSplit>
    {alert}
  </div>
  return <div className="file-browser" data-mode={mode}>
    <p id={`${idPrefix}Context`} className="dialog-description break-all" title={path}>{path}{branch ? ` · ${branch}` : ""}{" "}{uiText("· 只读")}</p>
    <div className="changes-controls"><div className="changes-control-field"><label htmlFor={`${idPrefix}Mode`}>{uiText("查看")}</label><NativeSelect size="sm" className="border-0 shadow-none text-xs hover:bg-accent" id={`${idPrefix}Mode`} value={mode} onChange={event => { setMode(event.target.value); setSelected(""); setInventory(undefined); setPreview(undefined); setListingError(""); setPreviewError(""); onSelectFile?.("", event.target.value) }}>
      <Option value="all">{uiText("全部文件")}</Option>{git && <><Option value="working">{uiText("未暂存改动（含未跟踪）")}</Option><Option value="index">{uiText("修改文件 · 暂存区")}</Option></>}
    </NativeSelect></div>
      <div className="changes-control-field" hidden={mode === "all"}><label htmlFor={`${idPrefix}Layout`}>{uiText("差异布局")}</label><NativeSelect size="sm" className="border-0 shadow-none text-xs hover:bg-accent" id={`${idPrefix}Layout`} value={split ? "split" : "unified"} onChange={event => {setSplit(event.target.value === "split");onLayout?.(event.target.value==="split")}} disabled={mode === "all"}><Option value="split">{uiText("并排")}</Option><Option value="unified">{uiText("统一")}</Option></NativeSelect></div>
      <div className="changes-control-actions">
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
    </div></FileSplit>{alert}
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
