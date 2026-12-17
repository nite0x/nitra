import {uiText} from "../i18n"
import {type ShortcutIcon, type Icons, assignIcon, iconState, notifyIcons} from "./project-icons"

type Request = <T>(path: string, options: {environment: string; method?: string; body?: string}) => Promise<T>

// Appearance is independent of navigation membership. The server merges one
// resource per write so separate detail panes cannot overwrite each other.
export function createResourceIcons({
  request,
  changed,
  failed,
}: {
  request: Request
  changed: () => void
  failed: (message: string) => void
}) {
  type State = {loaded: boolean; pending?: Promise<void>; write: Promise<void>}
  const scope = iconState as typeof iconState & {requests?: Map<string, State>}
  scope.requests ??= new Map<string, State>()
  const states = scope.requests
  const icons = (env: string) => iconState.saved.get(env) || {}
  function publish(env: string, values: Icons) {
    for (const asset of new Set(Object.values(values).map((v) => v?.logoAssetId))) {
      if (!asset || iconState.logos.has(asset)) continue
      iconState.logos.set(asset, "")
      void request<{png: string}>("/api/resource-icons?asset=" + encodeURIComponent(asset), {
        environment: "local",
      })
        .then(({png}) => {
          iconState.logos.set(asset, png)
          for (const entries of iconState.saved.values()) {
            for (const [key, icon] of Object.entries(entries)) {
              if (icon?.logoAssetId === asset) entries[key] = {...icon}
            }
          }
          notifyIcons()
        })
        .catch(() => iconState.logos.delete(asset))
    }
    iconState.saved.set(env, values)
    notifyIcons()
    changed()
  }
  function stateFor(environment: string) {
    let state = states.get(environment)
    if (!state) {
      state = {loaded: false, write: Promise.resolve()}
      states.set(environment, state)
    }
    return state
  }
  const url = (environment: string) => `/api/resource-icons?environment=${encodeURIComponent(environment)}`
  async function load(environment: string): Promise<void> {
    const state = stateFor(environment)
    if (state.loaded) return
    if (state.pending) return state.pending
    state.pending = request<{icons: Icons}>(url(environment), {environment: "local"})
      .then((result) => {
        state.loaded = true
        publish(environment, result.icons || {})
      })
      .finally(() => {
        state.pending = undefined
      })
    return state.pending
  }
  return {
    load,
    icons,
    async initialize(environment: string, projects: {id: string; name: string; folder?: string}[]) {
      const state = stateFor(environment)
      const operation = state.write.then(async () => {
        await load(environment)
        const used = {...icons(environment)}
        const defaults: Icons = {}
        for (const p of projects) {
          const key = "project:" + p.id,
            old = used[key]
          if (old?.icon && old.icon !== "auto" && old.color && old.color !== "theme") continue
          const {icon, color} = assignIcon(key, p.name + " " + (p.folder || ""), used, old)
          defaults[key] = used[key] = {icon, color}
        }
        if (!Object.keys(defaults).length) return
        const result = await request<{icons: Icons}>(url(environment), {
          environment: "local",
          method: "PUT",
          body: JSON.stringify({defaults}),
        })
        publish(environment, result.icons)
      })
      state.write = operation.catch(() => {})
      return operation
    },
    async save(environment: string, id: string, appearance: ShortcutIcon) {
      const state = stateFor(environment)
      const operation = state.write.then(async () => {
        await load(environment)
        const {png, ...config} = appearance
        const result = await request<{icons: Icons}>(url(environment), {
          environment: "local",
          method: "PUT",
          body: JSON.stringify({id, appearance: config, png}),
        })
        publish(environment, result.icons)
        try {
          localStorage.setItem(
            `workhub:resource-icons-updated:${environment}`,
            `${Date.now()}:${Math.random()}`,
          )
        } catch {
          /* Storage is optional. */
        }
      })
      state.write = operation.catch(() => {})
      try {
        await operation
      } catch (error) {
        failed(uiText("保存图标失败：") + (error as Error).message)
        throw error
      }
    },
    async reload(environment: string) {
      const state = stateFor(environment)
      await state.write
      await state.pending
      state.loaded = false
      return load(environment)
    },
  }
}
