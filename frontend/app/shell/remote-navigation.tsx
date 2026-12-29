import {ArrowLeft, LogOut, MessagesSquare, Moon, SquarePen, Sun, Wifi, WifiOff} from "lucide-react"
import {useEffect, useState, type ReactNode} from "react"
import {uiText as t} from "@/shared/i18n"

function useConnection() {
  const [connected, set] = useState<boolean>()
  useEffect(() => {
    let timer: number
    let active: AbortController | undefined
    const cancel = () => {
      clearTimeout(timer)
      active?.abort()
    }
    const check = async () => {
      cancel()
      if (document.hidden) return
      const request = new AbortController()
      active = request
      const timeout = window.setTimeout(() => request.abort("timeout"), 7000)
      let ok = false
      try {
        const response = await fetch("/api/environments", {
          headers: {"X-CSRF-Token": document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content || ""},
          cache: "no-store",
          signal: request.signal,
        })
        if (request.signal.aborted) return
        if (response.status === 401) {
          location.replace("/browser-login")
          return
        }
        ok = response.ok
      } catch {
        if (request.signal.aborted && request.signal.reason !== "timeout") return
      } finally {
        clearTimeout(timeout)
      }
      set(ok)
      timer = window.setTimeout(check, ok ? 15000 : 4000)
    }
    const offline = () => {
      cancel()
      set(false)
    }
    document.addEventListener("visibilitychange", check)
    window.addEventListener("online", check)
    window.addEventListener("offline", offline)
    window.addEventListener("pageshow", check)
    void check()
    return () => {
      cancel()
      document.removeEventListener("visibilitychange", check)
      window.removeEventListener("online", check)
      window.removeEventListener("offline", offline)
      window.removeEventListener("pageshow", check)
    }
  }, [])
  return connected
}

export function RemoteNavigation({runs, reader, list, changeList, create, back}: {
  runs: ReactNode
  reader: boolean
  list: boolean
  changeList: (open:boolean) => void
  create?: () => void
  back: () => void
}) {
  const connected = useConnection()
  const status = connected === undefined ? t("正在连接") : connected ? t("已连接") : t("连接中断")
  const [dark, setDark] = useState(document.documentElement.dataset.colorScheme === "dark")
  useEffect(() => {
    const update = () => setDark(document.documentElement.dataset.colorScheme === "dark")
    window.addEventListener("nitra:appearance", update)
    return () => window.removeEventListener("nitra:appearance", update)
  }, [])
  const appearance = dark ? t("浅色") : t("深色")
  return <nav className="remote-navigation" aria-label={t("导航")}>
    {(list || reader) && <button type="button" aria-label={t("返回")} onClick={() => list ? changeList(false) : back()}><ArrowLeft/></button>}
    {runs}
    <button type="button" aria-label={t("新建对话")} title={t("新建对话")} disabled={!create} onClick={() => {changeList(false); create?.()}}><SquarePen/><span>{t("新建对话")}</span></button>
    <button type="button" aria-label={t("对话列表")} title={t("对话列表")} aria-controls="workspaceSharedList" aria-expanded={list} onClick={() => changeList(!list)}><MessagesSquare/><span>{t("对话列表")}</span></button>
    <output aria-label={status} title={status} data-online={connected}>{connected === false ? <WifiOff/> : <Wifi/>}<span>{status}</span></output>
    <button type="button" title={appearance} aria-label={appearance} onClick={() => {
      const theme = (window as Window & {NitraTheme?: {current: () => object, apply: (value:object) => void}}).NitraTheme
      theme?.apply({...theme.current(), mode:dark ? "light" : "dark"})
    }}>{dark ? <Sun/> : <Moon/>}</button>
    <form action="/browser-logout" method="post">
      <button type="submit" aria-label={t("退出登录")} title={t("退出登录")}><LogOut/></button>
    </form>
  </nav>
}
