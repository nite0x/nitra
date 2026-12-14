import {setupHelpTips} from "@/shared/ui/help-tip"

// Navigation observes the shared settings surface without owning form state.
export function setupSettingsNavigation() {
  const page = document.getElementById("settingsPage")
  if (page) setupHelpTips(page)
  const scroller = page?.querySelector<HTMLElement>(".settings-sections") || page?.closest("main")
  let frame = 0
  let routeFrame = 0
  const mark = (id: string) =>
    page?.querySelectorAll<HTMLElement>("[data-settings-section]").forEach((button) => {
      if (button.dataset.settingsSection === id) button.setAttribute("aria-current", "location")
      else button.removeAttribute("aria-current")
    })
  const reveal = (id: string) => {
    const heading = page?.querySelector<HTMLElement>(`#${id}-title`)
    if (!heading || !scroller) return
    // scrollIntoView also scrolls clipped ancestors and the parent iframe,
    // moving the settings header and category rail out of the window.
    const inset = Number.parseFloat(getComputedStyle(scroller).paddingTop) || 0
    scroller.scrollTo({
      top:
        scroller.scrollTop +
        heading.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top -
        inset,
    })
    heading.focus({preventScroll: true})
    mark(id)
  }
  const track = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      const sections = [...(page?.querySelectorAll<HTMLElement>(".settings-section") || [])]
      if (!sections.length) return
      if (
        scroller &&
        scroller.scrollHeight > scroller.clientHeight + 24 &&
        scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 24
      ) {
        const last = sections.at(-1)
        if (last) mark(last.id)
        return
      }
      const edge = (scroller?.getBoundingClientRect().top || 0) + 96
      const current =
        sections.filter((section) => section.getBoundingClientRect().top <= edge).at(-1) || sections[0]
      if (current) mark(current.id)
    })
  }
  const jump = (event: Event) => {
    const button = (event.target as Element).closest<HTMLElement>("[data-settings-section]")
    if (!button || !page?.contains(button)) return
    const section = button.dataset.settingsSection
    if (section) reveal(section)
  }
  const followRoute = () => {
    cancelAnimationFrame(routeFrame)
    const [route, query = ""] = location.hash.slice(1).split("?")
    if (route !== "/settings") return
    const section = new URLSearchParams(query).get("section")
    if (!section || !/^[a-z-]+$/.test(section)) return
    routeFrame = requestAnimationFrame(() => {
      reveal(`settings-${section}`)
    })
  }
  followRoute()
  window.addEventListener("workhub:route-read", followRoute)
  window.addEventListener("hashchange", followRoute)
  page?.addEventListener("click", jump)
  scroller?.addEventListener("scroll", track, {passive: true})
  const cleanup = () => {
    page?.removeEventListener("click", jump)
    scroller?.removeEventListener("scroll", track)
    cancelAnimationFrame(frame)
    cancelAnimationFrame(routeFrame)
    window.removeEventListener("workhub:route-read", followRoute)
    window.removeEventListener("hashchange", followRoute)
  }
  window.addEventListener("pagehide", cleanup, {once: true})
  return {
    revealSection(section: string) {
      if (!section || !/^[a-z-]+$/.test(section)) return
      cancelAnimationFrame(routeFrame)
      routeFrame = requestAnimationFrame(() => {
        reveal(section.startsWith("settings-") ? section : `settings-${section}`)
      })
    },
    dispose() {
      window.removeEventListener("pagehide", cleanup)
      cleanup()
    },
  }
}
