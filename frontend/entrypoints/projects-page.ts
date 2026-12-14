import {
  type DirectProjectsPageContext,
  disposeProjectsPages,
  renderProjectsPage,
  unmountProjectsPage,
} from "@/app/projects/direct-projects-page"

export type {DirectProjectsPageContext}

export const projectsPageUI = {
  renderProjectsPage,
  unmountProjectsPage,
  disposeProjectsPages,
}
