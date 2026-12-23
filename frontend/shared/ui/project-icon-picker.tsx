import {useLayoutEffect, useRef, useState, type CSSProperties} from "react"
import {Popover} from "radix-ui"
import {Check, RotateCcw, Shuffle, Upload, X, Search} from "lucide-react"
import {Toaster, toast} from "sonner"
import {uiText as t} from "../i18n"
import {
  assignIcon,
  colorFor,
  iconState,
  notifyIcons,
  projectColors,
  projectIcons,
  type ShortcutIcon,
} from "../lib/project-icons"
import {ProjectIcon} from "./resource-icons"
import {Button} from "./primitives/button"
import {Input} from "./primitives/input"
import {IconButton} from "./actions/button"
import {createRecoverableRoot} from "./feedback/root"

type Entry = {key: string; environment: string; name: string; anchor: HTMLElement}
async function rasterize(file: File) {
  if (
    !["image/png", "image/jpeg", "image/webp", "image/svg+xml"].includes(file.type) ||
    file.size > 2 * 1024 * 1024
  )
    throw Error()
  const img = new Image()
  img.src = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
  await img.decode()
  const canvas = document.createElement("canvas")
  const ratio = Math.min(1, 512 / Math.max(img.naturalWidth, img.naturalHeight))
  canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio))
  canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio))
  const ctx = canvas.getContext("2d")
  if (!ctx || !canvas.width || !canvas.height) throw Error()
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL("image/png").split(",")[1]
}
function persist({key, environment}: Entry, value: ShortcutIcon) {
  return new Promise<void>((resolve, reject) =>
    window.dispatchEvent(
      new CustomEvent("workhub:resource-icon-save", {detail: {key, environment, value, resolve, reject}}),
    ),
  )
}

function ProjectIconPicker({entry, close, menu}: {entry: Entry; close: () => void; menu: boolean}) {
  const {key, environment, name, anchor} = entry
  const used = iconState.saved.get(environment)
  const [original] = useState(() => assignIcon(key, name, used, iconState.saved.get(environment)?.[key]))
  const [value, setValue] = useState(original)
  const [context, setContext] = useState(menu)
  const [decoding, setDecoding] = useState(false)
  const [upload, setUpload] = useState(!!original.logoAssetId)
  const [category, setCategory] = useState("全部")
  const [query, setQuery] = useState("")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const file = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)
  const logo = value.png || value.logoAssetId
  const change = (next: ShortcutIcon) => {
    sequence.current++
    setDecoding(false)
    setError("")
    setValue(next)
  }
  useLayoutEffect(() => {
    iconState.draft = {key, environment, value}
    notifyIcons()
  }, [key, environment, value])
  useLayoutEffect(
    () => () => {
      sequence.current++
      delete iconState.draft
      notifyIcons()
    },
    [],
  )
  async function load(image?: File) {
    if (!image || pending) return
    const attempt = ++sequence.current
    setDecoding(true)
    try {
      const png = await rasterize(image)
      if (sequence.current === attempt) change({icon: value.icon, color: value.color, png})
    } catch {
      if (sequence.current === attempt) {
        setDecoding(false)
        setError(t("图片无效或超过2MB"))
      }
    }
  }
  async function confirm() {
    if (pending || decoding) return
    setPending(true)
    try {
      await persist(entry, value)
      close()
      toast.success(t("项目图标已更新"), {
        action: {
          label: t("撤销"),
          onClick: () => {
            void persist(entry, original).catch((e) => toast.error(t("保存图标失败：") + e.message))
          },
        },
      })
    } catch (e) {
      change(original)
      setError(t("保存图标失败：") + (e as Error).message)
      setPending(false)
    }
  }
  const matches = projectIcons.filter(
    (item) =>
      (category === "全部" || item.category === category) &&
      [item.zh, item.en, item.id, item.aliases].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <Popover.Root
      open
      onOpenChange={(open) => {
        if (!open && !pending) close()
      }}
    >
      <Popover.Anchor virtualRef={{current: anchor}} />
      <Popover.Portal>
        <Popover.Content
          className="project-icon-picker shadcn-scope"
          aria-label={t("修改图标")}
          data-menu={context || undefined}
          side={
            anchor.getBoundingClientRect().right + 366 <= window.innerWidth ||
            anchor.getBoundingClientRect().left >= 366
              ? "right"
              : "bottom"
          }
          align="center"
          sideOffset={8}
          collisionPadding={8}
          sticky="always"
          style={{"--project-color": colorFor(value.color).hex} as CSSProperties}
          onOpenAutoFocus={(event) => {
            if (!context) {
              event.preventDefault()
              ;(event.currentTarget as HTMLElement)?.focus({preventScroll: true})
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            if (document.activeElement === document.body) anchor.focus({preventScroll: true})
          }}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.key === "Escape" && !pending && !event.nativeEvent.isComposing) {
              event.preventDefault()
              close()
              return
            }
            if (
              !context &&
              event.key === "Enter" &&
              !event.nativeEvent.isComposing &&
              event.nativeEvent.keyCode !== 229 &&
              !(event.target as Element).closest("input,button")
            )
              void confirm()
          }}
        >
          {context ? (
            <Button variant="ghost" size="sm" onClick={() => setContext(false)}>
              {t("修改图标")}
            </Button>
          ) : (
            <fieldset disabled={pending}>
              <div className="pi-row">
                <ProjectIcon identity={key} environment={environment} name={name} size={40} />
                <div className="pi-name">
                  <strong title={name}>{name}</strong>
                  <small>{t("自定义项目图标")}</small>
                </div>
                <IconButton
                  size="icon-sm"
                  label={t("恢复默认")}
                  onClick={() => {
                    change(assignIcon(key, name, used))
                    setUpload(false)
                  }}
                >
                  <RotateCcw />
                </IconButton>
                <IconButton size="icon-sm" label={t("关闭")} onClick={close}>
                  <X />
                </IconButton>
              </div>
              <strong>{t("颜色")}</strong>
              <div className="pi-colors">
                {projectColors.map((c) => (
                  <button
                    type="button"
                    key={c.id}
                    title={t(c.name)}
                    aria-label={t(c.name)}
                    aria-pressed={value.color === c.id}
                    style={{backgroundColor: c.hex, outlineColor: c.hex}}
                    onClick={() => change({...value, color: c.id})}
                  >
                    {value.color === c.id && <Check size={15} strokeWidth={3} />}
                  </button>
                ))}
              </div>
              <div className="pi-tabs">
                {["图标", "上传Logo"].map((label, i) => (
                  <button
                    type="button"
                    key={label}
                    aria-pressed={upload === !!i}
                    onClick={() => {
                      setUpload(!!i)
                      setError("")
                    }}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>
              {upload ? (
                <fieldset
                  aria-label={t("上传Logo")}
                  className="pi-upload"
                  onDragOver={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                  }}
                  onDrop={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    void load(e.dataTransfer.files[0])
                  }}
                >
                  <input
                    hidden
                    ref={file}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    onChange={(e) => {
                      void load(e.target.files?.[0])
                      e.target.value = ""
                    }}
                  />
                  <button type="button" onClick={() => file.current?.click()}>
                    {logo ? <ProjectIcon identity={key} environment={environment} size={72} /> : <Upload />}
                    {t(logo ? "更换Logo" : "点击或拖拽上传")}
                    <small>PNG · JPG · WebP · SVG ≤ 2 MB</small>
                  </button>
                  {logo && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => change({icon: value.icon, color: value.color})}
                    >
                      {t("移除Logo")}
                    </Button>
                  )}
                </fieldset>
              ) : (
                <>
                  <div className="pi-search">
                    <Search size={15} />
                    <Input
                      type="search"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder={t("搜索图标")}
                      aria-label={t("搜索图标")}
                    />
                  </div>
                  <div className="pi-categories">
                    {["全部", "开发", "AI", "办公", "数据", "其他"].map((c) => (
                      <button
                        type="button"
                        key={c}
                        aria-pressed={category === c}
                        onClick={() => setCategory(c)}
                      >
                        {t(c)}
                      </button>
                    ))}
                  </div>
                  <div className="pi-grid" key={category + query}>
                    {matches.map(({id, Icon, zh}) => (
                      <button
                        type="button"
                        key={id}
                        title={t(zh)}
                        aria-label={t(zh)}
                        aria-pressed={!logo && value.icon === id}
                        onClick={() => change({icon: id, color: value.color})}
                      >
                        <Icon size={18} strokeWidth={1.7} absoluteStrokeWidth />
                      </button>
                    ))}
                    {!matches.length && <small>{t("没有匹配的图标")}</small>}
                  </div>
                </>
              )}
              {error && <small role="alert">{error}</small>}
              <div className="pi-row pi-footer">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    change(assignIcon(key, name, used, undefined, value))
                    setUpload(false)
                  }}
                >
                  <Shuffle />
                  {t("随机生成")}
                </Button>
                <Button variant="ghost" size="sm" onClick={close}>
                  {t("取消")}
                </Button>
                <Button size="sm" disabled={decoding} onClick={confirm}>
                  {t("确认")}
                </Button>
              </div>
            </fieldset>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function setupResourceIcons(container: HTMLElement, withToast = false) {
  const mount = document.createElement("div")
  container.append(mount)
  const root = createRecoverableRoot(mount)
  const toaster = withToast ? (
    <Toaster position="bottom-right" closeButton richColors containerAriaLabel={t("通知")} />
  ) : null
  const close = () => root.render(<>{toaster}</>)
  const open = (event: MouseEvent) => {
    const menu = event.type === "contextmenu"
    const anchor =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>(menu ? "[data-project-icon-menu]" : "[data-resource-icon-edit]")
        : null
    if (!anchor) return
    event.preventDefault()
    event.stopPropagation()
    const {resourceIcon: key, resourceName: name, environment} = anchor.dataset
    if (!key || !name) return
    root.render(
      <>
        {toaster}
        <ProjectIconPicker
          key={JSON.stringify([key, environment, menu])}
          entry={{key, name, environment: environment || "local", anchor}}
          menu={menu}
          close={close}
        />
      </>,
    )
  }
  container.addEventListener("click", open, true)
  container.addEventListener("contextmenu", open, true)
  return () => {
    container.removeEventListener("click", open, true)
    container.removeEventListener("contextmenu", open, true)
    root.unmount()
    mount.remove()
  }
}
