import type {
  SidebarGroupState,
  SidebarNavigationHandle,
  SidebarNavigationHost,
} from "@/features/conversations/list/sidebar-controller"

interface SidebarNavModule {
  mountUsageDetails: typeof import("@/features/conversations/usage/usage-details").mountUsageDetails
  mountFunctionsMenu: typeof import("@/app/shell/functions-menu").mountFunctionsMenu
  mountSidebarNavigation: (
    container: HTMLElement,
    host: SidebarNavigationHost,
  ) => SidebarNavigationHandle
}

let loading: Promise<SidebarNavModule> | undefined

export function loadSidebarNavigation() {
  if (!loading) {
    const path = "/ui/sidebar-nav.js"
    loading = import(/* @vite-ignore */ path).catch((error) => {
      loading = undefined
      throw error
    }) as Promise<SidebarNavModule>
  }
  return loading
}

export function createSidebarNavigation(
  container: HTMLElement,
  host: SidebarNavigationHost,
): SidebarNavigationHandle {
  let instance: SidebarNavigationHandle | undefined
  let disposed = false
  let pendingVisible = true
  let pendingGroup: SidebarGroupState | undefined
  let pendingRoute: Parameters<SidebarNavigationHandle["setRoute"]> | undefined
  const readOnly =
    document.querySelector<HTMLMetaElement>('meta[name="session-mode"]')?.content === "read-only"

  void loadSidebarNavigation()
    .then((module) => {
      if (disposed) return
      instance = module.mountSidebarNavigation(container, host)
      instance.setVisible(pendingVisible)
      if (pendingRoute) instance.setRoute(...pendingRoute)
      if (pendingGroup) instance.setGroupState(pendingGroup)
    })
    .catch(() => {})

  return {
    historyTarget: (...args) => instance?.historyTarget(...args),
    get canCreateConversation() {
      return instance ? instance.canCreateConversation : !readOnly
    },
    get groupAction() {
      return instance?.groupAction ?? null
    },
    toggleAllGroups() {
      instance?.toggleAllGroups()
    },
    setVisible(visible) {
      pendingVisible = visible
      instance?.setVisible(visible)
    },
    setGroupState(detail) {
      pendingGroup = detail
      instance?.setGroupState(detail)
    },
    setRoute(...args) {
      pendingRoute = args
      instance?.setRoute(...args)
    },
    createConversation(placement, environment) {
      if (instance) {
        instance.createConversation(placement, environment)
        return
      }
      if (readOnly) return
      host.onOpenPage({
        create: true,
        placement,
        snapshot: {
          route: "/sessions",
          environment: environment || "local",
          title: "",
          conversation: {
            scope: {kind: "all"},
            selected: null,
            creating: true,
            pane: "detail",
          },
        },
      })
    },
    recentConversations(limit) {
      return instance?.recentConversations(limit) || []
    },
    refresh(force) {
      return instance ? instance.refresh(force) : Promise.resolve("updated")
    },
    refreshTerminals(force) {
      return instance ? instance.refreshTerminals(force) : Promise.resolve()
    },
    dispose() {
      disposed = true
      instance?.dispose()
    },
  }
}
