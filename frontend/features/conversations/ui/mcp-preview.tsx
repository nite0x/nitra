import {useEffect, useRef, useId, useState} from "react"
import {uiText} from "@/shared/i18n"
import {Button} from "@/shared/ui/primitives/button"
import {Input} from "@/shared/ui/primitives/input"
import type {ChatController} from "../runtime/controller"

export type Reference = {name:string;detail:string;text:string;resource?:{id:string;variables?:string[]}}
type Preview = {
  reference:string
  quote:string
  truncated:boolean
  parts:{id:number;mime:string;bytes:number;text?:string;image?:string}[]
}

export function MCPPreview({item,controller,query,insert,cancel,available}:{
  item:Reference;controller:ChatController;query:string
  insert:(text:string)=>void;cancel:()=>void;available:number
}) {
  const id=useId()
  const dialog=useRef<HTMLDialogElement>(null)
  const abort=useRef<AbortController|null>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState("")
  const [preview,setPreview]=useState<Preview>()
  useEffect(()=>{
    const element=dialog.current
    element?.showModal()
    return ()=>{abort.current?.abort();element?.close()}
  },[])
  const variables=item.resource?.variables||[]
  async function read(form:HTMLFormElement) {
    if(busy) return
    abort.current=new AbortController()
    setBusy(true)
    setError("")
    const values=Object.fromEntries(new FormData(form))
    try {
      setPreview(await controller.options.request<Preview>(`/api/codex/composer-resources/read?${query}`,{
        method:"POST",signal:abort.current.signal,body:JSON.stringify({id:item.resource?.id,values})
      }))
    } catch(e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const link=preview?.reference||(!variables.length?item.text:"")
  const content=preview?.quote||""
  return <dialog className="session-binding-dialog shadcn-scope" ref={dialog} aria-label={item.name}
    onCancel={cancel}>
    <form onSubmit={event=>{event.preventDefault();void read(event.currentTarget)}}
      onChange={()=>setPreview(undefined)}>
      <h2>{item.name}</h2>
      <code>{preview?.reference||item.detail}</code>
      <fieldset disabled={busy}>
        {variables.map(name=><label key={name} htmlFor={`${id}-${name}`}>{name}<Input id={`${id}-${name}`} name={name} autoComplete="off" maxLength={2048}/></label>)}
      </fieldset>
      {!preview&&<Button type="submit" disabled={busy}>{busy?uiText("读取中…"):uiText("读取并预览")}</Button>}
      {error&&<p role="alert">{error}</p>}
      {preview&&<section className="mcp-content" aria-label={uiText("预览")}>
        {preview.parts.map(part=><div key={part.id}>
          <small>{part.mime} · {part.bytes} B</small>
          {part.text!==undefined?<pre>{part.text}</pre>:part.image?<img src={part.image} alt={item.name}/>:<p>{uiText("此二进制内容仅支持引用")}</p>}
        </div>)}
      </section>}
      {preview?.truncated&&<p>{uiText("内容已截断，仅插入预览中的文字")}</p>}
      {content.length>available&&<p role="alert">{uiText("草稿剩余空间不足")}</p>}
      <footer>
        <Button type="button" variant="ghost" onClick={cancel}>{uiText("取消")}</Button>
        <Button type="button" variant="outline" disabled={busy||!link||link.length+1>available} onClick={()=>insert(`${link} `)}>{uiText("仅插入引用")}</Button>
        {content&&<Button type="button" disabled={content.length>available} onClick={()=>insert(content)}>{uiText("插入预览文字")}</Button>}
      </footer>
    </form>
  </dialog>
}
