import {useState, useSyncExternalStore, type CSSProperties} from "react"
import {uiText} from "../i18n"
import {assignIcon, iconState, colorFor, iconFor, currentIcon, type ShortcutIcon} from "../lib/project-icons"
export type {ShortcutIcon} from "../lib/project-icons"

function subscribe(callback: () => void) {
  window.addEventListener("nitra:project-icons", callback)
  return () => window.removeEventListener("nitra:project-icons", callback)
}
type Props = {identity: string; name?: string; environment?: string; appearance?: ShortcutIcon; size?: number}
export function ProjectIcon({identity, name, environment = "local", appearance, size = 24}: Props) {
  const snapshot = () => currentIcon(environment, identity)
  const saved = useSyncExternalStore(subscribe, snapshot, snapshot) || appearance
  const value =
    saved && saved.icon !== "auto" && saved.color && saved.color !== "theme"
      ? saved
      : assignIcon(identity, name, {}, saved)
  const {Icon} = iconFor(value.icon)
  const png = value.png || (value.logoAssetId && iconState.logos.get(value.logoAssetId))
  const src = png ? "data:image/png;base64," + png : ""
  const [failed, setFailed] = useState("")
  const logo = src && src !== failed
  return (
    <span
      className="project-icon"
      data-icon={logo ? "logo" : value.icon}
      data-color={value.color}
      data-icon-size={size}
      aria-hidden="true"
      style={
        {
          width: size,
          height: size,
          borderRadius: size / 4,
          "--project-color": colorFor(value.color).hex,
          background: logo ? "transparent" : undefined,
        } as CSSProperties
      }
    >
      {logo ? (
        <img loading="lazy" src={src} alt="" draggable={false} onError={() => setFailed(src)} />
      ) : (
        <Icon
          size={(size * 2) / 3}
          strokeWidth={1.7}
          style={{width: (size * 2) / 3, height: (size * 2) / 3}}
        />
      )}
    </span>
  )
}
// The static conversation and legacy page renderers parse markup under a strict CSP.
export function syncProjectIcons(container: HTMLElement) {
  for (const node of container.querySelectorAll<HTMLElement>(".project-icon")) {
    const size = Number(node.dataset.iconSize) || 24
    node.style.setProperty("--project-color", colorFor(node.dataset.color || "").hex)
    node.style.width = node.style.height = size + "px"
    node.style.borderRadius = size / 4 + "px"
  }
}
export const ShortcutBadge = ProjectIcon
export function ResourceIcon({
  kind,
  id,
  name,
  environment = "local",
  appearance,
  editable = false,
  size = 24,
}: {
  kind: "project"
  id: string
  name: string
  environment?: string
  appearance?: ShortcutIcon
  editable?: boolean
  size?: number
}) {
  const identity = kind + ":" + id
  const badge = <ProjectIcon {...{identity, name, environment, appearance, size}} />
  const data = {
    "data-icon-size": size,
    "data-resource-icon": identity,
    "data-resource-name": name,
    "data-environment": environment,
  }
  const label = uiText("编辑图标：{0}", name)
  return editable ? (
    <button
      type="button"
      className="resource-icon-edit"
      data-resource-icon-edit
      {...data}
      aria-label={label}
      title={label}
    >
      {badge}
    </button>
  ) : (
    <span {...data}>{badge}</span>
  )
}
