import {
  effortLabel,
  findChatModel,
  permissionChoices,
  serviceTierLabel,
} from "@/features/conversations/model/settings"
import {
  type DirectSettingsContext,
  disposeSettingsPages,
  renderSettingsPage as renderDirectSettings,
  unmountSettingsPage,
} from "@/features/settings/ui/direct-page"

export {mountPromptSettings} from "@/features/settings/ui/agent-prompts"
export {mountActivityFields} from "@/features/settings/ui/composer-activity"

export type SettingsPageRenderContext = Omit<DirectSettingsContext, "choices">

const choices: DirectSettingsContext["choices"] = {
  findChatModel,
  effortLabel,
  serviceTierLabel,
  permissionChoices,
}

export const settingsPageUI = {
  renderSettingsPage(container: HTMLElement, context: SettingsPageRenderContext) {
    renderDirectSettings(container, {...context, choices})
  },
  unmountSettingsPage,
  disposeSettingsPages,
}
